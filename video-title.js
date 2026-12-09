function formatVideoTitle(raw, series, season, episode) {
  const text = String(raw || "").replace(/\s+/g, " ").trim();
  const marker = /\b(?:[st](\d{1,3})\s*[-.]?\s*e(\d{1,4})|(\d{1,2})x(\d{1,3})|(?:temporada|season)\s*(\d{1,3})\s*[-:·,]?\s*(?:cap[ií]tulo|episodio|episode|ep\.?)\s*(\d{1,4})|(?:cap[ií]tulo|episodio|episode|ep\.?)\s*(\d{1,4}))\b/i.exec(text);
  const number = value => /^\d{1,4}$/.test(String(value)) ? String(Number(value)).padStart(2, "0") : "";
  const anime = /\s+(\d{1,3})\s+(?:sub(?:titulado)?\s+español|español\s+latino)\b/i.exec(text);
  const ep = number(episode) || number(marker?.[2] || marker?.[4] || marker?.[6] || marker?.[7] || anime?.[1]);
  if (!ep) return text;
  const name = (series || text.slice(0, marker?.index ?? anime?.index ?? text.length)).replace(/^ver\s+/i, "").replace(/[\s:|·–—-]+$/, "").trim();
  if (!name) return text;
  const s = number(season) || number(marker?.[1] || marker?.[3] || marker?.[5]) || "01";
  return name + " S" + s + "E" + ep;
}

function detectPageTitle() {
  if (/(^|\.)youtube\.com$/.test(location.hostname) && location.pathname === "/watch") {
    const title = document.querySelector("ytd-watch-metadata h1")?.textContent?.trim()
      || document.title.replace(/\s*[-–—]\s*YouTube$/i, "").trim();
    if (title) return title;
  }
  const meta = selector => document.querySelector(selector)?.content || "";
  const fallback = meta('meta[property="og:title"]') || document.querySelector("h1")?.textContent || document.title;
  const nodes = [];
  function collect(node) {
    if (Array.isArray(node)) node.forEach(collect);
    else if (node && typeof node === "object") {
      nodes.push(node);
      if (node["@graph"]) collect(node["@graph"]);
    }
  }
  for (const script of document.querySelectorAll('script[type="application/ld+json"]')) {
    try { collect(JSON.parse(script.textContent)); } catch {}
  }
  const ofType = type => nodes.find(node => [node["@type"]].flat().includes(type));
  const resolve = ref => ref?.["@id"] ? nodes.find(n => n["@id"] === ref["@id"] && n["@type"]) || ref : ref;
  const ep = ofType("TVEpisode");
  if (ep) {
    const season = resolve(ep.partOfSeason);
    const series = resolve(ep.partOfSeries || season?.partOfSeries);
    if (typeof series?.name === "string") return formatVideoTitle(fallback, series.name, season?.seasonNumber, ep.episodeNumber);
  }
  const name = ofType("VideoObject")?.name || ofType("Movie")?.name;
  const fromPage = [fallback, document.title].map(t => formatVideoTitle(t)).find(t => /S\d+E\d+$/i.test(t)) || formatVideoTitle(fallback);
  return /S\d+E\d+$/i.test(fromPage) ? fromPage : formatVideoTitle(typeof name === "string" ? name : fallback);
}
