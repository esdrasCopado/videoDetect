document.getElementById("version").textContent = chrome.runtime.getManifest().version;
const statusNode = document.getElementById("status");
const resultsNode = document.getElementById("results");
let sourcePageTitle = "";
let lastResults;
let resources = [];
const filter = document.getElementById("filter");
filter.onchange = () => render({ items: resources });

function showEmpty(message, hint = "Reproduce el video unos segundos y vuelve a abrir VideoDetect.") {
  resultsNode.innerHTML = `<div class="empty">${message}<div class="hint">${hint}</div></div>`;
}

function downloadItem(item, button) {
  if (item.type === "hls") {
    startPanelDownload(item);
    return;
  }
  if (item.type !== "video") return;
  button.disabled = true;
  button.textContent = "Enviando…";
  chrome.runtime.sendMessage({ type: "DOWNLOAD_VIDEO", url: item.url, title: item.title, mime: item.mime }, (response) => {
    if (chrome.runtime.lastError || !response?.ok) {
      button.disabled = false;
      button.textContent = "Reintentar";
      statusNode.textContent = response?.error || chrome.runtime.lastError?.message || "No se pudo iniciar la descarga.";
      return;
    }
    button.textContent = "Iniciada";
  });
}

const jobPanel = document.getElementById("job");
let displayedJob, jobField, jobVersion = 0;
function displayJob(state) {
  if (!state) return;
  if (displayedJob !== state.id) {
    displayedJob = state.id;
    jobField = mountJob(jobPanel);
    jobPanel.hidden = false;
    for (const key of ["cancel", "start", "retrySerial", "retrySaved", "discardSaved"]) jobField(key).onclick = () => jobCommand(key);
    for (const key of ["variant", "audio"]) jobField(key).onchange = () => jobCommand(key, jobField(key).selectedIndex);
    jobField("copyReport").onclick = async () => {
      try { await navigator.clipboard.writeText(jobField("report").textContent); jobField("copyReport").textContent = "Informe copiado"; }
      catch { jobField("copyReport").textContent = "Selecciona y copia el informe"; }
    };
    jobField("access").onclick = async () => {
      const origin = jobField("access").dataset.origin;
      if (origin && await chrome.permissions.request({ origins: [origin] })) await jobCommand("authorized", origin);
    };
  }
  for (const key of jobText) jobField(key).textContent = state.text[key];
  for (const key of jobVisibility) jobField(key).hidden = state.hidden[key];
  jobField("progress").value = state.progress;
  jobField("access").dataset.origin = state.origin || "";
  for (const [key, { labels, index }] of Object.entries(state.options)) {
    const select = jobField(key);
    if (select.options.length !== labels.length || labels.some((s,i) => select.options[i].text !== s))
      select.replaceChildren(...labels.map(s => new Option(s)));
    select.selectedIndex = index;
  }
}
async function jobCommand(action, index) {
  const version = ++jobVersion;
  try {
    const state = await chrome.runtime.sendMessage({ target: "transfer", action, index, id: displayedJob });
    if (version === jobVersion) displayJob(state);
  } catch (error) {
    if (action !== "state") statusNode.textContent = error.message;
  }
}
async function startPanelDownload(item, mode = "video") {
  try {
    const granted = await chrome.permissions.request({ origins: [hostPattern(item.url)] });
    if (!granted) {
      statusNode.textContent = "Para abrir la lista, permite el acceso a " + new URL(item.url).hostname + " al pulsar Descargar.";
      return;
    }
    const response = await chrome.runtime.sendMessage({ type: "HLS_BEGIN", item: { url: item.url, title: item.title, mode } });
    if (!response?.value) throw new Error(response?.error || "No se pudo iniciar la transferencia.");
    ++jobVersion;
    displayJob(response.value);
    jobPanel.scrollIntoView();
  } catch (error) { statusNode.textContent = error.message; }
}
jobCommand("state");
setInterval(() => jobCommand("state"), 700);

function render(data) {
  resources = data.items;
  const items = resources.filter(item => !filter.value || item.type === filter.value || (filter.value === "video" && item.type === "player"));
  statusNode.textContent = items.length ? `${items.length} ${items.length === 1 ? "fuente detectada" : "fuentes detectadas"}` : "No se detectaron videos directos";
  if (!items.length) return resources.length ? showEmpty("Sin resultados para este filtro.", "Elige Todos para ver los recursos.") : showEmpty("No encontré un enlace de video directo.");

  resultsNode.replaceChildren();
  items.forEach((item) => {
    const row = document.createElement("section");
    row.className = "item";
    const info = document.createElement("div");
    info.className = "info";
    const name = document.createElement("div");
    name.className = "name";
    name.textContent = item.title || item.label;
    name.title = item.url;
    const kind = document.createElement("div");
    kind.className = "kind";
    const url = new URL(item.url);
    const file = url.pathname.split("/").pop();
    const ext = resourceExtension(item.url);
    let format = { hls: "Manifiesto HLS", dash: "Manifiesto DASH", video: "Video", player: "Página de YouTube" }[item.type];
    if (item.type === "hls") {
      format += /master|multivariant/i.test(file) ? " · posible lista maestra" :
        /variant|media|chunklist/i.test(file) ? " · posible variante" : " · tipo por verificar";
    } else if (item.mime || ext) format += " · " + (item.mime || ext.toUpperCase());
    const fields = [url.host, format, item.resolution];
    if (item.bytes) fields.push((item.type === "hls" || item.type === "dash" ? "Lista de " : "") + (item.bytes / 1024).toLocaleString("es", { maximumFractionDigits: 1 }) + " KiB");
    if (item.type === "video" && item.duration && item.bytes) fields.push("≈ " + (item.bytes * 8 / item.duration / 1e6).toFixed(2) + " Mbps");
    kind.textContent = fields.filter(Boolean).join(" · ");
    info.append(name, kind);
    const button = document.createElement("button");
    button.textContent = item.type === "hls" ? "Descargar MP4" : item.type === "video" ? "Descargar" : "No disponible";
    button.disabled = !["video", "hls"].includes(item.type);
    button.addEventListener("click", () => downloadItem(item, button));
    const copy = document.createElement("button");
    copy.textContent = "Copiar URL";
    copy.onclick = async () => {
      try { await navigator.clipboard.writeText(item.url); copy.textContent = "Copiada"; }
      catch { statusNode.textContent = "El navegador bloqueó el portapapeles."; }
    };
    const cover = document.createElement("div");
    cover.className = "cover";
    cover.textContent = "Sin imagen";
    if (item.thumbnail && /^(https?:\/\/|data:image\/jpeg;base64,)/i.test(item.thumbnail)) {
      const image = document.createElement("img");
      image.alt = "";
      image.loading = "lazy";
      image.referrerPolicy = "no-referrer";
      image.onerror = () => image.remove();
      image.src = item.thumbnail;
      cover.append(image);
    }
    const actions = document.createElement("div");
    actions.className = "actions";
    actions.append(button);
    if (item.type === "hls") {
      const audio = document.createElement("button");
      audio.textContent = "Solo audio";
      audio.onclick = () => startPanelDownload(item, "audio");
      actions.append(audio);
    }
    actions.append(copy);
    row.append(cover, info, actions);
    resultsNode.append(row);
  });
}

const frameAccess = document.getElementById("frame-access");
function showFrameAccess(origins) {
  if (frameAccess.dataset.origins === JSON.stringify(origins)) return;
  frameAccess.dataset.origins = JSON.stringify(origins);
  frameAccess.replaceChildren();
  for (const origin of origins) {
    const button = document.createElement("button");
    button.textContent = "Buscar videos en " + new URL(origin).host;
    button.onclick = async () => {
      if (await chrome.permissions.request({ origins: [origin] })) await refreshResults();
    };
    frameAccess.append(button);
  }
}

async function scanTab(tab) {
  try {
    const key = "media-" + tab.id;
    const scan = target => chrome.scripting.executeScript({ target, files: ["media-type.js", "video-title.js", "content.js"] });
    const frames = await scan({ tabId: tab.id, allFrames: true })
      .catch(() => scan({ tabId: tab.id })).catch(() => []);
    const embedded = [...new Set(frames.flatMap(f => f.result?.frameOrigins || []))]
      .filter(origin => origin !== currentSite);
    const permitted = await Promise.all(embedded.map(origin => chrome.permissions.contains({ origins: [origin] })));
    showFrameAccess(embedded.filter((_, i) => !permitted[i]));
    const stored = await chrome.storage.session.get(key);
    const unique = new Map();
    const pageTitle = frames.find(frame => frame.frameId === 0)?.result?.title || formatVideoTitle(sourcePageTitle);
    for (const frame of frames) for (const item of frame.result?.items || []) unique.set(item.url, item);
    const documents = new Map(frames.map(f => [f.frameId, f.documentId]));
    const youtubeFrames = frames.filter(f => f.result?.youtubePage);
    if (youtubeFrames.length) {
      const responses = await chrome.scripting.executeScript({
        target: { tabId: tab.id, documentIds: youtubeFrames.map(f => f.documentId) },
        world: "MAIN", files: ["youtube-sources.js"]
      }).catch(() => []);
      for (const frame of responses) {
        for (const item of frame.result || []) {
          if (typeof item?.url === "string" && /^https:\/\/(?:[a-z0-9-]+\.)*(?:googlevideo|youtube)\.com\//i.test(item.url) &&
              ["hls", "dash", "video"].includes(item.type))
            unique.set(item.url, item);
        }
      }
    }
    for (const item of stored[key] || []) {
      const type = detectedSourceType(item.url, item.mime, item.type);
      if (!type || type === "segment") continue;
      if (item.documentId && documents.has(item.frameId) && documents.get(item.frameId) !== item.documentId) continue;
      const known = unique.get(item.url);
      unique.set(item.url, { ...known, ...item, type: ["hls", "dash"].includes(known?.type) ? known.type : type, label: known?.label || item.label });
    }
    const playablePages = new Set([...unique.values()].filter(source => source.type === "video" || source.type === "hls")
      .map(source => source.youtubePage));
    const items = [...unique.values()].filter(item => item.type !== "player" || !playablePages.has(item.url))
      .sort((a, b) => Number(b.type === "hls") - Number(a.type === "hls"));
    for (const item of items) {
      if (item.type !== "segment" && /(^|\.)googlevideo\.com$/.test(new URL(item.url).hostname)) {
        item.thumbnail = youtubeThumbnail(tab.url) || item.thumbnail;
      }
      if (item.type !== "segment") item.title = /S\d+E\d+$/i.test(pageTitle) ? pageTitle : item.playerTitle || pageTitle || item.label;
    }
    const signature = JSON.stringify(items);
    if (signature !== lastResults) render({ items });
    if (!frames.length) {
      statusNode.textContent = "El navegador impidió inspeccionar la página. Solo se muestran recursos de red disponibles.";
    }
    lastResults = signature;
  } catch {
    lastResults = undefined;
    statusNode.textContent = "No se puede analizar esta pestaña";
    showEmpty("Abre una página normal con un video y vuelve a intentarlo.", "Chrome bloquea extensiones en algunas páginas internas y en la tienda de extensiones.");
  }
}

const refresh = document.getElementById("refresh");
const permit = document.getElementById("permit");
const allSites = document.getElementById("allSites");
const allWebOrigins = ["http://*/*", "https://*/*"];
allSites.onclick = async () => {
  if (await chrome.permissions.request({ origins: allWebOrigins })) await refreshResults();
};
let currentSite;
let currentPage;
permit.onclick = async () => {
  if (currentSite && await chrome.permissions.request({ origins: [currentSite] })) {
    permit.hidden = true;
    statusNode.textContent = "Permiso concedido. Reproduce el video para observar nuevas peticiones.";
  }
};
async function refreshResults() {
  if (refresh.disabled) return;
  refresh.disabled = true;
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    const page = tab?.id + "|" + tab?.url;
    const changed = page !== currentPage;
    if (!tab?.id || !/^https?:/.test(tab.url || "")) {
      showFrameAccess([]);
      currentSite = undefined;
      permit.hidden = true;
      allSites.hidden = true;
      statusNode.textContent = "Abre el panel desde una pestaña con video.";
      resources = [];
      lastResults = undefined;
      showEmpty("Sin acceso a la pestaña activa.", "Abre una página web y pulsa el icono de VideoDetect.");
      return;
    }
    if (changed) {
      currentPage = page;
      lastResults = undefined;
    }
    refresh.textContent = "Actualizar";
    sourcePageTitle = tab.title || "";
    currentSite = hostPattern(tab.url);
    [permit.hidden, allSites.hidden] = await Promise.all([currentSite, allWebOrigins].map(
      origins => chrome.permissions.contains({ origins: [].concat(origins) })));
    await scanTab(tab);
  } finally { refresh.disabled = false; }
}
refresh.onclick = refreshResults;
refreshResults();
setInterval(refreshResults, 2500);
