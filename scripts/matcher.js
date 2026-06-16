// Fuzzy matcher
(function () {
  if (!window.soulWhisper) window.soulWhisper = {};

  const SYNONYMS = {
    ok: ["okay", "ok", "done", "fine"],
    login: ["log in", "sign in", "signin", "logon", "log on"],
    signup: ["sign up", "register", "create account", "sign-up", "signup"],
    home: ["homepage", "main", "whom", "hone"],
    settings: ["preferences", "options", "config", "gear"],
    search: ["find", "lookup", "look up", "search for"],
    next: ["continue", "forward", "next page"],
    previous: ["prev", "back", "prev page"],
    submit: ["send", "go", "submit form", "jama karo"],
    click: ["tap", "press", "open", "lik", "clicc"],
  };

  function levenshtein(a, b) {
    if (a === b) return 0;
    if (!a) return b.length;
    if (!b) return a.length;
    const dp = Array.from({ length: a.length + 1 }, () => []);
    for (let i = 0; i <= a.length; i++) dp[i][0] = i;
    for (let j = 0; j <= b.length; j++) dp[0][j] = j;
    for (let i = 1; i <= a.length; i++) {
      for (let j = 1; j <= b.length; j++) {
        const cost = a[i - 1] === b[j - 1] ? 0 : 1;
        dp[i][j] = Math.min(
          dp[i - 1][j] + 1,
          dp[i][j - 1] + 1,
          dp[i - 1][j - 1] + cost
        );
      }
    }
    return dp[a.length][b.length];
  }

  function normalizeText(s) {
    return (s || "")
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s]/gu, " ")
      .replace(/\s+/g, " ")
      .trim();
  }

  function expandSynonyms(query) {
    const q = normalizeText(query);
    if (!q) return [""];
    const expanded = new Set([q]);
    for (const [k, vals] of Object.entries(SYNONYMS)) {
      const all = [k, ...vals];
      for (const v of all) {
        if (q === v) all.forEach((x) => expanded.add(x));
        if (q.includes(v)) {
          all.forEach((x) => expanded.add(q.replace(v, x)));
        }
      }
    }
    return Array.from(expanded).filter(Boolean);
  }

  function score(query, text) {
    const q = normalizeText(query);
    const t = normalizeText(text);
    if (!q || !t) return 0;
    if (t === q) return 1.15; // exact match wins
    if (t.includes(q)) return 1; // strong contains
    const dist = levenshtein(q, t);
    const maxLen = Math.max(q.length, t.length);
    return 1 - dist / maxLen;
  }

  function bestMatch(query, items, opts = {}) {
    const {
      minScore = 0.35,
      maxResults = 6,
      exactFirst = true,
      fuzzyFallbackOnly = true,
    } = opts;

    const qs = expandSynonyms(query);
    const normalizedQuery = normalizeText(query);
    const scored = [];

    for (const item of items) {
      const label = item.label || "";
      const normalizedLabel = normalizeText(label);

      // Exact/contains checks (priority)
      let bestS = 0;
      let exactOrContains = false;
      for (const q of qs) {
        if (!q) continue;
        if (normalizedLabel === normalizeText(q)) {
          exactOrContains = true;
          bestS = Math.max(bestS, 1.15);
          continue;
        }
        if (normalizedLabel.includes(normalizeText(q))) {
          exactOrContains = true;
          bestS = Math.max(bestS, 1);
        }
      }

      // Fuzzy scoring as fallback (optional)
      if (!exactOrContains || !fuzzyFallbackOnly) {
        for (const q of qs) bestS = Math.max(bestS, score(q, label));
      }

      if (bestS >= minScore) scored.push({ ...item, score: bestS, _nl: normalizedLabel });
    }

    // Exact-first ordering if requested
    scored.sort((a, b) => {
      if (exactFirst) {
        const aExact = a._nl === normalizedQuery ? 1 : 0;
        const bExact = b._nl === normalizedQuery ? 1 : 0;
        if (aExact !== bExact) return bExact - aExact;
      }
      return b.score - a.score;
    });

    const best = scored[0] || null;
    const top = scored.slice(0, maxResults);
    return { best, top };
  }

  window.soulWhisper.matcher = { bestMatch };
})(); 
