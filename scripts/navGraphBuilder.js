/**
 * SoulWhisper — navGraphBuilder.js (FIXED)
 *
 * PROBLEM: navGraphBuilder.build() only found 21 nodes — the top-level nav items.
 * COE dropdown items like "Regulations & Syllabus" were missed because:
 * 1. scanDynamicMenus() only hovered individual dropdowns but didn't wait long enough
 * 2. MGIT uses CSS :hover menus that need the element to receive mouseover AND
 *    the browser needs a frame to apply the CSS before links are queryable
 * 3. After scanning, mouseleave was fired immediately — collapsing the menu
 *    before all links were read
 *
 * FIX: Don't fire mouseleave after hover. Use menuRevealer's CSS injection
 * to force ALL menus open at once, then scan. Much more reliable.
 * Also: keep menus open during the whole scan, clean up after.
 */

(function() {
  if (!window.soulWhisper) window.soulWhisper = {};

  const NAV_SELECTORS = [
    'nav', 'header', '.nav', '.navbar', '.menu', '.sidebar', 'aside',
    '[role="navigation"]', '[role="menubar"]', '.dropdown-menu', '.sub-menu',
    // MGIT-specific (but generic enough to work elsewhere too)
    '.main-menu', '.top-menu', '#nav', '#header-nav', '.header-nav'
  ];

  class NavGraphBuilder {
    constructor() {
      this.graph = [];
      this.origin = location.origin;
    }

    async build() {
      console.log("[SoulNavigator] Building Navigation Graph...");
      this.graph = [];

      // Step 1: Force ALL menus open using CSS (menuRevealer technique)
      // This is more reliable than hover simulation
      this._injectOpenCSS();

      // Step 2: Wait for CSS to apply + any JS transitions
      await new Promise(r => setTimeout(r, 800));

      // Step 3: Scan everything now that menus are forced open
      this.scanAllContainers();

      // Step 4: Also trigger hover events as a secondary pass
      await this.scanDynamicMenus();

      // Step 5: Clean up CSS
      this._removeOpenCSS();

      // Step 6: Deduplicate and save
      this.graph = this._deduplicate(this.graph);
      await this.saveGraph();

      console.log(`[SoulNavigator] Graph built with ${this.graph.length} nodes`);
      return this.graph;
    }

    _injectOpenCSS() {
      if (document.getElementById('sw-nav-open')) return;
      const style = document.createElement('style');
      style.id = 'sw-nav-open';
      style.textContent = `
        nav li ul, nav li ol, header li ul, .menu li ul, .nav li ul,
        .dropdown-menu, .sub-menu, [class*="dropdown-content"],
        nav li:hover > ul, .menu-item:hover > ul,
        [class*="submenu"], [class*="sub-menu"], [class*="children"] {
          display: block !important;
          visibility: visible !important;
          opacity: 1 !important;
          position: static !important;
          height: auto !important;
          max-height: none !important;
          overflow: visible !important;
          pointer-events: auto !important;
        }
        nav, header, .navbar, .menu { overflow: visible !important; }
      `;
      document.head.appendChild(style);
    }

    _removeOpenCSS() {
      document.getElementById('sw-nav-open')?.remove();
    }

    scanAllContainers() {
      const seen = new Set();

      NAV_SELECTORS.forEach(sel => {
        document.querySelectorAll(sel).forEach(container => {
          container.querySelectorAll('a[href]').forEach(link => {
            const url = this._normalizeUrl(link.href);
            if (!url || seen.has(url)) return;
            seen.add(url);
            this._addLink(link);
          });
        });
      });
    }

    async scanDynamicMenus() {
      const triggers = document.querySelectorAll(
        '.dropdown, .has-submenu, [aria-haspopup="true"], ' +
        'li.menu-item-has-children, nav li:has(ul), ' +
        '.nav-item.dropdown, [data-toggle="dropdown"]'
      );

      for (const trigger of triggers) {
        trigger.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true }));
        trigger.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
        await new Promise(r => setTimeout(r, 300));
        // Scan links that appeared — DON'T fire mouseleave (keeps menu open)
        trigger.querySelectorAll('a[href]').forEach(link => this._addLink(link));
      }

      // Also expand aria-expanded items
      document.querySelectorAll('[aria-expanded="false"][aria-haspopup]').forEach(el => {
        el.setAttribute('aria-expanded', 'true');
        el.querySelectorAll('a[href]').forEach(link => this._addLink(link));
      });
    }

    _addLink(link) {
      const url = this._normalizeUrl(link.href);
      if (!url) return;

      const label = (link.textContent || link.getAttribute('aria-label') || '').trim();
      if (!label || label.length > 80) return;

      // Build breadcrumb path from DOM parents
      const path = this._buildPath(link);
      if (!path.includes(label)) path.push(label);

      const keywords = this._keywords(label + ' ' + path.join(' '));

      // Check for existing entry with same URL
      const existing = this.graph.find(n => n.url === url);
      if (existing) {
        // Keep the one with longer/more complete path
        if (path.length > existing.path.length) {
          existing.path = path;
          existing.keywords = [...new Set([...existing.keywords, ...keywords])];
        }
        return;
      }

      this.graph.push({ label, url, path, keywords });
    }

    _buildPath(el) {
      const labels = [];
      let current = el.parentElement;
      let depth = 0;

      while (current && depth < 8) {
        if (current.tagName === 'LI') {
          // Get the direct anchor or button child (the menu item text)
          const children = Array.from(current.children);
          const labelEl = children.find(c =>
            (c.tagName === 'A' || c.tagName === 'BUTTON' || c.tagName === 'SPAN') &&
            c !== el &&
            (c.textContent || '').trim().length > 0
          );
          if (labelEl) {
            const text = labelEl.textContent.trim().split('\n')[0].trim();
            if (text && text.length > 1 && text.length < 60 && !labels.includes(text)) {
              labels.unshift(text);
            }
          }
        }
        current = current.parentElement;
        depth++;
      }
      return labels;
    }

    _deduplicate(nodes) {
      const map = new Map();
      for (const node of nodes) {
        const existing = map.get(node.url);
        if (!existing || node.path.length > existing.path.length) {
          map.set(node.url, node);
        }
      }
      return [...map.values()];
    }

    _keywords(text) {
      const stop = new Set(['the','a','an','and','or','but','in','on','at','to','for','of','with','by','from','is','are','was','were','be','been','have','has','had','do','does','did','will','would','could','should','may','might','shall','can','go','open','show','navigate']);
      return [...new Set(
        text.toLowerCase().replace(/[^a-z0-9\s]/g,' ').split(/\s+/)
          .filter(w => w.length > 1 && !stop.has(w))
      )];
    }

    _normalizeUrl(href) {
      try {
        const u = new URL(href, location.href);
        if (u.origin !== this.origin) return null;
        if (/\.(pdf|jpg|png|gif|zip|css|js|ico|svg|mp4|mp3|woff)(\?|$)/i.test(u.pathname)) return null;
        return u.origin + u.pathname.replace(/\/$/, '');
      } catch { return null; }
    }

    async saveGraph() {
      try {
        await chrome.storage.local.set({ [`navGraph:${this.origin}`]: this.graph });
      } catch (e) {
        console.warn('[SoulNavigator] Could not save graph:', e.message);
      }
    }
  }

  window.soulWhisper.navGraphBuilder = new NavGraphBuilder();
})();
