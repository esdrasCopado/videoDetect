import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const read = file => readFileSync(new URL("../" + file, import.meta.url), "utf8");
const playback = "https://r1.googlevideo.com/videoplayback";

test("la detección omite UMP y fragmentos, y conserva el MP4 y la lista HLS", () => {
  const ctx = vm.createContext({ URL });
  vm.runInContext(read("media-type.js"), ctx);
  const video = playback + "?mime=video%2Fmp4";
  assert.equal(ctx.detectedSourceType(video, "application/vnd.yt-ump"), null);
  assert.equal(ctx.detectedSourceType(video + "&ump=1"), null);
  assert.equal(ctx.detectedSourceType("https://media.example/part.m4s", "video/mp4"), null);
  assert.equal(ctx.detectedSourceType("https://media.example/part.ts"), null);
  assert.equal(ctx.detectedSourceType(video, "video/mp4"), "video");
  assert.equal(ctx.detectedSourceType("https://media.example/list.m3u8"), "hls");
});

test("YouTube recupera las fuentes del video actual aunque performance solo muestre fragmentos", () => {
  const response = {
    videoDetails: { videoId: "abcdefghijk", title: "Clip" }, playabilityStatus: { status: "OK" },
    streamingData: { formats: [{ url: playback, mimeType: "video/mp4", qualityLabel: "360p" }],
      hlsManifestUrl: "https://manifest.googlevideo.com/test.m3u8" }
  };
  const ctx = vm.createContext({ URL, location: new URL("https://www.youtube.com/watch?v=abcdefghijk"),
    document: { getElementById: () => ({ getPlayerResponse: () => response }) },
    window: { ytInitialPlayerResponse: { ...response, videoDetails: { videoId: "otro" }, streamingData: { hlsManifestUrl: "https://example.com/old" } } }
  });
  assert.deepEqual(Array.from(vm.runInContext(read("youtube-sources.js"), ctx), item => item.url),
    [response.streamingData.hlsManifestUrl, playback]);
});

function scan(urls) {
  const video = { currentSrc: "blob:https://www.youtube.com/clip", src: "", querySelectorAll: () => [], getAttribute: () => null };
  const ctx = vm.createContext({
    URL, location: new URL("https://www.youtube.com/watch?v=abcdefghijk"),
    document: { title: "Clip - YouTube", querySelector: () => null, querySelectorAll: selector => selector === "video" ? [video] : [] },
    performance: { getEntriesByType: () => urls.map(name => ({ name })) }
  });
  for (const file of ["media-type.js", "video-title.js"]) vm.runInContext(read(file), ctx);
  return vm.runInContext(read("content.js"), ctx).items;
}

test("conserva el manifiesto entre peticiones de segmentos de YouTube", () => {
  const manifest = "https://manifest.googlevideo.com/api/manifest/hls_playlist/id/demo";
  const items = scan([manifest, ...Array.from({ length: 200 }, (_, i) => playback + "?ump=1&sq=" + i)]);
  assert.deepEqual(Array.from(items, item => [item.url, item.type]), [[manifest, "hls"]]);
  const ctx = vm.createContext({ URL });
  vm.runInContext(read("media-type.js"), ctx);
  assert.equal(ctx.detectedSourceType(manifest, "video/mp2t"), "hls");
  assert.equal(ctx.detectedSourceType(playback, "application/vnd.apple.mpegurl"), "hls");
});

test("recupera la lista de la página actual al cambiar de video en YouTube", () => {
  const url = "https://manifest.googlevideo.com/api/manifest/hls_variant/id/actual";
  const data = { videoDetails: { videoId: "MZsDgKYPXq0" }, playabilityStatus: { status: "OK" }, streamingData: { hlsManifestUrl: url } };
  const ctx = vm.createContext({ URL, location: new URL("https://www.youtube.com/watch?v=MZsDgKYPXq0"),
    window: {}, document: { getElementById: () => null, querySelector: () => ({ playerData: data }) } });
  assert.deepEqual(Array.from(vm.runInContext(read("youtube-sources.js"), ctx), item => [item.url, item.type]), [[url, "hls"]]);
});

test("YouTube con reproductor blob y URL de video sin extensión ni MIME de respuesta", () => {
  const url = playback + "?mime=video%2Fmp4";
  const items = scan([url]);
  assert.deepEqual(Array.from(items, item => [item.type, item.url]), [["video", url]]);
});

test("YouTube distingue el reproductor de las peticiones parciales y de audio", () => {
  const items = scan([playback + "?mime=video%2Fmp4&range=0-1000", playback + "?mime=audio%2Fwebm"]);
  assert.deepEqual(Array.from(items, item => item.type), ["player"]);
  assert.equal(scan([])[0].type, "player");
});

test("HLS solicita el dominio de la lista antes de iniciar y respeta la respuesta", async () => {
  const events = [], elements = new Map();
  let granted = false;
  const ctx = vm.createContext({
    URL, setInterval() {}, document: { getElementById(id) {
      if (!elements.has(id)) elements.set(id, {});
      return elements.get(id);
    } },
    chrome: {
      tabs: { query: () => new Promise(() => {}) },
      permissions: { request: async ({ origins }) => { events.push(origins[0]); return granted; } },
      runtime: { getManifest: () => ({}), sendMessage: async message => { if (message.type) events.push(message.type); } }
    }
  });
  for (const file of ["media-type.js", "popup.js"]) vm.runInContext(read(file), ctx);
  const item = { url: "https://nika.playmudos.com/example.m3u8" };
  await ctx.startPanelDownload(item);
  granted = true;
  await ctx.startPanelDownload(item);
  assert.deepEqual(events, ["https://nika.playmudos.com/*", "https://nika.playmudos.com/*", "HLS_BEGIN"]);
});
