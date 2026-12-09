importScripts("media-type.js", "checkpoint.js");
let registration = Promise.resolve();
function syncObserver() {
  registration = registration.catch(() => {}).then(async () => {
    const { origins = [] } = await chrome.permissions.getAll();
    const id = "observe-media";
    const existing = await chrome.scripting.getRegisteredContentScripts({ ids: [id] });
    const matches = origins.filter(origin => /^https?:/.test(origin));
    if (!matches.length) {
      if (existing.length) await chrome.scripting.unregisterContentScripts({ ids: [id] });
      return;
    }
    const script = { id, matches, js: ["media-type.js", "observe.js"], allFrames: true, runAt: "document_start" };
    if (existing.length) await chrome.scripting.updateContentScripts([script]);
    else await chrome.scripting.registerContentScripts([script]);
  });
  registration.catch(console.error);
}
chrome.permissions.onAdded.addListener(syncObserver);
chrome.permissions.onRemoved.addListener(syncObserver);
chrome.runtime.onInstalled.addListener(syncObserver);
chrome.runtime.onStartup.addListener(syncObserver);

// Register the name before starting the download: determiningFilename can fire
// before downloads.download resolves, including after a service-worker restart.
chrome.downloads.onDeterminingFilename.addListener((item, suggest) => {
  if (!item.url.startsWith("blob:" + chrome.runtime.getURL(""))) return;
  const key = "hls-name:" + item.url;
  chrome.storage.session.get(key).then(values => {
    const filename = values[key];
    if (filename) suggest({ filename, conflictAction: "uniquify" });
    else suggest();
  }, () => suggest());
  return true;
});
async function saveHls(options) {
  const key = "hls-name:" + options.url;
  await chrome.storage.session.set({ [key]: options.filename });
  try {
    const id = await chrome.downloads.download(options);
    const record = await checkpoint.load();
    if (record) await checkpoint.save({ ...record, downloadId: id });
    return id;
  }
  catch (error) { await chrome.storage.session.remove(key); throw error; }
}
async function savedFile(id, restoring) {
  const [item] = await chrome.downloads.search({ id });
  if (restoring && (!item || item.state === "interrupted")) return false;
  if (!item) throw new Error("La descarga ya no aparece en el historial del navegador.");
  if (item.state !== "in_progress") await chrome.storage.session.remove("hls-name:" + item.url);
  if (item.state === "interrupted") throw new Error("El navegador interrumpió el guardado: " + (item.error || "motivo desconocido"));
  return item.state === "complete" ? item.filename.split(/[\\/]/).pop() : null;
}

let creatingHost;
async function ensureHost() {
  if (!creatingHost) creatingHost = (async () => {
    if (!(await chrome.runtime.getContexts({ contextTypes: ["OFFSCREEN_DOCUMENT"] })).length) {
      await chrome.offscreen.createDocument({ url: "transfer.html", reasons: ["BLOBS"],
        justification: "Descargar y ensamblar segmentos HLS aunque se cierre el panel." });
    }
  })().finally(() => { creatingHost = undefined; });
  await creatingHost;
}

chrome.runtime.onStartup.addListener(() => {
  checkpoint.load().then(async record => {
    if (!record) return;
    await ensureHost();
    await chrome.runtime.sendMessage({ target: "transfer", action: "restore" });
  }).catch(console.error);
});

chrome.runtime.onMessage.addListener((m, sender, reply) => {
  let task;
  if (m?.type === "HLS_BEGIN" && sender.url === chrome.runtime.getURL("popup.html")) {
    task = ensureHost().then(() => chrome.runtime.sendMessage({ target: "transfer", action: "begin", item: m.item }));
  } else if (sender.url === chrome.runtime.getURL("transfer.html")) {
    if (m.type === "HLS_SAVE" && m.options.url.startsWith("blob:" + chrome.runtime.getURL("")))
      task = saveHls(m.options);
    if (m.type === "HLS_SAVED_FILE") task = savedFile(m.id, m.restoring);
    if (m.type === "HLS_PERMISSION") task = chrome.permissions.contains({ origins: [m.origin] });
  }
  if (!task) return;
  task.then(value => reply({ value }), error => reply({ error: error.message }));
  return true;
});

// Serialize changes per tab so simultaneous responses cannot overwrite each other.
const pending = new Map();
function updateTab(tabId, operation) {
  if (tabId < 0) return;
  const key = "media-" + tabId;
  const task = (pending.get(key) || Promise.resolve()).then(() => operation(key))
    .catch(error => console.warn("VideoDetect", error.message));
  pending.set(key, task);
  task.finally(() => { if (pending.get(key) === task) pending.delete(key); });
}

const clearTab = id => updateTab(id, key => chrome.storage.session.remove(key));
chrome.tabs.onRemoved.addListener(clearTab);
chrome.tabs.onUpdated.addListener((id, change) => { if (change.status === "loading") clearTab(id); });

chrome.webRequest.onHeadersReceived.addListener(event => {
  if (event.tabId < 0 || event.statusCode < 200 || (event.statusCode >= 300 && event.statusCode !== 304)) return;
  const headers = event.responseHeaders || [];
  const header = headers.find(h => h.name.toLowerCase() === "content-type");
  const type = detectedSourceType(event.url, header?.value);
  if (!type) return;
  const path = new URL(event.url).pathname;
  updateTab(event.tabId, async key => {
    const items = (await chrome.storage.session.get(key))[key] || [];
    const field = name => headers.find(h => h.name.toLowerCase() === name)?.value;
    const bytes = Number(event.statusCode === 206
      ? field("content-range")?.match(/\/(\d+)$/)?.[1]
      : field("content-length"));
    let item = items.find(item => item.url === event.url);
    if (!item) {
      item = { url: event.url, type, label: path.split("/").pop() || "Video de red" };
      items.push(item);
    }
    item.documentId = event.documentId;
    item.frameId = event.frameId;
    item.mime = header?.value?.split(";")[0] || "";
    if (Number.isSafeInteger(bytes) && bytes > 0) item.bytes = bytes;
    const sources = items.filter(entry => entry.type !== "segment").slice(-100);
    await chrome.storage.session.set({ [key]: sources });
  });
}, { urls: ["http://*/*", "https://*/*"] }, ["responseHeaders"]);

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type !== "DOWNLOAD_VIDEO") return;
  try {
    const url = new URL(message.url);
    if (!(["http:", "https:"].includes(url.protocol))) {
      sendResponse({ ok: false, error: "Solo se permiten enlaces HTTP o HTTPS." });
      return;
    }
    const ext = resourceExtension(url.href) || ({ "video/mp4": "mp4", "video/webm": "webm", "video/quicktime": "mov", "video/ogg": "ogv", "video/x-matroska": "mkv" })[message.mime?.toLowerCase()];
    const options = { url: url.href, saveAs: false, conflictAction: "uniquify" };
    if (message.title) options.filename = downloadName(message.title, ext);
    chrome.downloads.download(options, (downloadId) => {
      const error = chrome.runtime.lastError;
      sendResponse(error ? { ok: false, error: error.message } : { ok: true, downloadId });
    });
  } catch {
    sendResponse({ ok: false, error: "El enlace no parece válido." });
  }
  return true;
});
