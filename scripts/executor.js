// Action executor
(function () {
  if (!window.soulWhisper) window.soulWhisper = {};

  function isClickable(el) {
    const tag = el.tagName?.toLowerCase();
    const role = el.getAttribute?.("role");
    return ["a", "button"].includes(tag) || role === "button" || typeof el.click === "function";
  }

  function isNavCandidate(el) {
    if (!el) return false;
    const tag = el.tagName?.toLowerCase();
    const href = el.getAttribute?.("href");
    const role = el.getAttribute?.("role");
    if (tag === "a" && href && !href.toLowerCase().startsWith("javascript:")) return true;
    if (["button"].includes(tag)) return true;
    if (role === "button" || role === "menuitem" || role === "link") return true;
    // elements that toggle menus/sections – allow as fallback
    if (typeof el.onclick === "function") return true;
    return false;
  }

  function highlight(el, ms = 900) {
    if (!el) return;
    try {
      if (el.classList) el.classList.add("sw-highlight");
      setTimeout(() => {
        try {
          if (el && el.isConnected && el.classList) el.classList.remove("sw-highlight");
        } catch (e) {}
      }, ms);
    } catch {
      // ignore
    }
  }

  function scroll(direction, amount = 600) {
    try {
      if (direction === "top") return window.scrollTo({ top: 0, behavior: "smooth" });
      if (direction === "bottom") return window.scrollTo({ top: document.body.scrollHeight, behavior: "smooth" });
      const dy = direction === "up" ? -Math.abs(amount) : Math.abs(amount);
      return window.scrollBy({ top: dy, behavior: "smooth" });
    } catch {
      // ignore
    }
  }

  function goBack() {
    try {
      history.back();
      return true;
    } catch {
      return false;
    }
  }

  function performAction(match, intent = "click") {
    if (!match || !match.el) return false;
    const el = match.el;
    try {
      el.scrollIntoView({ behavior: "smooth", block: "center" });
      highlight(el);
      if (intent === "focus" && typeof el.focus === "function") {
        el.focus();
        return true;
      }
      if (isClickable(el)) {
        // Many modern SPAs intercept standard anchor clicks with JS listeners.
        // Therefore, we trigger a native click event first.
        el.click();

        // Fallback for standard links if click doesn't bubble or trigger navigation
        setTimeout(() => {
            const tag = el.tagName?.toLowerCase();
            const href = el.getAttribute?.("href");
            if (tag === "a" && href && !href.startsWith("#") && !href.toLowerCase().startsWith("javascript:") && document.activeElement !== el) {
              try {
                const url = new URL(href, location.href).toString();
                // We only navigate if we are still on the same path
                if (location.href !== url) {
                    location.href = url;
                }
              } catch {
                // Ignore parsing errors
              }
            }
        }, 300); // Wait 300ms for SPA router to respond before forcing window location
        
        return true;
      }
      // fallback: focus if not clickable
      if (typeof el.focus === "function") {
        el.focus();
        return true;
      }
    } catch (err) {
      console.error("Action failed", err);
      return false;
    }
    return false;
  }

  window.soulWhisper.executor = { performAction, scroll, goBack, highlight, isNavCandidate };
})(); 
