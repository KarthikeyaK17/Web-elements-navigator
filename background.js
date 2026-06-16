/**
 * SoulWhisper — background.js (FIXED)
 *
 * ROOT CAUSE: The link text extraction regex was:
 *   /<a\s[^>]*href=["']...["'][^>]*>([^<]{1,100})/gi
 *
 * [^<]{1,100} matches only characters that are NOT '<'.
 * So for span-wrapped links: <a href="..."><span>Regulations & Syllabus</span></a>
 * The [^<] matches NOTHING because '<' immediately follows '>'.
 * Result: empty text → link filtered out → page never added to graph.
 *
 * MGIT (and most modern sites) wrap ALL nav link text in <span> tags.
 * This is why the graph had correct page titles but wrong/empty labels.
 *
 * FIX: Capture the full innerHTML of the anchor, then strip all tags.
 * Use [\s\S]*? (any character including newlines) and strip tags afterward.
 */

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg.type === 'SW_FETCH_PAGE') {
    fetchAndParse(msg.url).then(data => {
      chrome.tabs.sendMessage(sender.tab.id, {
        type: 'SW_FETCH_RESULT',
        url: msg.url,
        data
      }).catch(() => {});
    }).catch(() => {
      chrome.tabs.sendMessage(sender.tab.id, {
        type: 'SW_FETCH_RESULT',
        url: msg.url,
        data: null
      }).catch(() => {});
    });
    return true;
  }
});

async function fetchAndParse(url) {
  try {
    const res = await fetch(url, {
      headers: { 'Accept': 'text/html', 'Cache-Control': 'no-cache' },
      signal: AbortSignal.timeout(8000)
    });
    if (!res.ok) return null;
    const ct = res.headers.get('content-type') || '';
    if (!ct.includes('text/html')) return null;
    return parseHTML(await res.text(), url);
  } catch (e) {
    return null;
  }
}

function parseHTML(html, baseUrl) {
  const origin = new URL(baseUrl).origin;

  // Title
  const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const title = titleMatch ? decodeEntities(stripTags(titleMatch[1])).slice(0, 120).trim() : '';

  // Headings
  const headings = [];
  for (const m of html.matchAll(/<h[1-3][^>]*>([\s\S]*?)<\/h[1-3]>/gi)) {
    const text = decodeEntities(stripTags(m[1])).trim();
    if (text && text.length < 100) headings.push(text);
    if (headings.length >= 6) break;
  }

  // Links — FIX: capture full innerHTML then strip tags
  // This correctly handles:
  //   <a href="..."><span>Text</span></a>          → "Text"
  //   <a href="..."><i class="icon"></i> Text</a>  → "Text"
  //   <a href="...">Direct Text</a>                → "Direct Text"
  //   <a href="..." aria-label="Text"><span></span></a> → "Text" (via aria-label)
  const links = [];
  const seen = new Set();

  // Primary: full innerHTML extraction (catches all nested text)
  for (const m of html.matchAll(/<a\s([^>]*?)>([\s\S]*?)<\/a>/gi)) {
    const attrs = m[1];
    const inner = m[2];

    // Extract href from attributes
    const hrefMatch = attrs.match(/href=["']([^"'#][^"']*?)["']/i);
    if (!hrefMatch) continue;
    const rawHref = hrefMatch[1].trim();

    // Get text: strip tags from inner HTML, decode entities
    let text = decodeEntities(stripTags(inner)).replace(/\s+/g, ' ').trim();

    // Fallback: try aria-label or title attribute if inner text is empty
    if (!text || text.length < 1) {
      const ariaMatch = attrs.match(/(?:aria-label|title)=["']([^"']{1,80})["']/i);
      if (ariaMatch) text = decodeEntities(ariaMatch[1]).trim();
    }

    if (!text || text.length < 1 || text.length > 80) continue;
    if (/^(mailto|tel|javascript)/i.test(rawHref)) continue;

    let href;
    try {
      href = new URL(rawHref, baseUrl).href.split('#')[0].replace(/\/$/, '');
    } catch { continue; }

    if (!href.startsWith(origin)) continue;
    if (/\.(pdf|jpg|png|gif|zip|css|js|ico|svg|mp4|mp3|woff|xlsx|docx|ppt)(\?|$)/i.test(href)) continue;
    if (seen.has(href)) continue;
    seen.add(href);

    links.push({ text, href });
  }

  return { title, headings, links };
}

function stripTags(html) {
  return (html || '')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<[^>]*>/g, ' ')
    .replace(/\s+/g, ' ').trim();
}

function decodeEntities(text) {
  return (text || '')
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(parseInt(n)));
}
