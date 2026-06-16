/**
 * SoulWhisper — nlp.js (FIXED)
 *
 * ROOT CAUSE OF ALL NAVIGATION FAILURES:
 * The fillMatch regex:
 *   /^(?:(?:fill|set|type|enter)\s+)?(.+?)\s+(?:as\s+|to\s+)?(.+)$/i
 * matched ANY phrase with 2+ words as form_fill, because:
 * - The fill/set/type/enter prefix is optional (wrapped in (?:...)?).
 * - So "regulations and syllabus" → field="regulations", value="and syllabus"
 * - "model question papers" → field="model", value="question papers"
 * - "examinations portal" → field="examinations", value="portal"
 * This meant soulNavigate was NEVER called for any multi-word query.
 * Only single-word commands like "nirf", "coe", "about" worked.
 *
 * FIX: Navigation intent is checked FIRST. fillMatch only fires when:
 * 1. An explicit fill/set/type/enter keyword is present, OR
 * 2. The first word is a known form field name (name, email, phone...), OR
 * 3. The text contains @ (email address input)
 */

(function () {
  if (!window.soulWhisper) window.soulWhisper = {};

  const fillerWords = ["please", "could you", "can you", "hey", "hi", "hello", "the", "of", "as", "is", "for"];

  const DEFAULTS = {
    wakeWord: "assistant",
    personalityMode: "thalaiva",
    sessionTimeoutMs: 15000,
    deepSearchMaxDepth: 3,
    language: "en",
    visualMode: "none",
    colorBlindMode: false,
    deepNavEnabled: false,
  };

  const CONTROL_PHRASES = {
    help: ["what can i say", "help", "commands", "what are the commands"],
    openWidget: ["open widget", "show tools", "open tools", "show widget"],
    closeWidget: ["close widget", "hide widget", "hide tools", "close tools"],
    stopListening: ["stop listening"],
    sleep: ["sleep", "go to sleep", "deactivate", "turn off"],
    cancel: ["cancel", "never mind", "abort"],
    goBack: ["go back", "back"],
    repeat: ["repeat", "repeat that", "do that again", "again"],
    exit: ["stop", "exit", "quit"],
    submit_login: ["click login", "sign in", "submit login", "log in", "login"],
    screenshot: ["take screenshot", "capture screen", "snapshot", "take a screenshot"],
  };

  const DEEP_SEARCH_TRIGGERS = [
    "deep search", "deep-search", "drill down", "go deeper", "open deep search",
  ];

  const SCROLL_TRIGGERS = [
    { re: /\bscroll\s+(down|up)\b/, type: "direction" },
    { re: /\b(scroll)\s+(a little|a bit|slightly)\b/, type: "small" },
    { re: /\b(scroll)\s+(more|again)\b/, type: "medium" },
    { re: /\b(scroll)\s+(to top)\b/, type: "top" },
    { re: /\b(scroll)\s+(to bottom)\b/, type: "bottom" },
  ];

  // Navigation prefixes — checked BEFORE form fill
  const NAV_PREFIXES = [
    "go to", "navigate to", "navigate", "take me to",
    "open", "show me", "find", "search for", "search",
    "click", "press", "tap",
  ];

  const ACTION_PREFIXES = [
    { keys: ["go to", "navigate to", "navigate", "take me to", "open", "show me", "show", "click", "press", "tap"], intent: "click" },
    { keys: ["focus", "select"], intent: "focus" },
    { keys: ["search for", "search", "find"], intent: "search" },
  ];

  // Form field names — the ONLY words that trigger form_fill without explicit keyword
  const FORM_FIELD_WORDS = new Set([
    'name','email','phone','password','username','address','city','state',
    'zip','pincode','mobile','number','date','message','subject','comments',
    'description','firstname','lastname','surname','age','gender'
  ]);

  const SPEECH_CORRECTIONS = {
    "feel": "fill", "field": "fill", "bill": "fill",
    "seal": "fill", "fell": "fill"
  };

  function normalize(text) {
    if (!text) return "";
    return text.toLowerCase()
      .replace(/[.,\/#!$%\^&\*;:{}=\-_`~()]/g, " ")
      .replace(/\s+/g, " ").trim();
  }

  function removeFillers(text) {
    let t = text;
    fillerWords.forEach(w => { t = t.replace(new RegExp(`\\b${w}\\b`, "g"), ""); });
    return t.replace(/\s+/g, " ").trim();
  }

  function applyCorrections(text) {
    return text.split(" ").map(w => SPEECH_CORRECTIONS[w] || w).join(" ");
  }

  function getLevenshteinDistance(s1, s2) {
    if (s1.length < s2.length) return getLevenshteinDistance(s2, s1);
    if (s2.length === 0) return s1.length;
    let prev = Array.from({ length: s2.length + 1 }, (_, i) => i);
    for (let i = 0; i < s1.length; i++) {
      let curr = [i + 1];
      for (let j = 0; j < s2.length; j++) {
        curr.push(Math.min(prev[j + 1] + 1, curr[j] + 1, prev[j] + (s1[i] === s2[j] ? 0 : 1)));
      }
      prev = curr;
    }
    return prev[s2.length];
  }

  function getWakeWord(settings) {
    return normalize((settings?.wakeWord || DEFAULTS.wakeWord || "").trim());
  }

  function containsWakeWord(text, settings) {
    const ww = getWakeWord(settings);
    if (!ww) return false;
    const normalizedText = normalize(text);
    if (!normalizedText) return false;

    if (new RegExp(`\\b${escapeRegExp(ww)}\\b`, "i").test(normalizedText)) return true;

    const words = normalizedText.split(/\s+/);
    for (const word of words) {
      if (word.length < 3) continue;
      if (getLevenshteinDistance(word, ww) <= (ww.length > 5 ? 2 : 1)) return true;
    }
    for (let i = 0; i < words.length - 1; i++) {
      const paired = words[i] + words[i + 1];
      if (paired.length >= 3 && getLevenshteinDistance(paired, ww) <= (ww.length > 5 ? 2 : 1)) return true;
    }
    return false;
  }

  function stripWakeWord(text, settings) {
    const ww = getWakeWord(settings);
    if (!ww) return text;
    return text.replace(new RegExp(`\\b${escapeRegExp(ww)}\\b`, "ig"), "").replace(/\s+/g, " ").trim();
  }

  function escapeRegExp(s) {
    return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }

  function isAnyPhrase(text, phrases) {
    return phrases.some(p => new RegExp(`\\b${escapeRegExp(p)}\\b`, "i").test(text));
  }

  function extractDeepSearch(text) {
    for (const trigger of DEEP_SEARCH_TRIGGERS) {
      if (text.startsWith(trigger)) {
        return { isDeepSearch: true, target: text.slice(trigger.length).trim() };
      }
    }
    return { isDeepSearch: false, target: text };
  }

  function parseScroll(text) {
    if (!text.includes("scroll")) return null;
    for (const t of SCROLL_TRIGGERS) {
      const m = text.match(t.re);
      if (!m) continue;
      if (t.type === "direction") return { intent: "scroll", direction: m[1], amount: 600 };
      if (t.type === "small")     return { intent: "scroll", direction: "down", amount: 320 };
      if (t.type === "medium")    return { intent: "scroll", direction: "down", amount: 900 };
      if (t.type === "top")       return { intent: "scroll", direction: "top" };
      if (t.type === "bottom")    return { intent: "scroll", direction: "bottom" };
    }
    return { intent: "scroll", direction: "down", amount: 600 };
  }

  // ── FIX: Determine if text is ACTUALLY a form fill command ──────────────────
  function isFormFillCommand(text) {
    // Must have an explicit fill/set/type/enter keyword prefix
    if (/^(fill|set|type|enter)\s+/i.test(text)) return true;

    // OR: first word is a known form field AND exactly 2-3 words total
    const words = text.trim().split(/\s+/);
    if (words.length >= 2 && words.length <= 3 && FORM_FIELD_WORDS.has(words[0].toLowerCase())) return true;

    // OR: contains @ sign (typing an email address)
    if (text.includes('@')) return true;

    return false;
  }

  function parseCommand(text) {
    const normalized  = normalize(text);
    const corrected   = applyCorrections(normalized);
    const cleanText   = removeFillers(corrected);

    // ── Control commands ────────────────────────────────────────────────────
    if (isAnyPhrase(cleanText, CONTROL_PHRASES.help))          return { intent: "help" };
    if (isAnyPhrase(cleanText, CONTROL_PHRASES.openWidget))    return { intent: "open_widget" };
    if (isAnyPhrase(cleanText, CONTROL_PHRASES.closeWidget))   return { intent: "close_widget" };
    if (isAnyPhrase(cleanText, CONTROL_PHRASES.stopListening)) return { intent: "stop_listening" };
    if (isAnyPhrase(cleanText, CONTROL_PHRASES.sleep))         return { intent: "sleep" };
    if (isAnyPhrase(cleanText, CONTROL_PHRASES.cancel))        return { intent: "cancel" };
    if (isAnyPhrase(cleanText, CONTROL_PHRASES.goBack))        return { intent: "back" };
    if (isAnyPhrase(cleanText, CONTROL_PHRASES.repeat))        return { intent: "repeat" };
    if (isAnyPhrase(cleanText, CONTROL_PHRASES.exit))          return { intent: "exit" };
    if (isAnyPhrase(cleanText, CONTROL_PHRASES.submit_login))  return { intent: "submit_login" };
    if (isAnyPhrase(cleanText, CONTROL_PHRASES.screenshot))    return { intent: "screenshot" };

    const shareMatch = text.match(/^(?:take|capture|share|send)\s+screenshot(?:.*?)(?:to|for)\s+(.+)$/i);
    if (shareMatch) return { intent: "screenshot_share", target: shareMatch[1].trim() };

    const simpleShare = text.match(/^(?:share|send)\s+screenshot(?:.*?)(?:whatsapp)?$/i);
    if (simpleShare && !shareMatch) return { intent: "screenshot_share", target: "" };

    // ── Scroll ───────────────────────────────────────────────────────────────
    const scroll = parseScroll(cleanText);
    if (scroll) return scroll;

    // ── Deep search ──────────────────────────────────────────────────────────
    const deep = extractDeepSearch(cleanText);
    if (deep.isDeepSearch) return { intent: "deep_search", target: deep.target || "" };

    // ── Navigation prefixes — checked BEFORE form fill ────────────────────
    // THIS IS THE KEY FIX: nav commands must be identified before fillMatch runs
    for (const group of ACTION_PREFIXES) {
      for (const k of group.keys) {
        if (cleanText.startsWith(k + " ") || cleanText === k) {
          const target = cleanText.slice(k.length).trim();
          return { intent: group.intent, target };
        }
      }
    }

    // ── Form fill — ONLY when explicitly a form fill command ─────────────────
    // FIXED: was previously matching ANY 2-word phrase as form_fill
    if (isFormFillCommand(cleanText)) {
      const fillMatch = cleanText.match(/^(?:(?:fill|set|type|enter)\s+)?(.+?)\s+(?:as\s+|to\s+)?(.+)$/i);
      if (fillMatch) {
        const field = fillMatch[1].trim();
        const value = fillMatch[2].trim();
        if (field && value) return { intent: "form_fill", field, value };
      }
    }

    // ── Default: treat as navigation/click target ─────────────────────────
    return { intent: "click", target: cleanText || "" };
  }

  window.soulWhisper.nlp = {
    DEFAULTS,
    normalize,
    parseCommand,
    containsWakeWord,
    stripWakeWord,
    getWakeWord,
  };
})();
