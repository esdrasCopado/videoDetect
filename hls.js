function attributes(line) {
  const attrs = {};
  for (const m of line.slice(line.indexOf(":") + 1).matchAll(/(?:^|,)([\w-]+)=("[^"]*"|[^,]*)/g)) {
    attrs[m[1]] = m[2].replace(/^"|"$/g, "");
  }
  return attrs;
}

function checkPlaylist(text) {
  if (!text.trimStart().startsWith("#EXTM3U")) throw new Error("La respuesta no es una lista HLS.");
  for (const line of text.trim().split(/\r?\n/)) {
    if (!/^#EXT-X-(?:SESSION-)?KEY:/.test(line)) continue;
    const key = attributes(line);
    if (key.KEYFORMAT && key.KEYFORMAT !== "identity") throw new Error("La lista declara protección DRM o un formato de clave externo.");
    if (key.METHOD !== "NONE") throw new Error("La lista declara cifrado " + (key.METHOD || "desconocido") + ".");
  }
}

function masterTracks(text, base) {
  checkPlaylist(text);
  const lines = text.trim().split(/\r?\n/).map(s => s.trim()).filter(Boolean);
  const audio = lines.filter(l => l.startsWith("#EXT-X-MEDIA:")).map(attributes).filter(a => a.TYPE === "AUDIO");
  return lines.flatMap((line, i) => {
    if (!line.startsWith("#EXT-X-STREAM-INF:")) return [];
    const v = attributes(line);
    const uri = lines.slice(i + 1).find(l => !l.startsWith("#"));
    if (!uri) throw new Error("Variante HLS sin dirección.");
    const resolution = /^\d+x\d+$/.test(v.RESOLUTION) ? v.RESOLUTION : undefined;
    const audioOnly = !resolution && /^(mp4a|ac-3|ec-3|opus|mp3)([.\w-]*)(,(mp4a|ac-3|ec-3|opus|mp3)[.\w-]*)*$/i.test(v.CODECS || "");
    return [{ url: httpUrl(uri, base).href, resolution, bandwidth: Number(v.BANDWIDTH) || 0, audioOnly,
      audio: audio.filter(a => a["GROUP-ID"] === v.AUDIO).map(a => {
        let tags = a.URI || "";
        try { tags = decodeURIComponent(decodeURIComponent(tags)); } catch {}
        const original = /\boriginal\b/i.test(a.NAME || "") || /\bacont[=/]original\b/i.test(tags);
        return { name: a.NAME || a.LANGUAGE, url: a.URI && httpUrl(a.URI, base).href, preferred: a.DEFAULT === "YES", original };
      }) }];
  }).sort((a,b) => b.bandwidth - a.bandwidth);
}

function mediaPlan(text, base, prefix) {
  checkPlaylist(text);
  if (!/^#EXT-X-ENDLIST\s*$/m.test(text)) throw new Error("Transmisión en vivo o lista aún incompleta.");
  const jobs = [], local = [];
  let pendingRange, previous, hasMap = false, count = 0, discontinuity = false;
  function part(uri, spec, map) {
    const url = httpUrl(uri, base).href;
    let range;
    if (spec !== undefined) {
      const match = /^(\d+)(?:@(\d+))?$/.exec(spec);
      if (!match) throw new Error("Rango de bytes inválido.");
      const length = Number(match[1]);
      const start = match[2] !== undefined ? Number(match[2]) : previous?.url === url ? previous.range?.end + 1 : NaN;
      const end = start + length - 1;
      if (!Number.isSafeInteger(start) || !length || !Number.isSafeInteger(end)) throw new Error("Rango de bytes sin desplazamiento válido.");
      range = { start, end, length };
    }
    const extension = map ? "mp4" : new URL(url).pathname.match(/\.(aac|ac3|ec3|mp3|ts|m4s|mp4)$/i)?.[1] || (hasMap ? "m4s" : "ts");
    const job = { url, range, name: prefix + jobs.length + "." + extension };
    if (!map) previous = job;
    jobs.push(job);
    return job.name;
  }
  for (const raw of text.trim().split(/\r?\n/)) {
    const line = raw.trim();
    if (line.startsWith("#EXT-X-BYTERANGE:")) pendingRange = line.split(":")[1];
    else if (line.startsWith("#EXT-X-MAP:")) {
      const a = attributes(line);
      if (!a.URI) throw new Error("Falta el recurso de inicialización.");
      hasMap = true;
      local.push('#EXT-X-MAP:URI="' + part(a.URI, a.BYTERANGE, true) + '"');
    } else if (line && !line.startsWith("#")) {
      local.push(part(line, pendingRange, false));
      pendingRange = undefined;
      count++;
    } else if (/^#(?:EXTM3U$|EXTINF:|EXT-X-(?:VERSION:|TARGETDURATION:|MEDIA-SEQUENCE:|DISCONTINUITY$|ENDLIST$|PROGRAM-DATE-TIME:))/.test(line)) {
      local.push(line);
      if (line === "#EXT-X-DISCONTINUITY") discontinuity = true;
    }
  }
  if (!count) throw new Error("Lista sin segmentos.");
  return { jobs, local: local.join("\n") + "\n", hasMap, packageNeeded: discontinuity || local.filter(l => l.startsWith("#EXT-X-MAP")).length > 1 };
}

// Packed AAC in HLS may start with an ID3 timestamp, even on extensionless URLs.
async function isPackedAac(blob) {
  let bytes = new Uint8Array(await blob.slice(0, 10).arrayBuffer());
  if (bytes.length === 10 && String.fromCharCode(...bytes.slice(0, 3)) === "ID3") {
    const size = bytes.slice(6, 10).reduce((n, b) => n * 128 + (b & 127), 0);
    const offset = 10 + size + (bytes[3] === 4 && (bytes[5] & 16) ? 10 : 0);
    bytes = new Uint8Array(await blob.slice(offset, offset + 2).arrayBuffer());
  }
  return bytes[0] === 255 && (bytes[1] & 246) === 240;
}

// Store offline playlists and segments without copying their payloads into JS arrays.
function tarArchive(files) {
  const parts = [];
  const encoder = new TextEncoder();
  for (const [name, blob] of files) {
    const header = new Uint8Array(512);
    const put = (offset, value) => header.set(encoder.encode(value), offset);
    put(0, name); put(100, "0000644"); put(108, "0000000"); put(116, "0000000");
    put(124, blob.size.toString(8).padStart(11, "0")); put(136, "00000000000");
    put(148, "        "); put(156, "0"); put(257, "ustar"); put(263, "00");
    put(148, header.reduce((a,b) => a+b, 0).toString(8).padStart(6, "0") + "\0 ");
    parts.push(header, blob, new Uint8Array((512 - blob.size % 512) % 512));
  }
  return new Blob([...parts, new Uint8Array(1024)], { type: "application/x-tar" });
}
