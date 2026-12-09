function createDownload(el, item, concurrency, retry, services = chrome, resume) {
  const disk = services.checkpoint;
  const controller = new AbortController();
  const MAX_BYTES = 1_500_000_000;
  const MAX_PARTS = 12000;
  let received = 0;
  let cancelled = false;
  let phase = "Abrir la lista inicial";
  let finishedParts = 0, totalParts = 0;
  let unloading = false;
  let partsReady = Boolean(resume?.partsReady);
  const closing = () => { unloading = true; controller.abort(); };

  el("cancel").onclick = () => { cancelled = true; controller.abort(); };

  function offerAccess(url) {
    const button = el("access");
    button.textContent = "Autorizar " + new URL(url).hostname + " y reintentar";
    button.hidden = false;
    button.dataset.origin = hostPattern(url);
  }

  const allowed = new Set([hostPattern(item.url || "https://invalid.example")]);
  async function authorizeResources(urls) {
    if (!services.permissions) return;
    for (const origin of new Set(urls.map(hostPattern))) {
      if (allowed.has(origin)) continue;
      if (!await services.permissions.contains({ origins: [origin] })) {
        const access = el("access");
        access.dataset.origin = origin;
        access.hidden = false;
        access.textContent = "Autorizar " + new URL(origin).hostname + " y continuar";
        el("status").textContent = "Esperando permiso para leer los recursos de " + new URL(origin).hostname;
        await new Promise((resolve, reject) => {
          controller.signal.throwIfAborted();
          const abort = () => reject(controller.signal.reason);
          controller.signal.addEventListener("abort", abort, { once: true });
          access.onclick = () => {
            controller.signal.removeEventListener("abort", abort);
            resolve();
          };
        });
        access.hidden = true;
        access.onclick = null;
      }
      allowed.add(origin);
    }
  }

  function publicAddress(raw) {
    const url = new URL(raw);
    return url.origin + url.pathname;
  }

  async function serverReason(response) {
    if (!response.headers.get("content-type")?.toLowerCase().includes("json") || !response.body) return "";
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let text = "", bytes = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        bytes += value.byteLength;
        if (bytes > 8192) { await reader.cancel(); return ""; }
        text += decoder.decode(value, { stream: true });
      }
      const data = JSON.parse(text + decoder.decode());
      const reason = [data?.code, data?.error?.code, data?.error?.message, data?.message, data?.error, data?.detail]
        .filter(v => typeof v === "string" || typeof v === "number");
      return [...new Set(reason)].join(" · ").replace(/https?:\/\/\S+/gi, "[enlace]").replace(/\s+/g, " ").slice(0, 320);
    } catch { return ""; }
    finally { reader.releaseLock(); }
  }

  async function request(url, stage, range) {
    const context = [stage, "GET " + publicAddress(url)];
    if (range) context.push("Rango solicitado: bytes=" + range.start + "-" + range.end);
    let response;
    try {
      response = await fetch(url, { credentials: "include", cache: "no-store", signal: controller.signal, headers: range ? { Range: `bytes=${range.start}-${range.end}` } : {} });
    } catch (cause) {
      controller.signal.throwIfAborted();
      const granted = await services.permissions.contains({ origins: [hostPattern(url)] }).catch(() => null);
      if (granted === false) offerAccess(url);
      context.push("Permiso para el dominio: " + (granted === null ? "desconocido" : granted ? "concedido" : "sin conceder"));
      context.push("Error del navegador: " + cause.name);
      throw Object.assign(new Error([...context, "No se recibió una respuesta HTTP. La conexión y las restricciones de origen (CORS) son posibles causas."].join("\n")), { transient: true });
    }
    if (response.ok) return response;
    if (response.redirected) context.push("Destino final: " + publicAddress(response.url));
    context.push(`HTTP ${response.status} ${response.statusText}`.trim());
    for (const name of ["date", "content-type", "x-request-id", "cf-ray", "retry-after", "content-range"]) {
      const value = response.headers.get(name);
      if (value) context.push(name + ": " + value);
    }
    if (response.status === 401) context.push("El servidor requiere autenticación.");
    if (response.status === 404) context.push("El recurso ya no está disponible en esta dirección.");
    const reason = await serverReason(response);
    if (reason) context.push("Detalle del servidor: " + reason);
    else if (response.status === 403) context.push("El servidor denegó el acceso. Comprueba si el video sigue disponible en la página original. El administrador del servidor puede consultar esta petición por su identificador y hora.");
    throw Object.assign(new Error(context.join("\n")), { status: response.status, transient: response.status === 408 || response.status === 429 || response.status >= 500 });
  }

  async function fetchPlaylist(url, stage) {
    await authorizeResources([url]);
    const response = await request(url, stage);
    const reader = response.body?.getReader();
    if (!reader) throw new Error(stage + ": lista vacía.");
    const decoder = new TextDecoder();
    let body = "", bytes = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        bytes += value.byteLength;
        if (bytes > 4 * 1024 * 1024) throw new Error(stage + ": lista superior a 4 MiB.");
        body += decoder.decode(value, { stream: true });
      }
      body += decoder.decode();
    } finally { reader.releaseLock(); }
    if (!body.trimStart().startsWith("#EXTM3U")) throw new Error([stage, publicAddress(url), "HTTP " + response.status, "Tipo recibido: " + (response.headers.get("content-type") || "desconocido"), "La respuesta no empieza con #EXTM3U."].join("\n"));
    return { text: body, url: response.url || url };
  }


  const youtube = /(^|\.)(youtube\.com|googlevideo\.com|youtube-nocookie\.com)$/.test(new URL(item.url || "https://invalid.example").hostname);
  function audioOptions(tracks, onlyAudio) {
    const audio = el("audio");
    audio.replaceChildren();
    tracks.forEach((a, i) => {
      let label = a.name || "Pista " + (i + 1);
      if (youtube && a.original && !/\boriginal\b/i.test(label)) label += " · Original";
      if (!onlyAudio && !a.url) label += " · integrada";
      audio.add(new Option(label, i));
    });
    const original = youtube ? tracks.findIndex(a => a.original) : -1;
    audio.selectedIndex = original >= 0 ? original : Math.max(0, tracks.findIndex(a => a.preferred));
    el("audioLabel").hidden = !tracks.length;
  }
  async function confirmChoice(onlyAudio) {
    el("qualityLabel").hidden = onlyAudio;
    el("start").textContent = onlyAudio ? "Descargar audio" : "Descargar variante";
    el("choices").hidden = false;
    el("status").textContent = onlyAudio ? "Elige la pista de audio." : "Selecciona la calidad y la pista de audio.";
    await new Promise((resolve, reject) => {
      controller.signal.throwIfAborted();
      el("start").onclick = resolve;
      controller.signal.addEventListener("abort", () => reject(controller.signal.reason), { once: true });
    });
    el("choices").hidden = true;
  }
  async function choose(variants) {
    const select = el("variant"), audio = el("audio");
    variants.forEach((v, i) => select.add(new Option([
      i === 0 && "Mejor calidad anunciada", v.resolution || "Variante " + (i + 1),
      v.bandwidth && (v.bandwidth / 1e6).toFixed(2) + " Mbps"
    ].filter(Boolean).join(" · "), i)));
    function updateAudio() {
      const tracks = variants[select.selectedIndex].audio;
      audioOptions(tracks, false);
    }
    updateAudio();
    select.onchange = updateAudio;
    await confirmChoice(false);
    const v = variants[select.selectedIndex];
    return { ...v, selectedAudio: v.audio[audio.selectedIndex]?.url };
  }

  async function downloadParts(jobs) {
    totalParts = jobs.length;
    const parts = new Array(jobs.length);
    const sizes = jobs.map(j => j.range?.length || 0);
    let unknown = sizes.filter(s => !s).length, total = sizes.reduce((a,b) => a+b, 0);
    let next = 0, complete = 0;
    const start = performance.now();
    function report() {
      const size = (received / 1048576).toFixed(1) + " MiB";
      const speed = (received * 8 / Math.max(1, performance.now() - start) / 1000).toFixed(2);
      el("detail").textContent = size + (unknown ? "" : " de " + (total / 1048576).toFixed(1) + " MiB") + " · " + speed + " Mbps";
      el("progress").value = 100 * (unknown ? complete / jobs.length : received / Math.max(1,total));
      el("status").textContent = complete + " de " + jobs.length + " recursos recibidos";
    }
    async function worker() {
      while (next < jobs.length) {
        controller.signal.throwIfAborted();
        const index = next++, job = jobs[index], range = job.range;
        if (resume && disk) {
          const cached = await disk.get(index);
          if (cached) {
            parts[index] = cached;
            if (!sizes[index]) { sizes[index] = cached.size; total += cached.size; unknown--; }
            received += cached.size;
            complete++; finishedParts = complete; report();
            continue;
          }
          if (partsReady) throw new Error("Falta un segmento en la copia local. Descarta la copia e inicia la descarga otra vez.");
        }
        const stage = "Recurso " + (index + 1) + "/" + jobs.length + " · " + job.name;
        const response = await request(job.url, stage, range);
        const contentRange = response.headers.get("content-range");
        const match = /^bytes (\d+)-(\d+)\/(\d+|\*)$/i.exec(contentRange || "");
        let length = response.headers.get("content-encoding") ? 0 : Number(response.headers.get("content-length"));
        if (range) {
          if (response.status !== 206 || !match || +match[1] !== range.start || +match[2] !== range.end)
            throw new Error(stage + ": el servidor no devolvió el rango solicitado.\nGET " + publicAddress(job.url) + "\nEsperado: bytes " + range.start + "-" + range.end + "\nRecibido: HTTP " + response.status + " · Content-Range: " + (response.headers.get("content-range") || "ausente"));
        } else if (response.status === 206 || contentRange !== null) {
          const fullSize = Number(match?.[3]);
          if (!match || +match[1] !== 0 || !Number.isSafeInteger(fullSize) || fullSize <= 0 ||
              +match[2] !== fullSize - 1 || (length > 0 && length !== fullSize)) {
            throw new Error(stage + ": se solicitó el segmento completo.\nGET " + publicAddress(job.url) +
              "\nRecibido: HTTP " + response.status + " · Content-Range: " + (contentRange || "ausente"));
          }
          // Fetch decodes compressed bodies; the range refers to the encoded representation.
          if (!response.headers.get("content-encoding")) length = fullSize;
        }
        if (!sizes[index] && length > 0) {
          sizes[index] = length; total += length; unknown--;
        }
        if (total > MAX_BYTES) throw new Error("El contenido supera el límite combinado de 1.5 GB.");
        const reader = response.body?.getReader();
        if (!reader) throw new Error(stage + ": respuesta vacía.");
        const chunks = [];
        let bytes = 0;
        try {
          while (true) {
            const { value, done } = await reader.read();
            if (done) break;
            received += value.byteLength; bytes += value.byteLength;
            if (received > MAX_BYTES) throw new Error("El contenido supera el límite combinado de 1.5 GB.");
            chunks.push(value); report();
          }
        } catch (error) {
          if (error.name !== "TypeError") throw error;
          throw Object.assign(new Error(stage + ": lectura interrumpida después de " + bytes + " bytes.\nGET " + publicAddress(job.url)), { transient: true });
        } finally { reader.releaseLock(); }
        if (!bytes || (sizes[index] && bytes !== sizes[index])) throw Object.assign(new Error(stage + ": longitud recibida incorrecta.\nGET " + publicAddress(job.url) + "\nEsperado: " + (sizes[index] || "desconocido") + " bytes. Recibido: " + bytes + " bytes."), { transient: true });
        if (!sizes[index]) { sizes[index] = bytes; total += bytes; unknown--; }
        parts[index] = new Blob(chunks);
        if (disk) await disk.put(index, parts[index]);
        complete++; finishedParts = complete; report();
      }
    }
    let failure;
    await Promise.all(Array.from({ length: Math.min(concurrency,jobs.length) }, async () => {
      try { await worker(); }
      catch (error) { failure ||= error; controller.abort(); }
    }));
    if (failure) throw failure;
    return parts;
  }

  function safeFileName(value) {
    return (value || "VideoDetect-HLS")
      .normalize("NFKC")
      .replace(/[\\/:*?"<>|\x00-\x1f]/g, " ")
      .replace(/\s+/g, " ")
      .replace(/[. ]+$/g, "")
      .slice(0, 120) || "VideoDetect-HLS";
  }


  async function run() {
    const title = safeFileName(item.title);
    if (resume?.downloadId && services.downloads.existing) {
      const filename = await services.downloads.existing(resume.downloadId);
      if (filename) { el("status").textContent = "Guardado: " + filename; return; }
    }
    let media = resume?.media || await fetchPlaylist(httpUrl(item.url).href, "Lista HLS inicial");
    const variants = resume ? [] : masterTracks(media.text, media.url);
    let { audio, resolution, bandwidth } = resume || {};
    const onlyAudio = item.mode === "audio";
    if (onlyAudio && !resume) {
      const available = variants.flatMap(v => [...v.audio, ...(v.audioOnly ? [{ url: v.url, name: v.bandwidth ? Math.round(v.bandwidth / 1000) + " kb/s" : "Audio" }] : [])]).filter(a => a.url);
      const tracks = [...new Map(available.map(a => [a.url, a])).values()];
      if (!tracks.length) throw new Error("Esta fuente HLS no anuncia una pista de audio independiente. Prueba la lista principal del video o elige Descargar.");
      audioOptions(tracks, true);
      await confirmChoice(true);
      const track = tracks[el("audio").selectedIndex];
      phase = "Abrir la pista de audio";
      media = await fetchPlaylist(track.url, "Lista de audio");
    } else if (variants.length) {
      phase = "Elegir y abrir la variante HLS";
      const v = await choose(variants);
      resolution = v.resolution;
      bandwidth = v.bandwidth;
      media = await fetchPlaylist(v.url, "Lista de la variante seleccionada");
      if (v.selectedAudio) audio = await fetchPlaylist(v.selectedAudio, "Lista de audio");
    }
    el("metadata").textContent = [title, onlyAudio ? "Solo audio" : resolution].filter(Boolean).join(" · ");
    phase = "Validar listas y preparar segmentos";
    const video = mediaPlan(media.text, media.url, "v");
    const sound = audio && mediaPlan(audio.text, audio.url, "a");
    const jobs = video.jobs.concat(sound?.jobs || []);
    if (jobs.length > MAX_PARTS) throw new Error("La lista supera el límite de 12 000 recursos.");
    const record = resume || { item, concurrency, media, audio, resolution, bandwidth };
    if (disk && !resume) await disk.save(record);
    phase = "Descargar segmentos";
    if (!partsReady) await authorizeResources(jobs.map(job => job.url));
    const parts = await downloadParts(jobs);
    controller.signal.throwIfAborted();
    if (disk && !partsReady) {
      partsReady = true;
      await disk.save({ ...record, partsReady: true });
    }
    phase = "Ensamblar y guardar el archivo";
    let blob, extension;
    if (!onlyAudio) {
      extension = ".mp4";
      el("status").textContent = "Preparando MP4…";
      blob = await assembleMp4(video, sound, parts, controller.signal, percent => {
        el("status").textContent = "Preparando MP4 · " + percent + " %";
        el("progress").value = percent;
      });
    } else {
      const header = new Uint8Array(await parts[0].slice(0, 377).arrayBuffer());
      const ts = header[0] === 0x47 && header[188] === 0x47 && header[376] === 0x47;
      const box = String.fromCharCode(...header.subarray(4, 8));
      const mp4 = !ts && (["ftyp", "styp", "moof"].includes(box) || video.hasMap);
      if (onlyAudio && await isPackedAac(parts[0])) {
        extension = ".aac";
        blob = new Blob(parts, { type: "audio/aac" });
      } else if (onlyAudio && mp4) {
        extension = ".m4a";
        blob = new Blob(parts, { type: "audio/mp4" });
      } else if (onlyAudio && !ts) {
        throw new Error("El formato de esta pista de audio no es compatible con el guardado directo.");
      } else {
        extension = mp4 ? ".mp4" : ".ts";
        blob = new Blob(parts, { type: mp4 ? "video/mp4" : "video/mp2t" });
      }
    }
    const url = URL.createObjectURL(blob);
    el("cancel").hidden = true;
    try {
      const filename = downloadName(title, extension);
      el("status").textContent = "Guardando " + filename;
      const actual = await services.downloads.download({ url, filename, saveAs: false, conflictAction: "uniquify" });
      el("status").textContent = "Guardado: " + actual;
      if (actual !== filename) el("detail").textContent = "Nombre solicitado: " + filename;
    } finally { setTimeout(() => URL.revokeObjectURL(url), 60000); }
  }
  function explainFailure(error) {
    const serial = error.transient && totalParts > 0 && concurrency > 1;
    let suggestion = "Vuelve al reproductor, actualiza la detección y comprueba si ofrece otra variante o una descarga directa.";
    if (error.status === 401 || error.status === 403) suggestion = "Comprueba el acceso desde el reproductor original y actualiza la detección. Si el proveedor sigue denegando la petición, usa su opción de descarga o facilita al soporte la hora y el identificador de petición.";
    else if (error.status === 429 || error.status === 503) suggestion = "Espera el plazo de Retry-After si aparece en el informe antes de volver a intentar.";
    else if (/1\.5 GB|12 000/.test(error.message)) suggestion = "Elige una variante de menor tamaño o usa la descarga directa que ofrezca el sitio.";
    else if (/DRM|cifrado/.test(error.message)) suggestion = "Usa la opción de descarga oficial del proveedor para este contenido protegido.";
    else if (/vivo/.test(error.message)) suggestion = "Espera a que termine la emisión y busca la grabación disponible bajo demanda.";
    if (serial) suggestion += " Puedes reiniciar desde cero con una sola petición a la vez.";
    const report = ["Hora UTC: " + new Date().toISOString(), "Etapa: " + phase, error.message,
      "Datos recibidos de audio y video: " + received.toLocaleString("es") + " bytes"];
    if (totalParts) report.push("Recursos completos: " + finishedParts + "/" + totalParts, "Peticiones simultáneas máximas: " + concurrency);
    if (el("metadata").textContent) report.push("Selección: " + el("metadata").textContent);
    el("report").textContent = report.join("\n");
    el("suggestion").textContent = suggestion;
    el("failure").hidden = false;
    el("retrySerial").hidden = !serial;
    el("retrySerial").onclick = () => retry(1);
    el("copyReport").onclick = async () => {
      try { await navigator.clipboard.writeText(el("report").textContent); el("copyReport").textContent = "Informe copiado"; }
      catch { el("copyReport").textContent = "Selecciona y copia el informe"; }
    };
  }
  async function start() {
    let keepParts = false;
    window.addEventListener("pagehide", closing, { once: true });
    try { await run(); }
    catch (error) {
      controller.abort();
      el("status").textContent = cancelled ? "Descarga cancelada" : "No se pudo descargar";
      el("detail").textContent = "";
      if (!cancelled) explainFailure(error);
      keepParts = Boolean(disk && partsReady && !cancelled);
      if (keepParts) {
        el("retrySaved").hidden = false;
        el("discardSaved").hidden = false;
        el("suggestion").textContent = "Los segmentos están guardados en este navegador. Reintenta con la copia local o descártala para liberar espacio.";
      }
      el("progress").hidden = true;
    } finally {
      window.removeEventListener("pagehide", closing);
      if (disk && !unloading && !keepParts) await disk.clear();
      el("choices").hidden = true;
      el("cancel").hidden = true;
    }
  }
  return { start, run, downloadParts };
}
