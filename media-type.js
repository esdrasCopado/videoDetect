function mediaType(value = "") {
  const mime = value.split(";")[0].trim().toLowerCase();
  if (["application/vnd.apple.mpegurl", "application/mpegurl", "application/x-mpegurl", "audio/mpegurl", "audio/x-mpegurl"].includes(mime)) return "hls";
  if (mime === "application/dash+xml") return "dash";
  if (["video/mp2t", "video/iso.segment", "audio/iso.segment", "application/vnd.yt-ump"].includes(mime)) return "segment";
  if (mime.startsWith("video/")) return "video";
  return null;
}
function httpUrl(raw, base) {
  const url = new URL(raw, base);
  if (!["http:", "https:"].includes(url.protocol)) throw new Error("Se requiere una dirección HTTP o HTTPS.");
  return url;
}
function hostPattern(raw) {
  const url = httpUrl(raw);
  return url.protocol + "//" + url.hostname + "/*";
}
function youtubePlaybackType(raw, mime) {
  try {
    const url = new URL(raw);
    if (!/(^|\.)googlevideo\.com$/.test(url.hostname) || !/^\/videoplayback\/?$/.test(url.pathname)) return null;
    const type = (url.searchParams.get("mime") || mime || "").split(";")[0].toLowerCase();
    if (url.searchParams.get("ump") === "1" || url.searchParams.has("range") || url.searchParams.has("sq") || !type.startsWith("video/")) return "segment";
    return "video";
  } catch { return null; }
}
function resourceExtension(raw) {
  try {
    const url = httpUrl(raw);
    const path = decodeURIComponent(url.pathname);
    if (/(^|\.)(googlevideo\.com|youtube\.com)$/.test(url.hostname)) {
      if (/^\/api\/manifest\/hls_(playlist|variant)(\/|$)/i.test(path)) return "m3u8";
      if (/^\/api\/manifest\/dash(\/|$)/i.test(path)) return "mpd";
    }
    return path.match(/\.(m3u8|mpd|ts|m4s|mp4|m4v|webm|mov|ogv|ogg|mkv|avi|mpg|mpeg)$/i)?.[1].toLowerCase();
  } catch { return undefined; }
}
function detectedSourceType(raw, mime, hint) {
  const ext = resourceExtension(raw);
  const fromMime = mediaType(mime);
  if (ext === "m3u8" || fromMime === "hls") return "hls";
  if (ext === "mpd" || fromMime === "dash") return "dash";
  const playback = youtubePlaybackType(raw, mime);
  if (ext === "ts" || ext === "m4s" || fromMime === "segment" || playback === "segment") return null;
  return fromMime || playback || (ext ? "video" : hint);
}
function downloadName(title, extension = "") {
  let base = String(title || "VideoDetect").normalize("NFKC")
    .replace(/[\\/:*?"<>|\x00-\x1f]/g, " ").replace(/\s+/g, " ")
    .slice(0, 120).replace(/^[. ]+|[. ]+$/g, "") || "VideoDetect";
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(base)) base = "_" + base;
  const suffix = extension ? "." + extension.replace(/^\./, "") : "";
  return base.toLowerCase().endsWith(suffix.toLowerCase()) ? base : base + suffix;
}
function youtubeThumbnail(raw) {
  try {
    const url = new URL(raw);
    if (!/(^|\.)youtube(?:-nocookie)?\.com$/.test(url.hostname)) return "";
    const id = url.pathname === "/watch" ? url.searchParams.get("v")
      : url.pathname.match(/^\/(?:shorts|embed|live)\/([^/]+)/)?.[1];
    return /^[A-Za-z0-9_-]{11}$/.test(id || "") ? "https://i.ytimg.com/vi/" + id + "/hqdefault.jpg" : "";
  } catch { return ""; }
}
