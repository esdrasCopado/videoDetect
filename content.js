(() => {
  const found = new Map();
  const add = (raw, label, hint, mime) => {
    const type = detectedSourceType(raw, mime, hint);
    if (!type || !raw || !/^https?:/i.test(raw)) return;
    let url;
    try { url = new URL(raw, location.href).href; } catch { return; }
    if (!found.has(url)) found.set(url, { url, type, label: (label || url.split("/").pop().split("?")[0] || "Video detectado").trim().slice(0, 180) });
  };
  const videos = document.querySelectorAll("video");
  const previews = globalThis.videoDetectPreviews ||= new WeakMap();
  function preview(video) {
    if (/^https?:/i.test(video.poster)) return video.poster;
    if (!video.videoWidth || !video.videoHeight || video.readyState < 2 || video.mediaKeys) return;
    const previous = previews.get(video);
    if (previous?.src === video.currentSrc) return previous.image;
    let image;
    try {
      const canvas = document.createElement("canvas");
      canvas.width = 192;
      canvas.height = Math.max(1, Math.min(256, Math.round(192 * video.videoHeight / video.videoWidth)));
      canvas.getContext("2d").drawImage(video, 0, 0, canvas.width, canvas.height);
      image = canvas.toDataURL("image/jpeg", 0.7);
    } catch { /* El navegador puede impedir leer fotogramas de otro origen. */ }
    previews.set(video, { src: video.currentSrc, image });
    return image;
  }
  videos.forEach((video, index) => {
    video.querySelectorAll("source[src]").forEach((source) => add(source.src, source.getAttribute("label") || `Video ${index + 1}`, "video", source.type));
    add(video.currentSrc, `Video ${index + 1}`, "video");
    const current = found.get(video.currentSrc);
    if (current && video.videoWidth && video.videoHeight) {
      current.resolution = `${video.videoWidth}×${video.videoHeight}`;
      if (Number.isFinite(video.duration) && video.duration > 0) current.duration = video.duration;
    }
    add(video.src, `Video ${index + 1}`, "video");
    const playerTitle = video.title || video.getAttribute("aria-label");
    if (playerTitle && !/^(video|reproductor|video player|reproductor de video)$/i.test(playerTitle.trim())) {
      for (const src of [video.currentSrc, video.src, ...Array.from(video.querySelectorAll("source[src]"), s => s.src)]) {
        if (found.has(src)) found.get(src).playerTitle = formatVideoTitle(playerTitle);
      }
    }
    const thumbnail = preview(video);
    if (thumbnail) {
      for (const src of [video.currentSrc, video.src, ...Array.from(video.querySelectorAll("source[src]"), s => s.src)]) {
        if (found.has(src)) found.get(src).thumbnail = thumbnail;
      }
    }
  });
  document.querySelectorAll("a[href]").forEach((link) => add(link.href, link.textContent || link.getAttribute("aria-label") || "Enlace de video"));
  const addResource = (url, mime) => add(url, "", undefined, mime);
  performance.getEntriesByType("resource").forEach(entry => addResource(entry.name, entry.contentType));
  globalThis.videoDetectObserved?.forEach((mime, url) => addResource(url, mime));
  if (videos.length === 1 && videos[0].currentSrc.startsWith("blob:")) {
    const streams = [...found.values()].filter(item => item.type === "hls" || item.type === "dash");
    if (streams.length === 1) streams[0].thumbnail = preview(videos[0]);
  }
  const cover = youtubeThumbnail(location.href);
  if (cover && videos.length && ![...found.values()].some(item => item.type === "video" || item.type === "hls")) {
    found.set(location.href, { url: location.href, type: "player", label: "Reproductor de YouTube", thumbnail: cover });
  }
  if (cover) for (const item of found.values()) {
    if (item.type !== "segment" && /(^|\.)googlevideo\.com$/.test(new URL(item.url).hostname)) item.thumbnail = cover;
  }
  const frameOrigins = new Set();
  for (const frame of document.querySelectorAll("iframe[src], frame[src]")) {
    if (/^https?:/i.test(frame.src) && !frame.hasAttribute("srcdoc")) frameOrigins.add(hostPattern(frame.src));
  }
  return { items: [...found.values()], title: detectPageTitle(), frameOrigins: [...frameOrigins], youtubePage: cover ? location.href : null };
})();
