(() => {
  const media = globalThis.videoDetectObserved ||= new Map();
  new PerformanceObserver(list => {
    for (const entry of list.getEntries()) {
      if (!detectedSourceType(entry.name, entry.contentType)) continue;
      media.set(entry.name, entry.contentType || "");
      if (media.size > 150) media.delete(media.keys().next().value);
    }
  }).observe({ type: "resource", buffered: true });
})();
