/**
 * SoulWhisper — storage.js
 * VERSION BUMPED TO v5 to force re-crawl with fixed background.js
 * The old v4 graph has wrong link labels (span-wrapping bug).
 * Bumping version clears it and triggers a fresh crawl.
 */

(function() {
  if (!window.soulWhisper) window.soulWhisper = {};

  const VERSION = 'v5'; // bumped from v4 — clears bad cached graphs

  function storageKey(origin) {
    const clean = origin.replace(/https?:\/\//, '').replace(/[^a-z0-9.]/gi, '_');
    return `sw_${VERSION}_${clean}`;
  }

  async function saveGraph(origin, graph) {
    const key = storageKey(origin);
    const payload = {
      ...graph,
      _key: key,
      _origin: origin,
      _savedAt: Date.now(),
      _version: VERSION
    };
    try {
      await chrome.storage.local.set({ [key]: payload });
      const verify = await chrome.storage.local.get(key);
      if (!verify[key]) throw new Error('Verification failed');
      console.log(`[SoulWhisper] Saved graph: ${graph.searchIndex?.length} pages (key="${key}")`);
      return true;
    } catch (e) {
      console.error('[SoulWhisper] Save failed:', e);
      return false;
    }
  }

  async function loadGraph(origin) {
    const key = storageKey(origin);
    try {
      const data = await chrome.storage.local.get(key);
      const graph = data[key];
      if (!graph) { console.log(`[SoulWhisper] No cached graph (key="${key}")`); return null; }
      if (graph._version !== VERSION) { console.log(`[SoulWhisper] Stale version, re-crawling`); return null; }
      const ageHours = (Date.now() - graph._savedAt) / 3600000;
      console.log(`[SoulWhisper] Loaded graph: ${graph.searchIndex?.length} pages, age ${ageHours.toFixed(1)}h`);
      return graph;
    } catch (e) {
      console.error('[SoulWhisper] Load failed:', e);
      return null;
    }
  }

  function isFresh(graph) {
    if (!graph?._savedAt) return false;
    return Date.now() - graph._savedAt < 1000 * 60 * 60 * 6;
  }

  async function listStoredGraphs() {
    const all = await chrome.storage.local.get(null);
    return Object.entries(all)
      .filter(([k]) => k.startsWith('sw_'))
      .map(([k, v]) => ({ key: k, origin: v._origin, pages: v.searchIndex?.length, age: v._savedAt ? `${((Date.now()-v._savedAt)/60000).toFixed(0)}min ago` : 'unknown' }));
  }

  async function clearGraph(origin) {
    const key = storageKey(origin);
    await chrome.storage.local.remove(key);
    console.log(`[SoulWhisper] Cleared cache for ${origin}`);
  }

  window.soulWhisper.storage = { saveGraph, loadGraph, isFresh, listStoredGraphs, clearGraph };
})();
