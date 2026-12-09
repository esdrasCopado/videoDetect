// Ejecutar con node --test tests/hls.test.mjs (Node 20 o posterior).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";
import Mediabunny from "../vendor/mediabunny/mediabunny-1.66.5.js";
const sample = name => readFileSync(new URL(name, import.meta.url));

const read = name => readFileSync(new URL("../" + name, import.meta.url), "utf8");
const base = "https://media.example/pruebas/master.m3u8";
function setup(fetch) {
  const nodes = {};
  const document = { getElementById: id => nodes[id] ||= {} };
  const ctx = vm.createContext({ URL, URLSearchParams, Blob, TextEncoder, TextDecoder, AbortController, performance,
    document, Mediabunny, WritableStream, window: { addEventListener() {}, removeEventListener() {} }, fetch });
  vm.runInContext(read("mp4.js"), ctx);
  for (const file of ["media-type.js", "hls.js"]) vm.runInContext(read(file), ctx);
  vm.runInContext(read("download.js"), ctx);
  const services = { downloads: { download: opts => ctx.chrome.downloads.download(opts) } };
  Object.assign(ctx, ctx.createDownload(document.getElementById, { title: "Prueba", url: base }, 4, () => {}, services));
  return ctx;
}

test("lista maestra con pistas alternativas y coma en el nombre", () => {
  const ctx = setup();
  const [v] = ctx.masterTracks('#EXTM3U\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",NAME="Español, MX",DEFAULT=YES,URI="es.m3u8"\n#EXT-X-STREAM-INF:BANDWIDTH=2000000,AUDIO="a",RESOLUTION=1280x720\nvideo.m3u8', base);
  assert.equal(v.audio[0].name, "Español, MX");
  assert.equal(v.audio[0].url, new URL("es.m3u8", base).href);
  assert.equal(v.bandwidth, 2000000);
});

const ranged = '#EXTM3U\n#EXT-X-MAP:URI="film",BYTERANGE="2@0"\n#EXTINF:2,\n#EXT-X-BYTERANGE:2@2\nfilm\n#EXTINF:2,\n#EXT-X-BYTERANGE:2\nfilm\n#EXT-X-ENDLIST';
test("HLS espera permiso para el CDN y continúa con la misma selección", async () => {
  const cdn = "https://cdn5.ducvomes.com";
  const calls = [];
  const ctx = setup(async url => {
    calls.push(url);
    return new Response(url === base ? "#EXTM3U\n#EXT-X-TARGETDURATION:1\n#EXTINF:1,\n" + cdn + "/clip.ts\n#EXT-X-ENDLIST" : sample("sample-av.ts"));
  });
  const field = ctx.document.getElementById;
  field("access").dataset = {};
  let saved;
  ctx.setTimeout = () => {};
  const running = ctx.createDownload(field, { url: base, title: "Episodio" }, 4, () => {}, {
    permissions: { contains: async () => false },
    downloads: { download: async opts => saved = opts.filename }
  }).run();
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(field("access").dataset.origin, cdn + "/*");
  assert.deepEqual(calls, [base]);
  field("access").onclick();
  await running;
  assert.deepEqual(calls, [base, cdn + "/clip.ts"]);
  assert.equal(saved, "Episodio.mp4");
});
test("YouTube: miniatura y descarga exclusiva de la pista AAC", async () => {
  const calls = [];
  const fixtures = {
    "master.m3u8": '#EXTM3U\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",NAME="Doblado",DEFAULT=YES,URI="dub.m3u8"\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",NAME="Español original",URI="audio.m3u8"\n#EXT-X-STREAM-INF:BANDWIDTH=900000,AUDIO="a"\nvideo.m3u8',
    "audio.m3u8": "#EXTM3U\n#EXTINF:2,\nsound\n#EXT-X-ENDLIST",
    sound: Uint8Array.of(255, 241, 80)
  };
  const ctx = setup(async url => {
    const key = new URL(url).pathname.split("/").pop();
    calls.push(key);
    return new Response(fixtures[key]);
  });
  assert.equal(ctx.youtubeThumbnail("https://www.youtube.com/watch?v=abcdefghijk"), "https://i.ytimg.com/vi/abcdefghijk/hqdefault.jpg");
  assert.equal(ctx.youtubeThumbnail("https://example.test/watch?v=abcdefghijk"), "");
  ctx.URL = class extends URL { static createObjectURL() { return "blob:test"; } };
  ctx.setTimeout = () => {};
  let filename;
  const services = { downloads: { download: async opts => filename = opts.filename } };
  const field = ctx.document.getElementById;
  ctx.Option = class {};
  Object.assign(field("audio"), { add() {}, replaceChildren() {} });
  const running = ctx.createDownload(field, { url: "https://manifest.googlevideo.com/master.m3u8", title: "Partido", mode: "audio" }, 4, () => {}, services).run();
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(field("qualityLabel").hidden, true);
  assert.equal(field("audio").selectedIndex, 1);
  assert.equal(field("start").textContent, "Descargar audio");
  field("start").onclick();
  await running;
  assert.deepEqual(calls, ["master.m3u8","audio.m3u8","sound"]);
  assert.equal(filename, "Partido.aac");
});
test("el host termina una descarga sin panel y devuelve el mismo trabajo al reconectar", async () => {
  let unblock, started, listener, filename, saves = 0;
  const waiting = new Promise(resolve => { started = resolve; });
  const gate = new Promise(resolve => { unblock = resolve; });
  const ctx = setup(async url => {
    if (url === base) return new Response("#EXTM3U\n#EXT-X-TARGETDURATION:1\n#EXTINF:1,\nclip.ts\n#EXT-X-ENDLIST");
    started();
    await gate;
    return new Response(sample("sample-av.ts"));
  });
  ctx.crypto = { randomUUID: () => "test-transfer" };
  ctx.checkpoint = { load: async () => null, save: async () => {}, put: async () => {}, clear: async () => {} };
  ctx.URL = class extends URL { static createObjectURL() { return "blob:test"; } };
  ctx.setTimeout = () => {};
  ctx.chrome = { runtime: { id: "test", onMessage: { addListener: f => { listener = f; } },
    sendMessage: async m => {
      if (m.type === "HLS_SAVED_FILE") return { value: filename };
      saves++; filename = m.options.filename; return { value: 1 };
    } } };
  vm.runInContext(read("job-view.js"), ctx);
  ctx.mountJob = () => {
    const fields = {};
    return id => fields[id] ||= { dataset: {}, options: [], hidden: true, textContent: "" };
  };
  vm.runInContext(read("transfer.js"), ctx);
  const message = (action, item) => new Promise(resolve =>
    listener({ target: "transfer", action, item }, { id: "test" }, resolve));
  const original = await message("begin", { url: base, title: "Episodio" });
  await waiting;
  assert.equal((await message("state")).active, true);
  // No existe un cliente mientras se recibe el segmento y se inicia el guardado.
  unblock();
  await new Promise(resolve => setTimeout(resolve, 0));
  let restored = await message("state");
  for (let i = 0; restored.active && i < 200; i++) {
    await new Promise(resolve => setTimeout(resolve, 10));
    restored = await message("state");
  }
  assert.equal(restored.id, original.id);
  assert.equal(restored.active, false);
  assert.equal(restored.progress, 100);
  assert.equal(restored.text.status, "Guardado: Episodio.mp4");
  assert.equal(filename, "Episodio.mp4");
  assert.equal(saves, 1);
});
test("al reanudar recupera las partes guardadas y solicita solo las pendientes", async () => {
  const calls = [];
  const ctx = setup(async url => { calls.push(url); return new Response("B"); });
  const parts = new Map([[0, new Blob(["A"])]]);
  const services = { checkpoint: { get: i => parts.get(i), put: (i,b) => parts.set(i,b) } };
  const dl = ctx.createDownload(ctx.document.getElementById, {}, 4, () => {}, services, {});
  const jobs = ["a","b"].map(name => ({ name, url: new URL(name, base).href }));
  const result = await dl.downloadParts(jobs);
  assert.deepEqual(calls, [jobs[1].url]);
  assert.equal(await new Blob(result).text(), "AB");
});

for (const failure of ["conversión", "guardado", "descarte"]) {
  test("recuperación de segmentos guardados · " + failure, async () => {
    let listener, record, requests = 0, saves = 0, fail = true;
    const parts = new Map();
    const ctx = setup(async url => {
      requests++;
      return new Response(url === base ? "#EXTM3U\n#EXT-X-TARGETDURATION:1\n#EXTINF:1,\nclip.ts\n#EXT-X-ENDLIST" : sample("sample-av.ts"));
    });
    const assemble = ctx.assembleMp4;
    ctx.assembleMp4 = (...args) => {
      if (fail && failure === "conversión") throw Error("Error de conversión");
      return assemble(...args);
    };
    ctx.crypto = { randomUUID: () => String(Math.random()) };
    ctx.checkpoint = { load: async () => record, save: async data => { record = data; },
      put: async (i, part) => parts.set(i, part), get: async i => parts.get(i),
      clear: async () => { record = null; parts.clear(); } };
    ctx.setTimeout = () => {};
    ctx.chrome = { runtime: { id: "test", onMessage: { addListener: fn => { listener = fn; } },
      sendMessage: async m => {
        if (m.type === "HLS_SAVE") { record.downloadId = ++saves; return { value: saves }; }
        if (m.restoring) return { value: false };
        return fail ? { error: "Guardado interrumpido" } : { value: "Episodio.mp4" };
      } } };
    vm.runInContext(read("job-view.js"), ctx);
    ctx.mountJob = () => {
      const fields = {};
      return id => fields[id] ||= { dataset: {}, options: [], hidden: true, textContent: "" };
    };
    vm.runInContext(read("transfer.js"), ctx);
    const send = (action, id) => new Promise(resolve => listener({ target: "transfer", action, id,
      item: { url: base, title: "Episodio" } }, { id: "test" }, resolve));
    const finish = () => vm.runInContext("job.finished", ctx);
    const original = await send("begin");
    await finish();
    assert.equal((await send("state")).hidden.retrySaved, false);
    assert.equal(record.partsReady, true);
    assert.equal(parts.size, 1);
    assert.equal(requests, 2);
    fail = false;
    if (failure === "descarte") {
      assert.equal((await send("discardSaved", original.id)).hidden.retrySaved, true);
    } else {
      await send("retrySaved", original.id);
      await finish();
      assert.equal((await send("state")).text.status, "Guardado: Episodio.mp4");
    }
    assert.equal(requests, 2);
    assert.equal(parts.size, 0);
    assert.equal(record, null);
  });
}
test("rangos exactos, orden de salida y paquete local", async () => {
  const ctx = setup(async (_, options) => {
    const range = options.headers.Range.slice(6);
    const start = Number(range.split("-")[0]);
    await new Promise(resolve => setTimeout(resolve, 8 - start));
    return new Response("abcdef".slice(start,start + 2), { status: 206, headers: { "content-range": "bytes " + range + "/6" } });
  });
  const plan = ctx.mediaPlan(ranged, base, "v");
  const parts = await ctx.downloadParts(plan.jobs);
  assert.equal(await new Blob(parts).text(), "abcdef");
  assert.doesNotMatch(plan.local, /BYTERANGE/);
  assert.match(plan.local, /URI="v0.mp4"/);
  const tar = ctx.tarArchive([["video.m3u8", new Blob([plan.local])]]);
  assert.equal(await tar.slice(0,10).text(), "video.m3u8");
  assert.equal(await tar.slice(512,512 + plan.local.length).text(), plan.local);
});

test("un segmento completo exige todos los bytes antes de guardar una respuesta con rango", async () => {
  const job = { name: "v0.ts", url: new URL("clip.ts", base).href };
  for (const [status, range] of [[206, "bytes 0-2/900"], [200, "bytes 0-2/900"],
    [206, "bytes 1-3/4"], [206, "bytes 0-2/*"], [206, null], [206, "bytes 0-899/900"]]) {
    const headers = range ? { "Content-Range": range } : {};
    const ctx = setup(() => new Response("abc", { status, headers }));
    const saved = [];
    const dl = ctx.createDownload(ctx.document.getElementById, { url: base }, 1, () => {}, {
      checkpoint: { put: (...args) => saved.push(args) }
    });
    await assert.rejects(dl.downloadParts([job]), /segmento completo|longitud recibida incorrecta/);
    assert.equal(saved.length, 0);
  }
  const ctx = setup(() => new Response("abc", { status: 206, headers: { "Content-Range": "bytes 0-2/3" } }));
  assert.equal(await (await ctx.downloadParts([job]))[0].text(), "abc");
});

test("rechaza rangos ignorados, listas vivas y cifrado", async () => {
  const ctx = setup(async () => new Response("archivo completo"));
  await assert.rejects(ctx.downloadParts(ctx.mediaPlan(ranged, base, "v").jobs), /rango solicitado/);
  assert.throws(() => ctx.mediaPlan("#EXTM3U\nfilm", base, "v"), /vivo/);
  assert.throws(() => ctx.masterTracks("#EXTM3U\n#EXT-X-KEY:METHOD=AES-128", base), /cifrado/);
});

test("cancelar aborta peticiones de segmentos en curso", async () => {
  const ctx = setup((_, opts) => new Promise((_, reject) => opts.signal.addEventListener("abort", () => reject(opts.signal.reason))));
  const result = ctx.downloadParts(ctx.mediaPlan(ranged, base, "v").jobs);
  ctx.document.getElementById("cancel").onclick();
  await assert.rejects(result, { name: "AbortError" });
});

test("conserva el audio anterior al primer fotograma del TS", async () => {
  const ctx = setup();
  const plan = ctx.mediaPlan("#EXTM3U\n#EXT-X-TARGETDURATION:1\n#EXTINF:1,\nclip.ts\n#EXT-X-ENDLIST", base, "v");
  const clip = new Blob([sample("sample-av.ts")]);
  const mp4 = await ctx.assembleMp4(plan, null, [clip], new AbortController().signal, () => {});
  const input = new Mediabunny.Input({ formats: [Mediabunny.MP4], source: new Mediabunny.BlobSource(mp4) });
  try {
    const video = await input.getPrimaryVideoTrack();
    const audio = await input.getPrimaryAudioTrack();
    const packets = [];
    for await (const packet of new Mediabunny.EncodedPacketSink(audio).packets()) packets.push(packet);
    assert.equal(packets.length, 45);
    const lead = await video.getFirstTimestamp() - packets[0].timestamp;
    assert.ok(Math.abs(lead - 1024 / 44100) < 0.0001, `Ventaja del audio: ${lead} s`);
  } finally { input.dispose(); }
});

test("una variación del reloj AAC en TS no acumula desfase de decodificación en MP4", async () => {
  const ctx = setup();
  const ts = sample("sample-av.ts");
  // Delay the middle audio PES by 32 ticks of the 90 kHz transport clock.
  const pes = ts.indexOf(Buffer.from([0, 0, 1, 0xc0]), 7000);
  assert.equal(pes, 7150);
  ts[pes + 13] += 64;
  const plan = ctx.mediaPlan("#EXTM3U\n#EXT-X-TARGETDURATION:1\n#EXTINF:1,\nclip.ts\n#EXT-X-ENDLIST", base, "v");
  const mp4 = await ctx.assembleMp4(plan, null, [new Blob([ts])], new AbortController().signal, () => {});
  const bytes = Buffer.from(await mp4.arrayBuffer());
  const handler = bytes.indexOf("soun");
  const mediaData = bytes.indexOf("mdat");
  assert.ok(handler > 0 && mediaData > handler);
  const audioMetadata = bytes.subarray(handler, mediaData);
  const offsets = audioMetadata.indexOf("ctts");
  if (offsets >= 0) {
    const entries = audioMetadata.readUInt32BE(offsets + 8);
    for (let i = 0; i < entries; i++) assert.equal(audioMetadata.readInt32BE(offsets + 16 + 8 * i), 0);
  }
});

test("descarga video y audio separado en un MP4 con ambas pistas", async () => {
  const fixtures = {
    "master.m3u8": '#EXTM3U\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",NAME="Español",URI="sound.m3u8"\n#EXT-X-STREAM-INF:BANDWIDTH=100000,AUDIO="a"\nvideo.m3u8',
    "video.m3u8": "#EXTM3U\n#EXT-X-TARGETDURATION:1\n#EXTINF:1,\nclip.ts\n#EXT-X-ENDLIST",
    "sound.m3u8": "#EXTM3U\n#EXT-X-TARGETDURATION:1\n#EXTINF:1,\nsound.aac\n#EXT-X-ENDLIST",
    "clip.ts": sample("sample-video.ts"), "sound.aac": sample("sample.aac")
  };
  const ctx = setup(async url => new Response(fixtures[new URL(url).pathname.split("/").pop()]));
  ctx.location = { search: "?url=" + encodeURIComponent(base) + "&title=Prueba" };
  ctx.Option = class {};
  for (const id of ["variant", "audio"]) Object.assign(ctx.document.getElementById(id), {
    selectedIndex: 0, add() {}, replaceChildren() {}
  });
  let archive, filename;
  ctx.URL = class extends URL { static createObjectURL(blob) { archive = blob; return "blob:test"; } };
  ctx.chrome = { downloads: { download: async opts => { filename = opts.filename; } } };
  ctx.setTimeout = () => {};
  const result = ctx.run();
  await new Promise(resolve => setTimeout(resolve, 0));
  ctx.document.getElementById("start").onclick();
  await result;
  assert.equal(filename, "Prueba.mp4");
  const input = new Mediabunny.Input({ formats: [Mediabunny.MP4], source: new Mediabunny.BlobSource(archive) });
  try {
    assert.equal(await (await input.getPrimaryVideoTrack()).getCodec(), "avc");
    assert.equal(await (await input.getPrimaryAudioTrack()).getCodec(), "aac");
  } finally { input.dispose(); }
});
