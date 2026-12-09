(() => {
  if (!/(^|\.)youtube(?:-nocookie)?\.com$/.test(location.hostname)) return [];
  const page = new URL(location.href);
  const id = page.searchParams.get("v") || page.pathname.match(/^\/(?:embed|shorts|live)\/([^/]+)/)?.[1];
  if (!id) return [];
  let current;
  try { current = document.getElementById("movie_player")?.getPlayerResponse?.(); } catch {}
  const sources = new Map();
  const watch = document.querySelector?.("ytd-watch-flexy, ytm-watch");
  for (let response of [current, watch?.playerData, window.ytInitialPlayerResponse, window.ytplayer?.config?.args?.player_response]) {
    if (typeof response === "string") {
      try { response = JSON.parse(response); } catch { continue; }
    }
    if (response?.videoDetails?.videoId !== id || response.playabilityStatus?.status !== "OK") continue;
    const data = response.streamingData;
    function add(url, type, mime, resolution) {
      if (typeof url !== "string" || !url.startsWith("https://")) return;
      sources.set(url, { url, type, mime, resolution, youtubePage: location.href, label: response.videoDetails.title });
    }
    add(data?.hlsManifestUrl, "hls");
    add(data?.dashManifestUrl, "dash");
    for (const f of data?.formats || []) {
      if (!f.drmFamilies?.length && !f.licenseInfos?.length && f.mimeType?.startsWith("video/"))
        add(f.url, "video", f.mimeType.split(";")[0], f.qualityLabel);
    }
  }
  return [...sources.values()];
})();
