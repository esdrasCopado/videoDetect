let job;
async function service(message) {
  const response = await chrome.runtime.sendMessage(message);
  if (!response || response.error) throw new Error(response?.error || "El navegador no respondió.");
  return response.value;
}
async function waitForFile(id, restoring = false) {
  while (true) {
    const filename = await service({ type: "HLS_SAVED_FILE", id, restoring });
    if (filename === false || filename) return filename;
    await new Promise(resolve => setTimeout(resolve, 1000));
  }
}
const services = {
  checkpoint,
  permissions: { contains: ({ origins }) => service({ type: "HLS_PERMISSION", origin: origins[0] }) },
  downloads: {
    existing: id => waitForFile(id, true),
    download: async options => waitForFile(await service({ type: "HLS_SAVE", options }))
  }
};
function begin(item, concurrency = 4, resume) {
  if (job?.active) return;
  const field = mountJob(document.getElementById("job"));
  field("metadata").textContent = item.title;
  const current = { id: crypto.randomUUID(), item, field, active: true, concurrency };
  job = current;
  current.finished = createDownload(field, item, concurrency, n => begin(item, n), services, resume).start()
    .finally(() => { current.active = false; });
}
function snapshot() {
  if (!job) return null;
  const { id, field, active } = job;
  const state = { id, active, text: {}, hidden: {}, progress: field("progress").value, options: {},
    origin: field("access").dataset.origin };
  for (const key of jobText) state.text[key] = field(key).textContent;
  for (const key of jobVisibility) state.hidden[key] = field(key).hidden;
  for (const key of ["variant", "audio"]) {
    const select = field(key);
    state.options[key] = { labels: Array.from(select.options, o => o.text), index: select.selectedIndex };
  }
  return state;
}
chrome.runtime.onMessage.addListener((m, sender, reply) => {
  if (m?.target !== "transfer" || sender.id !== chrome.runtime.id) return;
  if (!job && (m.action === "restore" || m.action === "begin")) {
    checkpoint.load().then(record => {
      if (record) begin(record.item, record.concurrency, record);
      else if (m.action === "begin") begin(m.item);
      reply(snapshot());
    }).catch(error => reply({ error: error.message }));
    return true;
  }
  if (job && !job.active && !job.field("retrySaved").hidden &&
      (m.action === "begin" || (m.id === job.id && ["retrySaved", "discardSaved"].includes(m.action)))) {
    if (m.action === "begin" && (job.item.url !== m.item.url || job.item.mode !== m.item.mode)) {
      reply(snapshot());
      return;
    }
    const pending = job;
    pending.active = true;
    (async () => {
      if (m.action === "discardSaved") {
        await checkpoint.clear();
        pending.field("retrySaved").hidden = true;
        pending.field("discardSaved").hidden = true;
        pending.field("failure").hidden = true;
        pending.field("status").textContent = "Se descartaron los segmentos guardados.";
      } else {
        const record = await checkpoint.load();
        if (!record) throw new Error("La copia local ya no está disponible.");
        pending.active = false;
        begin(record.item, record.concurrency, record);
      }
    })().catch(error => { pending.field("status").textContent = error.message; })
      .finally(() => { pending.active = false; reply(snapshot()); });
    return true;
  }
  if (m.action === "begin" && job?.active && !job.field("choices").hidden &&
      job.item.url === m.item.url && job.item.mode !== m.item.mode) {
    const previous = job;
    previous.field("cancel").onclick();
    previous.finished.then(() => {
      if (job === previous) begin(m.item);
      reply(snapshot());
    }).catch(error => reply({ error: error.message }));
    return true;
  }
  if (m.action === "begin") begin(m.item);
  else if (job && m.id === job.id) {
    const field = job.field;
    if (["variant", "audio"].includes(m.action) && !field("choices").hidden) {
      const select = field(m.action);
      if (Number.isInteger(m.index) && m.index >= 0 && m.index < select.options.length) {
        select.selectedIndex = m.index;
        select.onchange?.();
      }
    }
    if (m.action === "start" && !field("choices").hidden) field("start").onclick?.();
    if (m.action === "cancel" && job.active) field("cancel").onclick?.();
    if (m.action === "retrySerial" && !job.active && !field("retrySerial").hidden) begin(job.item, 1);
    if (m.action === "authorized" && !field("access").hidden && m.index === field("access").dataset.origin) {
      if (job.active) field("access").onclick?.();
      else begin(job.item, job.concurrency);
    }
  }
  reply(snapshot());
});
