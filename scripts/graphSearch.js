/**
 * SoulWhisper — graphSearch.js (FIXED)
 *
 * ROOT CAUSE OF "no match (undefined)" WITH 110 PAGES:
 *
 * background.js couldn't extract link text from span-wrapped anchors.
 * So deep pages (like "Regulations & Syllabus") ended up in the graph with:
 *   label: "COE"         ← inherited from parent link text (wrong)
 *   title: "Regulations and Syllabus - MGIT"  ← from <title> tag (correct!)
 *   breadcrumb: ["Home", "COE"]
 *
 * The nav gate check was:
 *   navT = [...labelTokens, ...crumbTokens]  ← did NOT include title
 *   tokenCoverage(["regulations","syllabus"], ["coe","home"]) = 0 → GATED OUT
 *
 * The page was in the graph with the right title but invisible to the scorer
 * because the gate only looked at label+breadcrumb.
 *
 * FIX: Include title tokens in the nav gate check.
 * Also: give title the same scoring weight as label (title is often MORE reliable).
 */

(function() {
  if (!window.soulWhisper) window.soulWhisper = {};

  const INTENT_TOKENS = new Set([
    'regulation','regulations','syllabus',
    'examination','examinations','exam','result','results',
    'admission','placement','faculty','contact','portal',
    'timetable','schedule','attendance','fee','payment',
    'hostel','library','research','about','alumni',
    'nirf','naac','nba','iqac','aes','coe','transport',
    'model','question','papers','paper'
  ]);

  function fuzzyThreshold(word) {
    return (word || '').length > 8 ? 2 : 1;
  }

  function normalize(text) {
    if (!text) return '';
    return text.toLowerCase()
      .replace(/\bviii\b/gi, '8').replace(/\bvii\b/gi, '7')
      .replace(/\bvi\b/gi, '6').replace(/\biv\b/gi, '4')
      .replace(/\biii\b/gi, '3').replace(/\bii\b/gi, '2')
      .replace(/\b(\d+)(st|nd|rd|th)\b/gi, '$1')
      // Strip site name suffixes like " - MGIT", " | College Name"
      .replace(/\s*[-|]\s*[a-z\s]{3,30}$/, '')
      .replace(/[^a-z0-9\s]/g, ' ')
      .replace(/\s+/g, ' ').trim();
  }

  function tokenize(text) {
    const stop = new Set([
      'the','a','an','and','or','for','of','in','on','to','is','are','was',
      'by','with','from','this','that','these','those','at','be','been',
      'go','find','open','show','navigate','take','me','please','i','want',
      'need','get','page','website','site','click','link','section',
      'my','our','their','its','we','you','he','she','they','it','us',
      'mgit','mahatma','gandhi','institute','technology','jntuh'
    ]);
    return normalize(text).split(/\s+/).filter(w => w.length > 1 && !stop.has(w));
  }

  function editDist(a, b) {
    if (!a || !b) return Math.max((a||'').length, (b||'').length);
    if (Math.abs(a.length - b.length) > 3) return 99;
    const dp = Array.from({length: a.length+1}, (_, i) =>
      Array.from({length: b.length+1}, (_, j) => i===0 ? j : j===0 ? i : 0)
    );
    for (let i = 1; i <= a.length; i++)
      for (let j = 1; j <= b.length; j++) {
        const cost = a[i-1] === b[j-1] ? 0 : 1;
        dp[i][j] = Math.min(dp[i-1][j]+1, dp[i][j-1]+1, dp[i-1][j-1]+cost);
      }
    return dp[a.length][b.length];
  }

  function tokensMatch(a, b) {
    if (a === b) return true;
    if (editDist(a, b) <= fuzzyThreshold(a)) return true;
    if (a.length > 2 && b.length > 2 && (b.startsWith(a) || a.startsWith(b))) return true;
    return false;
  }

  function tokenCoverage(goalTokens, candidateTokens) {
    if (!goalTokens.length) return 0;
    return goalTokens.filter(g => candidateTokens.some(c => tokensMatch(g, c))).length
      / goalTokens.length;
  }

  function overlap(aTokens, bTokens) {
    if (!aTokens.length || !bTokens.length) return 0;
    let hits = 0;
    for (const a of aTokens) {
      for (const b of bTokens) {
        if (!tokensMatch(a, b)) continue;
        if (a === b)                { hits += 1.00; break; }
        if (editDist(a,b) <= 1)    { hits += 0.90; break; }
        if (editDist(a,b) === 2)   { hits += 0.75; break; }
        hits += 0.65; break;
      }
    }
    return hits / Math.max(aTokens.length, bTokens.length);
  }

  function scorePage(goalPhrase, goalTokens, semNum, page) {
    const label     = normalize(page.label  || '');
    const title     = normalize(page.title  || '');
    const crumbText = normalize((page.breadcrumb || []).join(' '));

    const labelT = tokenize(page.label || '');
    const titleT = tokenize(page.title || '');
    const crumbT = tokenize(crumbText);

    // ── KEY FIX: Include title tokens in the nav gate ──────────────────────
    // Without this, pages with correct title but wrong label are invisible.
    // e.g. label="COE", title="Regulations and Syllabus - MGIT"
    // Old: navT = ["coe","home"] → navCov for "regulations syllabus" = 0 → GATED
    // New: navT = ["coe","home","regulations","syllabus"] → navCov = 1.0 → PASSES
    const navT = [...new Set([...labelT, ...titleT, ...crumbT])];

    // Gate: at least 50% of goal tokens must appear in label+title+breadcrumb
    const navCov = tokenCoverage(goalTokens, navT);
    if (navCov < 0.5) return 0;

    // Intent gate: if goal has an intent token, it must be found somewhere in the page
    const goalIntents = goalTokens.filter(t =>
      INTENT_TOKENS.has(t) || [...INTENT_TOKENS].some(i => editDist(t, i) <= fuzzyThreshold(t))
    );
    if (goalIntents.length > 0) {
      const allPageT = [...new Set([...labelT, ...titleT, ...crumbT])];
      const found = goalIntents.some(gi =>
        allPageT.some(pi => pi === gi || editDist(pi, gi) <= fuzzyThreshold(gi))
      );
      if (!found) return 0;
    }

    let score = 0;

    // Exact phrase match
    if (label === goalPhrase)            score += 10.0;
    else if (label.includes(goalPhrase)) score += 7.0;
    else if (title.includes(goalPhrase)) score += 6.0; // title now gets strong exact bonus
    else if (crumbText.includes(goalPhrase)) score += 3.0;

    // Token overlap — title gets nearly same weight as label
    // because when span-wrapping corrupts labels, title is the reliable signal
    score += overlap(goalTokens, labelT) * 5.0;
    score += overlap(goalTokens, titleT) * 4.5; // bumped from 2.5
    score += overlap(goalTokens, crumbT) * 1.5;

    // Penalty for unmatched extra tokens in label
    const extraT = labelT.filter(t => !goalTokens.some(g => tokensMatch(g, t))).length;
    score -= extraT * 0.4;

    // Semester number
    if (semNum !== null) {
      const allText = label + ' ' + title + ' ' + crumbText;
      const semWords = {first:1,second:2,third:3,fourth:4,fifth:5,sixth:6,seventh:7,eighth:8};
      let pageSem = null;
      for (const [w, n] of Object.entries(semWords)) if (allText.includes(w)) { pageSem = n; break; }
      const sm = allText.match(/\b([1-8])\s*(?:st|nd|rd|th)?\s*sem/);
      if (sm) pageSem = parseInt(sm[1]);
      if (pageSem === semNum)    score += 6.0;
      else if (pageSem !== null) score -= 4.0;
    }

    // Acronym match
    if (goalTokens.length === 1 && goalTokens[0].length <= 5) {
      const g = goalTokens[0];
      if (labelT.map(t => t[0]).join('') === g) score += 2.0;
      else if (titleT.map(t => t[0]).join('') === g) score += 1.5;
    }

    score -= (page.depth || 0) * 0.04;

    return Math.max(0, +score.toFixed(3));
  }

  function searchGraph(goal, graph) {
    if (!graph?.searchIndex?.length) return [];
    const goalTokens = tokenize(goal);
    const goalPhrase = normalize(goal);
    const semNum     = extractSemNumber(goal);
    if (!goalTokens.length) return [];

    const results = [];
    for (const page of graph.searchIndex) {
      const score = scorePage(goalPhrase, goalTokens, semNum, page);
      if (score > 0.5) results.push({ ...page, score });
    }
    return results
      .sort((a, b) => b.score - a.score || (a.depth||0) - (b.depth||0))
      .slice(0, 8);
  }

  function findBest(goal, graph) {
    const results = searchGraph(goal, graph);
    if (!results.length) return null;
    const best = results[0];
    console.log(`[SoulWhisper] "${goal}" → "${best.label || best.title}" (score:${best.score})`);
    if (results[1]) console.log(`[SoulWhisper] runner-up: "${results[1].label || results[1].title}" (${results[1].score})`);
    return { ...best, clickPath: getClickPath(best.url, graph), alternatives: results.slice(1) };
  }

  function getClickPath(targetUrl, graph) {
    if (!graph?.edges) return null;
    const start   = graph.origin + '/';
    const normT   = norm(targetUrl);
    const queue   = [[start]];
    const visited = new Set([norm(start)]);
    while (queue.length) {
      const path = queue.shift();
      const cur  = path[path.length - 1];
      if (norm(cur) === normT) return path;
      for (const { url } of (graph.edges[cur] || [])) {
        const n = norm(url);
        if (n && !visited.has(n)) { visited.add(n); queue.push([...path, url]); }
      }
    }
    return null;
  }

  function norm(href) {
    try { const u = new URL(href); return u.origin + u.pathname.replace(/\/$/, ''); }
    catch { return href; }
  }

  function extractSemNumber(text) {
    const t = normalize(text);
    const words = {first:1,second:2,third:3,fourth:4,fifth:5,sixth:6,seventh:7,eighth:8};
    for (const [w, n] of Object.entries(words)) if (t.includes(w)) return n;
    const m = t.match(/\b([1-8])\s*(?:st|nd|rd|th)?\s*sem/);
    return m ? parseInt(m[1]) : null;
  }

  window.soulWhisper.graphSearch = { searchGraph, findBest, getClickPath };
})();
