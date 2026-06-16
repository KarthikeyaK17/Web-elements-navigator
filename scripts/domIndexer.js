// DOM indexer
(function () {
  if (!window.soulWhisper) window.soulWhisper = {};

  function textOf(el) {
    const aria = el.getAttribute?.("aria-label") || "";
    const title = el.getAttribute?.("title") || "";
    const placeholder = el.getAttribute?.("placeholder") || "";
    const alt = el.getAttribute?.("alt") || "";
    const txt = (el.innerText || el.textContent || "").trim();
    return [aria, title, placeholder, alt, txt]
      .filter(Boolean)
      .join(" ")
      .replace(/\s+/g, " ")
      .trim();
  }

  function isVisible(el) {
    try {
      const rect = el.getBoundingClientRect?.();
      if (!rect) return true;
      if (rect.width === 0 || rect.height === 0) return false;
      const style = window.getComputedStyle?.(el);
      if (!style) return true;
      if (style.visibility === "hidden" || style.display === "none") return false;
      return true;
    } catch {
      return true;
    }
  }

  function collect(selector, roleHint, isNav = false) {
    return Array.from(document.querySelectorAll(selector)).map((el) => {
      // Check if inside a navigation container if not explicitly set
      const navParent = el.closest("nav, header, aside, .menu, .nav, .sidebar, [role='navigation']");
      const priority = isNav || !!navParent;

      return {
        el,
        label: textOf(el) || roleHint,
        role: roleHint,
        href: el.getAttribute?.("href"),
        isNav: priority, // Flag for heuristics
        navScore: priority ? 2 : 1, // Simple score booster
      };
    }).filter(item => item.label && item.el && isVisible(item.el));
  }

  function indexDom() {
    const anchors = collect("a[href]", "link");
    const buttons = collect("button", "button");
    const clickable = collect('[role="button"]', "button");
    // Inputs usually aren't for navigation, but keep them
    const inputs = collect("input, select, textarea", "input");

    // We can also explicitly look for nav items to ensure they aren't missed
    // but the 'collect' function above now checks parents dynamically for everything.

    return [...anchors, ...buttons, ...clickable, ...inputs];
  }

  window.soulWhisper.domIndexer = { indexDom };
})(); 
