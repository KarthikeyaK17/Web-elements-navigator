/**
 * SoulWhisper — Universal Menu Revealer
 * Works on ANY website. No hardcoding.
 * Reveals hidden nav items using every known technique.
 */

(function() {
  if (!window.soulWhisper) window.soulWhisper = {};

  async function revealAllHiddenMenus() {
    const revealed = new Set();

    // ── Technique 1: CSS override ──
    injectRevealCSS();
    await wait(500);
    collectNewLinks(revealed);

    // ── Technique 2: Trigger mouseover/mouseenter ──
    const triggers = document.querySelectorAll(
      'a, button, li, [role="menuitem"], [role="button"], ' +
      '[aria-haspopup], [data-toggle], [data-bs-toggle], ' +
      '[class*="dropdown"], [class*="menu"], [class*="nav-item"]'
    );

    for (const el of triggers) {
      el.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, cancelable: true }));
      el.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true, cancelable: true }));
      el.dispatchEvent(new PointerEvent('pointerover', { bubbles: true }));
    }
    await wait(300);
    collectNewLinks(revealed);

    // ── Technique 3: Expand aria-expanded="false" elements ──
    const collapsed = document.querySelectorAll(
      '[aria-expanded="false"], [aria-expanded="0"]'
    );
    for (const el of collapsed) {
      el.setAttribute('aria-expanded', 'true');
      if (typeof el.click === 'function') el.click();
      await wait(80);
    }
    await wait(400);
    collectNewLinks(revealed);

    // ── Technique 4: Force show common hidden classes ──
    const hiddenByClass = document.querySelectorAll(
      '[class*="collapse"]:not(.show), [class*="hidden"], ' +
      '[class*="d-none"], [class*="invisible"], [class*="closed"]'
    );
    hiddenByClass.forEach(el => {
      el.classList.add('show', 'open', 'active', 'visible');
      el.classList.remove('collapse', 'hidden', 'd-none', 'invisible', 'closed');
      el.style.cssText += 'display:block!important;visibility:visible!important;opacity:1!important;';
    });
    await wait(300);
    collectNewLinks(revealed);

    // ── Technique 5: Click nav toggles (hamburger menus etc.) ──
    const toggles = document.querySelectorAll(
      '[data-toggle="dropdown"], [data-bs-toggle="dropdown"], ' +
      '[data-toggle="collapse"], [aria-controls], ' +
      'button[class*="toggle"], button[class*="menu"], ' +
      '.hamburger, .burger, [class*="hamburger"]'
    );
    for (const toggle of toggles) {
      if (typeof toggle.click === 'function') toggle.click();
      await wait(150);
      collectNewLinks(revealed);
    }

    // ── Technique 6: Trigger focus events ──
    const focusables = document.querySelectorAll('nav a, nav button, header a, header button');
    for (const el of focusables) {
      el.dispatchEvent(new FocusEvent('focus', { bubbles: true }));
    }
    await wait(200);
    collectNewLinks(revealed);

    return [...revealed];
  }

  function injectRevealCSS(doc = document) {
    if (doc.getElementById('sw-reveal-css')) return;
    const style = doc.createElement('style');
    style.id = 'sw-reveal-css';
    style.textContent = `
      .dropdown-menu, .dropdown-content { display: block !important; visibility: visible !important; opacity: 1 !important; }
      nav li ul, nav li ol, header li ul, .menu li ul, .nav li ul { display: block !important; visibility: visible !important; opacity: 1 !important; position: static !important; height: auto !important; max-height: none !important; }
      [class*="hidden"]:not(input):not(meta):not(script):not(style):not(link) { display: block !important; }
      [class*="mat-menu"], [class*="MuiMenu"], [class*="MuiPopover"] { display: block !important; visibility: visible !important; opacity: 1 !important; }
      [class*="accordion"]:not([class*="header"]):not([class*="button"]) { height: auto !important; max-height: none !important; overflow: visible !important; }
      nav [style*="display: none"], header [style*="display: none"], .navbar [style*="display: none"] { display: block !important; }
      nav, header, .navbar { overflow: visible !important; }
      nav *, header *, .navbar * { overflow: visible !important; }
    `;
    doc.head.appendChild(style);
  }

  function collectNewLinks(set, doc = document) {
    const origin = location.origin;
    doc.querySelectorAll('a[href]').forEach(a => {
      const text = (a.textContent || a.getAttribute('aria-label') || "").replace(/\s+/g, ' ').trim();
      const href = a.href;
      if (!text || !href) return;
      if (href.startsWith('javascript') || href.startsWith('mailto') || href.startsWith('tel')) return;
      
      try {
        const u = new URL(href);
        if (u.origin !== origin) return;
        if (/\.(pdf|jpg|png|gif|zip|doc|css|js|ico|svg|mp4|mp3|woff)(\?|$)/i.test(href)) return;
        
        set.add(JSON.stringify({ text: text.slice(0, 80), href: href.split('#')[0] }));
      } catch(e) {}
    });
  }

  function cleanupRevealCSS(doc = document) {
    doc.getElementById('sw-reveal-css')?.remove();
    doc.querySelectorAll('[aria-expanded="true"]').forEach(el => {
      if (!el.dataset.swOriginallyExpanded) {
        el.setAttribute('aria-expanded', 'false');
      }
    });
  }

  const wait = ms => new Promise(r => setTimeout(r, ms));

  window.soulWhisper.menuRevealer = {
    revealAllHiddenMenus,
    cleanupRevealCSS,
    injectRevealCSSInDoc: injectRevealCSS,
    triggerMenuEventsInDoc: async (doc) => {
        try {
            doc.querySelectorAll('[aria-expanded="false"]').forEach(el => {
                el.setAttribute('aria-expanded', 'true');
            });
            doc.querySelectorAll('nav li, header li, .nav-item, [aria-haspopup]').forEach(el => {
                el.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
                el.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true }));
                el.classList.add('open', 'show', 'active');
            });
            doc.querySelectorAll('[data-toggle="dropdown"],[data-bs-toggle="dropdown"],[data-toggle="collapse"]').forEach(el => {
                if (typeof el.click === 'function') el.click();
            });
            await wait(300);
        } catch(e) {}
    },
    extractLinksFromDoc: (doc, baseUrl) => {
        const links = [];
        const seen = new Set();
        const baseOrigin = new URL(baseUrl).origin;
        try {
            doc.querySelectorAll('a[href]').forEach(a => {
                const text = (a.textContent || a.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim();
                let href;
                try { href = new URL(a.getAttribute('href') || '', baseUrl).href; } catch { return; }
                if (!text || !href) return;
                if (new URL(href).origin !== baseOrigin) return;
                if (/\.(pdf|jpg|png|gif|zip|doc|css|js|ico|svg|mp4|mp3|woff)(\?|$)/i.test(href)) return;
                href = href.split('#')[0];
                if (seen.has(href)) return;
                seen.add(href);
                if (text.length < 80) links.push({ text, href });
            });
        } catch (e) {}
        return links;
    }
  };
})();
