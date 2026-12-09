// Only the already downloaded, selected tracks are visible to the HLS reader.
async function assembleMp4(video, audio, parts, signal, progress) {
  const M = Mediabunny;
  const files = new Map();
  const jobs = video.jobs.concat(audio?.jobs || []);
  jobs.forEach((job, i) => files.set(job.name, parts[i]));
  files.set("video.m3u8", new Blob([video.local]));
  if (audio) {
    files.set("audio.m3u8", new Blob([audio.local]));
    files.set("master.m3u8", new Blob(['#EXTM3U\n#EXT-X-VERSION:7\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",NAME="Audio",DEFAULT=YES,AUTOSELECT=YES,URI="audio.m3u8"\n#EXT-X-STREAM-INF:BANDWIDTH=1000000,AUDIO="a"\nvideo.m3u8\n']));
  }
  const source = new M.CustomPathedSource(audio ? "/master.m3u8" : "/video.m3u8", ({ path }) => {
    const file = files.get(path.replace(/^\//, ""));
    if (!file) throw new Error("Falta un recurso local para crear el MP4.");
    return new M.BlobSource(file);
  });
  const input = new M.Input({ formats: M.ALL_FORMATS, source });
  const fragments = [];
  const output = new M.Output({
    format: new M.Mp4OutputFormat({ fastStart: "in-memory" }),
    target: new M.AppendOnlyStreamTarget(new WritableStream({
      write(chunk) { fragments.push(new Blob([chunk])); }
    }))
  });
  let conversion;
  const abort = () => { conversion?.cancel().catch(() => {}); };
  try {
    const primaryTracks = (await Promise.all([
      input.getPrimaryVideoTrack(), input.getPrimaryAudioTrack()
    ])).filter(Boolean);
    // HLS can place the first audio packet before the video's time zero.
    const start = primaryTracks.length ? await input.getFirstTimestamp(primaryTracks) : 0;
    conversion = await M.Conversion.init({ input, output, tracks: "primary", trim: { start } });
    signal.throwIfAborted();
    if (!conversion.isValid || !conversion.utilizedTracks.some(t => t.type === "video") ||
        ((audio || await input.getPrimaryAudioTrack()) && !conversion.utilizedTracks.some(t => t.type === "audio"))) {
      throw new Error("No se pueden guardar las pistas seleccionadas en MP4 con los códecs disponibles.");
    }
    signal.addEventListener("abort", abort, { once: true });
    conversion.onProgress = fraction => progress(Math.round(fraction * 100));
    await conversion.execute();
    signal.throwIfAborted();
    return new Blob(fragments, { type: "video/mp4" });
  } finally {
    signal.removeEventListener("abort", abort);
    input.dispose();
  }
}
