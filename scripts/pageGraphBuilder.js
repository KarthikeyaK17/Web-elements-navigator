/**
 * SoulWhisper — Fixed Page Graph Builder
 * Replaces iframes with background fetches to bypass X-Frame-Options.
 */

(function() {
  if (!window.soulWhisper) window.soulWhisper = {};

  const MAX_PAGES = 120;
  const MAX_DEPTH = 4;
  const CRAWL_DELAY = 100;

  async function buildSiteGraph(onProgress) {
    const revealer = window.soulWhisper.menuRevealer;
    const graph = {
      origin: location.origin,
      timestamp: Date.now(),
      nodes: {},
      edges: {},
      searchIndex: []
    };

    // ── Phase 1: Live DOM scan ──────
    onProgress?.({ phase: 'reveal', message: 'Scanning live page menus...' });

    const homeLinks = await revealer.revealAllHiddenMenus();
    revealer.cleanupRevealCSS();
    const homeParsed = homeLinks.map(s => JSON.parse(s));

    const navGraph = window.soulWhisper.navGraphBuilder?.graph || [];
    const mergedHomeLinks = mergeHomeSources(homeParsed, navGraph);

    graph.nodes[location.href] = makeNode(
      location.href, document.title, 'Home', ['Home'],
      getHeadings(document), mergedHomeLinks.map(l => l.text), 0, null
    );
    graph.edges[location.href] = mergedHomeLinks.map(l => ({ url: l.href, label: l.text }));

    onProgress?.({ phase: 'home', found: mergedHomeLinks.length, message: `Found ${mergedHomeLinks.length} links` });

    // ── Phase 2: Background fetch scan ──────
    const queue = mergedHomeLinks.map(l => ({
      url: l.href, depth: 1, parentUrl: location.href, label: l.text
    }));

    const visited = new Set([normalizeUrl(location.href)]);
    let processed = 0;

    while (queue.length > 0 && processed < MAX_PAGES) {
      const job = queue.shift();
      const cleanUrl = normalizeUrl(job.url);
      if (!cleanUrl || visited.has(cleanUrl)) continue;
      visited.add(cleanUrl);
      processed++;

      onProgress?.({
        phase: 'crawling', processed,
        total: Math.min(queue.length + processed, MAX_PAGES),
        message: `Scanning: ${job.label}`
      });

      const result = await fetchViaBackground(cleanUrl);

      if (result) {
        const parentNode = graph.nodes[job.parentUrl];
        const breadcrumb = [...(parentNode?.breadcrumb || ['Home']), job.label];

        graph.nodes[cleanUrl] = makeNode(
          cleanUrl, result.title, job.label, breadcrumb,
          result.headings, result.links.map(l => l.text), job.depth, job.parentUrl
        );
        graph.edges[cleanUrl] = result.links.map(l => ({ url: l.href, label: l.text }));

        if (job.depth < MAX_DEPTH) {
          for (const link of result.links) {
            const childUrl = normalizeUrl(link.href);
            if (childUrl && !visited.has(childUrl)) {
              queue.push({ url: childUrl, depth: job.depth + 1, parentUrl: cleanUrl, label: link.text });
            }
          }
        }
      }
      await wait(CRAWL_DELAY);
    }

    graph.searchIndex = Object.values(graph.nodes).map(node => ({
      url: node.url, title: node.title, label: node.label,
      breadcrumb: node.breadcrumb, keywords: node.keywords, depth: node.depth
    }));

    return graph;
  }

  function fetchViaBackground(url) {
    return new Promise((resolve) => {
      const timeout = setTimeout(() => resolve(null), 10000);
      const handler = (msg) => {
        if (msg.type === 'SW_FETCH_RESULT' && msg.url === url) {
          chrome.runtime.onMessage.removeListener(handler);
          clearTimeout(timeout);
          resolve(msg.data);
        }
      };
      chrome.runtime.onMessage.addListener(handler);
      chrome.runtime.sendMessage({ type: 'SW_FETCH_PAGE', url }).catch(() => {
        clearTimeout(timeout);
        resolve(null);
      });
    });
  }

  function mergeHomeSources(rawLinks, navNodes) {
    const merged = new Map();
    rawLinks.forEach(l => {
      const u = normalizeUrl(l.href);
      if (u) merged.set(u, { text: l.text, href: u });
    });
    navNodes.forEach(node => {
      const u = normalizeUrl(node.url);
      if (!u) return;
      const existing = merged.get(u);
      if (existing) {
        existing.text = node.label || existing.text;
        existing.path = node.path;
      } else {
        merged.set(u, { text: node.label, href: u, path: node.path });
      }
    });
    return [...merged.values()];
  }

  function makeNode(url, title, label, breadcrumb, headings, linkTexts, depth, parentUrl) {
    const STOP = new Set(['the','a','an','and','or','for','of','in','on','to','is','are','was','by','with','from']);
    const allText = [title, label, ...breadcrumb, ...headings].join(' ');
    const keywords = [...new Set(
      allText.toLowerCase().replace(/[^a-z0-9\s]/g, ' ').split(/\s+/)
        .filter(w => w.length > 2 && !STOP.has(w))
    )].slice(0, 50);
    return { url, title, label, breadcrumb, headings, depth, parentUrl, keywords };
  }

  function getHeadings(doc) {
    return [...doc.querySelectorAll('h1,h2,h3')].map(h => h.textContent.trim()).filter(Boolean).slice(0, 6);
  }

  function normalizeUrl(href) {
    try {
      const u = new URL(href, location.href);
      if (u.origin !== location.origin) return null;
      if (/\.(pdf|jpg|png|gif|zip|css|js|ico|svg|mp4|mp3|woff)(\?|$)/i.test(u.pathname)) return null;
      return u.origin + u.pathname.replace(/\/$/, '');
    } catch { return null; }
  }

  const wait = ms => new Promise(r => setTimeout(r, ms));

  window.soulWhisper.pageGraphBuilder = { buildSiteGraph };
})();
