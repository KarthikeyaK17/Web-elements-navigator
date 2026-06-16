/**
 * SoulWhisper — crawlNavigator.js (AGENT LOOP REWRITE)
 *
 * Implements the "Observe -> Think -> Decide -> Act" paradigm.
 * 
 * CORE IDEA:
 * 1. PAGE UNDERSTANDING (VISION-LIKE)
 * 2. LLM REASONING (BRAIN)
 * 3. AGENT LOOP (REAL CORE)
 * 4. MEMORY (PERSISTENT)
 */

(function() {
  if (!window.soulWhisper) window.soulWhisper = {};

  // ── Step 1: Reveal Menus (Observation Prep) ─────────────────────────────
  async function revealAllMenus() {
    let style = document.getElementById('sw-force-open');
    if (!style) {
      style = document.createElement('style');
      style.id = 'sw-force-open';
      style.textContent = `
        nav ul, nav ol, header ul, .nav ul, .menu ul, .navbar ul,
        .dropdown-menu, .sub-menu, [class*="submenu"], [class*="sub-menu"],
        [class*="dropdown-content"], [class*="children"], [class*="child-menu"],
        nav li ul, header li ul, .menu-item ul, li.has-children ul,
        li.menu-item-has-children ul, li.dropdown ul,
        [aria-expanded] + ul, [aria-expanded] + div {
          display: block !important;
          visibility: visible !important;
          opacity: 1 !important;
          position: static !important;
          height: auto !important;
          max-height: 9999px !important;
          overflow: visible !important;
          transform: none !important;
          transition: none !important;
          pointer-events: auto !important;
        }
        nav, header, .navbar, .nav, .menu { overflow: visible !important; }
      `;
      document.head.appendChild(style);
    }

    const triggers = document.querySelectorAll(
      'nav li, header li, .nav-item, .menu-item, ' +
      '[aria-haspopup], [data-toggle="dropdown"], [data-bs-toggle="dropdown"], ' +
      '.dropdown-toggle, li.has-dropdown, li.has-children, ' +
      'li.menu-item-has-children'
    );
    triggers.forEach(el => {
      el.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true }));
      el.dispatchEvent(new MouseEvent('mouseover',  { bubbles: true }));
      el.classList.add('open', 'show', 'active', 'is-open');
    });

    document.querySelectorAll('[aria-expanded="false"]').forEach(el => {
      el.setAttribute('aria-expanded', 'true');
    });

    await new Promise(r => setTimeout(r, 400));
  }

  function hideMenus() {
    document.getElementById('sw-force-open')?.remove();
  }

  // ── Step 2: Page Understanding ──────────────────────────────────────────
  function extractLinks(selector) {
    const links = [];
    const seen = new Set();
    const containers = document.querySelectorAll(selector);
    
    // Explicitly scan specified areas
    containers.forEach(container => {
      container.querySelectorAll('a[href], button, [role="button"], [role="menuitem"], [role="link"]').forEach(el => {
        try {
          const href = el.href || '';
          if (href && (href.startsWith('javascript') || href.startsWith('mailto') || href.startsWith('tel'))) return;
          if (/\.(pdf|jpg|png|gif|zip|css|js|ico|mp4|mp3|woff)(\?|$)/i.test(href)) return;

          let text = (el.getAttribute('aria-label') ||
                      el.getAttribute('title') ||
                      el.innerText ||
                      el.textContent || '').replace(/\s+/g, ' ').trim();

          text = text.replace(/[\u2000-\u2BFF\u{1F000}-\u{1FFFF}▸▾►◄→←↑↓•·‣⁃]/gu, '').trim();
          if (!text || text.length < 1 || text.length > 100) return;

          let normHref = href ? new URL(href, location.href).toString() : null;
          let id = text + (normHref || '');
          if (seen.has(id)) return;
          seen.add(id);

          links.push({ text, href: normHref, element: el });
        } catch {}
      });
    });
    return links;
  }

  function analyzePage() {
    return {
      url: location.href,
      title: document.title,
      zones: {
        navbar: extractLinks('nav, header, .navbar, .top-menu, #header-nav, [role="navigation"]'),
        sidebar: extractLinks('.sidebar, aside, [class*="side"], [class*="menu"], #sidebar'),
        content: extractLinks('main, section, article, .content, #content, [role="main"]'),
        // Gather fallbacks if nothing matched specific zones, search whole body but exclude what's already found
        footer: extractLinks('footer, .footer, #footer')
      }
    };
  }

  function normalize(t) {
    if (!t) return '';
    return t.toLowerCase()
      .replace(/\bviii\b/gi,'8').replace(/\bvii\b/gi,'7')
      .replace(/\bvi\b/gi,'6').replace(/\biv\b/gi,'4')
      .replace(/\biii\b/gi,'3').replace(/\bii\b/gi,'2')
      .replace(/\b(\d+)(st|nd|rd|th)\b/gi,'$1')
      .replace(/[^a-z0-9\s]/g,' ').replace(/\s+/g,' ').trim();
  }

  function normalizeUrl(href) {
    if (!href) return '';
    try {
      const u = new URL(href);
      return u.origin + u.pathname;
    } catch { return ''; }
  }

  function extractGoal(cmd) {
    const m = cmd.match(/(?:go|navigate|open|find|show|take me)\s+(?:to\s+)?(.+)/i);
    if (m) return m[1].trim();
    if (cmd.trim().split(/\s+/).length <= 8) return cmd.trim();
    return null;
  }

  // ── Step 3: Agent State & Memory ────────────────────────────────────────
  async function loadMemory() {
    const data = await chrome.storage.local.get("sw_navMemory");
    return data.sw_navMemory || {};
  }

  async function saveMemory(goal, linkText) {
    const db = await loadMemory();
    if (!db[goal]) db[goal] = [];
    if (!db[goal].includes(linkText)) db[goal].push(linkText);
    await chrome.storage.local.set({ sw_navMemory: db });
  }

  const AGENT_STATE_KEY = "sw_agentState";
  
  async function getAgentState() {
    try {
      // Use chrome.storage.local for reliable cross-page state since content scripts inject newly per page load
      const data = await chrome.storage.local.get(AGENT_STATE_KEY); 
      return data[AGENT_STATE_KEY] || null;
    } catch { return null; }
  }

  async function setAgentState(state) {
    try {
      if (!state) await chrome.storage.local.remove(AGENT_STATE_KEY);
      else await chrome.storage.local.set({ [AGENT_STATE_KEY]: state });
    } catch {}
  }

  // ── Step 4: Act (Navigate) ──────────────────────────────────────────────
  async function navigateTo(link, ui) {
    const el = link.element;
    hideMenus();

    el.scrollIntoView({ behavior: 'smooth', block: 'center' });

    const prev = el.style.outline;
    el.style.outline = '3px solid #7F77DD';
    el.style.outlineOffset = '2px';
    await new Promise(r => setTimeout(r, 600));
    el.style.outline = prev;

    el.click();

    setTimeout(() => {
      const normCurrent = normalizeUrl(location.href);
      const normTarget  = normalizeUrl(link.href);
      if (link.href && normCurrent !== normTarget) {
          location.href = link.href;
      }
    }, 1000);

    if(ui && ui.setDone) ui.setDone(`Going to: ${link.text}`);
  }

  // ── Step 5: Agent Loop (Core Level 4) ───────────────────────────────────
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

  async function level4Navigate(initialGoal, resumeState = null) {
    let state = resumeState || {
      goal: initialGoal,
      step: 0,
      visited: [],
      maxSteps: 6
    };

    while (state.step < state.maxSteps) {
      console.log(`[Agent] Step ${state.step+1}/${state.maxSteps} for "${state.goal}" on ${location.href}`);

      const ui = createNavUI(state.goal);
      ui.addStep(state.step + 1, `Scanning page layout...`);

      // 1. Reveal menus so 'vision' can see them
      await revealAllMenus();
      
      // 2. Observe page
      const page = analyzePage();

      // Collect all links natively found to match AI suggestions against
      const allLinks = [
        ...page.zones.navbar,
        ...page.zones.sidebar,
        ...page.zones.content,
        ...page.zones.footer
      ];

      if (allLinks.length === 0) {
        allLinks.push(...extractLinks('body'));
        page.zones.content = allLinks;
      }

      const normGoal = normalize(state.goal);

      // 3. Check Memory or Direct Match
      const memoryDb = await loadMemory();
      const rememberedTexts = memoryDb[state.goal] || [];

      const match = allLinks.find(l => 
        rememberedTexts.some(rt => normalize(rt) === normalize(l.text)) || 
        normalize(l.text).includes(normGoal)
      );

      const normLocation = normalizeUrl(location.href);

      if (match) {
         ui.showMatch(match.text, "Direct match");
         await saveMemory(state.goal, match.text);
         
         ui.setDone("Arrived.");
         await setAgentState(null); // Finish loop
         await navigateTo(match, ui);
         return true; // We're done
      }

      // 4. Think (LLM Decides)
      ui.showAIMode();
      const nextText = await window.soulWhisper.aiNavigator.reasonNextStep(state.goal, page);

      if (!nextText) {
        console.warn("[Agent] AI didn't provide a next step.");
        ui.setStuck("AI couldn't figure out next step.");
        await setAgentState(null);
        hideMenus();
        return false;
      }

      const nextLink = allLinks.find(l => normalize(l.text).includes(normalize(nextText)));

      if (!nextLink) {
         console.warn("[Agent] AI suggested unknown link:", nextText);
         ui.setStuck(`AI suggested a missing link: ${nextText}`);
         await setAgentState(null);
         hideMenus();
         return false;
      }

      // 5. Act and Reflect
      const normNextUrl = normalizeUrl(nextLink.href);

      if (normNextUrl) {
        if (state.visited.includes(normNextUrl) && normNextUrl !== normLocation) {
           console.warn("[Agent] AI suggested an already visited dead-end. Stopping.");
           await setAgentState(null);
           hideMenus();
           ui.setStuck("Agent entering loop, stopping.");
           return false;
        }
        state.visited.push(normLocation);
      }
      
      state.step++;
      ui.addNote(`AI picked: ${nextLink.text}`);
      console.log(`[Agent] Decided to click: "${nextLink.text}"`);
      
      await setAgentState(state);
      await navigateTo(nextLink, ui);

      // Wait 1.5s for page state to change (SPA routing or dynamic content load)
      // If native navigation happens, this script dies and Auto-Resume picks it up on the next page
      await wait(1500);
      ui.hide(); // cleanup ui before next loop
    }

    console.warn("[Agent] Failed: Reached max steps (6).");
    await setAgentState(null);
    const errUi = createNavUI(initialGoal);
    errUi.setStuck(`Could not find "${initialGoal}" after 6 steps.`);
    return false;
  }

  // ── Main Entry (Start New Loop) ─────────────────────────────────────────
  async function soulNavigate(voiceCommand) {
    const goal = extractGoal(voiceCommand);
    if (!goal) return false;

    // Reset loop
    await setAgentState(null);
    return await level4Navigate(goal);
  }

  // ── Auto-Resume Loop On Page Load ───────────────────────────────────────
  setTimeout(async () => {
    const state = await getAgentState();
    if (state && state.step > 0 && state.step < state.maxSteps) {
        console.log(`[Agent] Resuming loop step ${state.step+1}/${state.maxSteps} for "${state.goal}"`);
        await level4Navigate(state.goal, state);
    }
  }, 1000); // Small delay to let page settle


  // ── UI Helpers ──────────────────────────────────────────────────────────
  function createNavUI(goal) {
    const existing = document.getElementById('sw-nav-ui');
    if(existing) existing.remove();
    
    const el = document.createElement('div');
    el.id = 'sw-nav-ui';
    el.style.cssText = `position:fixed;bottom:20px;right:20px;z-index:2147483647;background:rgba(12,10,25,0.95);color:#e0ddf5;font-family:system-ui,sans-serif;font-size:13px;padding:14px 16px;border-radius:14px;max-width:340px;border:1px solid rgba(127,119,221,0.3);box-shadow:0 10px 40px rgba(0,0,0,0.6);transition:all 0.3s ease;`;
    el.innerHTML = `
      <div style="display:flex;align-items:center;margin-bottom:6px">
         <div id="sw-agent-loader" style="width:12px;height:12px;border:2px solid #7F77DD;border-top-color:transparent;border-radius:50%;animation:sw-spin 0.8s linear infinite;margin-right:8px"></div>
         <div style="font-size:11px;color:#7F77DD;font-weight:600;letter-spacing:0.5px">SOUL NAV AGENT</div>
      </div>
      <style>@keyframes sw-spin { to { transform: rotate(360deg); } }</style>
      <div style="font-weight:500;margin-bottom:8px">Goal: "${goal}"</div>
      <div id="sw-match" style="font-size:11px;color:#5DCAA5;margin-bottom:4px">Thinking...</div>
      <div id="sw-steps" style="font-size:12px;color:#c0bde0;line-height:1.7;margin-bottom:4px;border-left:2px solid rgba(127,119,221,0.3);padding-left:8px"></div>
      <div id="sw-note" style="font-size:11px;color:#EF9F27;margin-top:4px;font-style:italic"></div>
      <div id="sw-status" style="font-size:11px;margin-top:6px;font-weight:600"></div>
    `;
    document.body.appendChild(el);
    
    return {
      hide() { el.style.display = 'none'; },
      showMatch(t, reason) { 
        const m = el.querySelector('#sw-match');
        m.style.color = '#5DCAA5';
        m.textContent = `Found: ${t} (${reason})`; 
      },
      showAIMode() { 
        const m = el.querySelector('#sw-match'); 
        m.style.color = '#AFA9EC'; 
        m.textContent = 'Reasoning with LLM...'; 
      },
      addStep(n, t) { 
        const steps = el.querySelector('#sw-steps');
        steps.innerHTML = `<div>Step ${n}: ${t}</div>`;
      },
      addNote(t) { el.querySelector('#sw-note').textContent = t; },
      setDone(t) {
        el.querySelector('#sw-agent-loader').style.display = 'none';
        const s = el.querySelector('#sw-status'); 
        s.style.color = '#5DCAA5'; 
        s.textContent = t;
        setTimeout(()=>{el.style.opacity='0';setTimeout(()=>el.remove(),400);},2000);
      },
      setStuck(t) {
        el.querySelector('#sw-agent-loader').style.display = 'none';
        const s = el.querySelector('#sw-status'); 
        s.style.color = '#F0997B'; 
        s.textContent = t;
        setTimeout(()=>el.remove(),6000);
      }
    };
  }

  window.soulWhisper.crawlNavigator = { soulNavigate };
})();
