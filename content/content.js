console.log("SouLWhispher Content Script Active!");
console.log("SoulWhisper: Initializing script injection...");

// -------------------- GLOBAL GUARD --------------------
if (!window.soulWhisper) window.soulWhisper = {};

// -------------------- SETTINGS --------------------
const STORAGE_KEY = "soulWhisperSettings";
const NAV_KEY = "soulWhisperNavPlan";
const SESSION_KEY = "soulWhisperSession";
const DEFAULTS = window.soulWhisper.nlp.DEFAULTS;
const GROQ_API_KEY = ""; // Enter your Groq API key here
const GROQ_CHAT_URL = "https://api.groq.com/openai/v1/chat/completions";
let chatHistory = [];

let settings = { ...DEFAULTS, enabled: true };
let isSummarizing = false;
let commandCompletionTimeout = null;

async function loadSettings() {
  try {
    const out = await chrome.storage.sync.get(STORAGE_KEY);
    settings = { ...DEFAULTS, enabled: true, ...(out?.[STORAGE_KEY] || {}) };
    if (settings.deepNavEnabled) {
      settings.deepNavEnabled = false;
      saveSettings({ deepNavEnabled: false });
    }
    console.log(`Storage read: Stored wake word = ${settings.wakeWord}`);
    console.log(`Content script load: Wake word in content script = ${settings.wakeWord}`);
  } catch {
    // ignore
  }
}

async function saveSettings(next) {
  settings = { ...settings, ...(next || {}) };
  try {
    await chrome.storage.sync.set({ [STORAGE_KEY]: settings });
  } catch {
    // ignore
  }
}

// -------------------- LANGUAGE & VOICE HELPERS --------------------
function getLanguageCode() {
  const lang = (settings.language || DEFAULTS.language || "en").toLowerCase();
  if (lang === "te") return "te-IN";
  if (lang === "hi") return "hi-IN";
  return "en-US";
}

let speechInterval = null;

// -------------------- VOICE FEEDBACK (SpeechSynthesis) --------------------
function speak(text, { interrupt = true, slow = false } = {}) {
  try {
    if (!("speechSynthesis" in window) || !text) return;
    if (interrupt) {
      window.speechSynthesis.cancel();
      if (speechInterval) clearInterval(speechInterval);
      // Wait a tiny bit for the cancellation to take effect in some browsers
    }
    const utter = new SpeechSynthesisUtterance(text);
    const baseRate = 1;
    utter.rate = slow ? Math.max(0.7, baseRate - 0.1) : baseRate;
    utter.pitch = 1;
    utter.lang = getLanguageCode();

    utter.onstart = () => {
      // Pause session timeout while speaking
      if (typeof state !== "undefined" && state.sessionTimer) {
        clearTimeout(state.sessionTimer);
        state.sessionTimer = null;
      }
      
      // Fix Chrome 15-second speech synthesis bug
      if (speechInterval) clearInterval(speechInterval);
      speechInterval = setInterval(() => {
        if (window.speechSynthesis.speaking) {
          window.speechSynthesis.pause();
          window.speechSynthesis.resume();
        } else {
          clearInterval(speechInterval);
        }
      }, 14000);
    };

    utter.onend = () => {
      if (speechInterval) clearInterval(speechInterval);
      // Resume session timer if we were active
      if (typeof state !== "undefined" && state.session === "active") {
        if (typeof resetSessionTimer === "function") {
          resetSessionTimer();
        }
      }
    };
    
    utter.onerror = (e) => {
      if (speechInterval) clearInterval(speechInterval);
      if (typeof state !== "undefined" && state.session === "active") {
        if (typeof resetSessionTimer === "function") {
          resetSessionTimer();
        }
      }
    };

    window.speechSynthesis.speak(utter);
  } catch {
    // ignore
  }
}

/**
 * Enhanced Audio Feedback for Listening States
 */
function announceListeningState(active, { interrupted = false } = {}) {
  const lang = (settings.language || DEFAULTS.language || "en").toLowerCase();
  if (active) {
    AudioFeedback.playStart();
    const msg = interrupted
      ? (lang === "te" ? "Vinutunnanu." : lang === "hi" ? "Sun raha hoon." : "Listening.")
      : (lang === "te"
        ? "SoulWhisper activate ayyindi. Vinutunnanu."
        : lang === "hi"
          ? "SoulWhisper chalu ho gaya hai. Sun raha hoon."
          : "SoulWhisper activated. Listening.");
    speak(msg);
  } else {
    AudioFeedback.playStop();
    const msg = lang === "te"
      ? "Listening stopped."
      : lang === "hi"
        ? "Listening stopped."
        : "Listening stopped.";
    speak(msg);
  }
}

// -------------------- AUDIO FEEDBACK (Web Audio API) --------------------
const AudioFeedback = (function () {
  let audioCtx = null;
  let hasUserInteracted = false;

  function markInteraction() {
    hasUserInteracted = true;
  }

  // Setup one-time listeners to allow audio context
  ["click", "keydown", "pointerdown", "touchstart"].forEach((evt) => {
    window.addEventListener(evt, () => {
      markInteraction();
      resume();
    }, { once: true, capture: true });
  });

  function getCtx() {
    if (!audioCtx) {
      audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    }
    return audioCtx;
  }

  function playTone(freqs, duration = 0.3, type = "sine") {
    if (!hasUserInteracted) return; // Don't try to play if user hasn't interacted
    try {
      const ctx = getCtx();
      if (ctx.state === "suspended") {
        ctx.resume(); // Try to resume, might fail if no gesture but we checked hasUserInteracted
      }
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();

      osc.type = type;
      osc.connect(gain);
      gain.connect(ctx.destination);

      const now = ctx.currentTime;
      osc.frequency.setValueAtTime(freqs[0], now);
      if (freqs.length > 1) {
        osc.frequency.exponentialRampToValueAtTime(freqs[1], now + duration);
      }

      gain.gain.setValueAtTime(0, now);
      gain.gain.linearRampToValueAtTime(0.1, now + 0.05);
      gain.gain.exponentialRampToValueAtTime(0.001, now + duration);

      osc.start(now);
      osc.stop(now + duration);
    } catch (e) {
      console.warn("Audio feedback error:", e);
    }
  }

  async function resume() {
    if (!hasUserInteracted) return;
    try {
      const ctx = getCtx();
      if (ctx.state === "suspended") {
        await ctx.resume();
      }
    } catch (e) {
      console.warn("Audio Context resume error:", e);
    }
  }

  return {
    resume,
    playStart: () => {
      resume();
      // Short "tudun" / tip sound
      playTone([660, 880], 0.1, "sine");
    },
    playStop: () => {
      resume();
      // Soft downward tone
      playTone([440, 220], 0.3, "sine");
    },
    markInteraction,
  };
})();

// -------------------- NAV PLAN (cross-page) --------------------
async function navGet() {
  try {
    const area = chrome.storage.session || chrome.storage.sync;
    const out = await area.get(NAV_KEY);
    return out?.[NAV_KEY] || null;
  } catch {
    return null;
  }
}

// -------------------- SESSION (cross-page) --------------------
async function sessionGet() {
  try {
    const area = chrome.storage.session || chrome.storage.sync;
    const out = await area.get(SESSION_KEY);
    return out?.[SESSION_KEY] || null;
  } catch {
    return null;
  }
}

async function sessionSet(patch) {
  try {
    const area = chrome.storage.session || chrome.storage.sync;
    const current = (await sessionGet()) || {};
    const next = { ...current, ...(patch || {}) };
    await area.set({ [SESSION_KEY]: next });
    return next;
  } catch {
    return null;
  }
}

async function sessionClear() {
  try {
    const area = chrome.storage.session || chrome.storage.sync;
    await area.remove(SESSION_KEY);
  } catch {
    // ignore
  }
}

async function navSet(plan) {
  try {
    const area = chrome.storage.session || chrome.storage.sync;
    await area.set({ [NAV_KEY]: plan });
  } catch {
    // ignore
  }
}

async function navClear() {
  try {
    const area = chrome.storage.session || chrome.storage.sync;
    await area.remove(NAV_KEY);
  } catch {
    // ignore
  }
}

// -------------------- UI (Orb + HUD) --------------------
let orbEl;
let hudEl;
let statusEl;
let chipEl;
let resultsEl;
let listeningTextEl; // reuse existing transcript box for minimal status
let activationEl;
let toolsContainerEl;
let commandInputEl;
let visualStyleEl;
let recognitionWatchdog = null;

function ensureUI() {
  if (!orbEl) {
    orbEl = document.createElement("div");
    orbEl.id = "sw-orb";
    orbEl.setAttribute("data-state", "idle");
    orbEl.title = "SoulWhisper";
    orbEl.innerHTML = `
      <span class="orb-pulse" aria-hidden="true"></span>
      <span class="orb-icon" aria-hidden="true">
        <svg viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
          <path d="M12 2.5c.6 3.2 2.3 4.9 5.5 5.5-3.2.6-4.9 2.3-5.5 5.5-.6-3.2-2.3-4.9-5.5-5.5 3.2-.6 4.9-2.3 5.5-5.5Z" fill="rgba(255,255,255,0.92)"/>
          <path d="M21.5 12c-3.2.6-4.9 2.3-5.5 5.5.6-3.2 2.3-4.9 5.5-5.5-3.2-.6-4.9-2.3-5.5-5.5.6 3.2 2.3 4.9 5.5 5.5Z" fill="rgba(255,255,255,0.85)"/>
          <path d="M12 21.5c-.6-3.2-2.3-4.9-5.5-5.5 3.2-.6 4.9-2.3 5.5-5.5.6 3.2 2.3 4.9 5.5 5.5-3.2.6-4.9 2.3-5.5 5.5Z" fill="rgba(255,255,255,0.85)"/>
          <path d="M2.5 12c3.2-.6 4.9-2.3 5.5-5.5-.6 3.2-2.3 4.9-5.5 5.5 3.2.6 4.9 2.3 5.5 5.5-.6-3.2-2.3-4.9-5.5-5.5Z" fill="rgba(255,255,255,0.85)"/>
        </svg>
      </span>
    `;
    orbEl.addEventListener("click", () => {
      AudioFeedback.resume(); // Resume AudioContext on user gesture
      if (!settings.enabled) {
        saveSettings({ enabled: true }).then(() => startSystem());
        return;
      }
      if (state.system === "stopped") startSystem();
      else toggleHud(true);
    });
    document.documentElement.appendChild(orbEl);
  }

  if (!hudEl) {
    hudEl = document.createElement("div");
    hudEl.id = "sw-hud";
    hudEl.setAttribute("data-open", "false");
    hudEl.setAttribute("role", "dialog");
    hudEl.setAttribute("aria-label", "SoulWhisper accessibility tools");
    hudEl.innerHTML = `
      <div class="sw-row">
        <div style="flex:1;">
          <div class="sw-title">SoulWhisper</div>
          <div class="sw-status" id="sw-status">Ready</div>
        </div>
        <div class="sw-chip" id="sw-chip">idle</div>
      </div>
      <div id="sw-tools" aria-label="Tools" aria-live="polite">
        <div class="sw-tools-row">
          <button type="button" class="sw-tool-btn" id="sw-tool-overview">Page summary</button>
          <button type="button" class="sw-tool-btn" id="sw-tool-headings">Headings</button>
        </div>
        <div class="sw-tools-row">
          <button type="button" class="sw-tool-btn" id="sw-tool-nav-helper">Navigation helper</button>
          <button type="button" class="sw-tool-btn" id="sw-tool-language">Language</button>
        </div>
        <div class="sw-tools-row">
          <button type="button" class="sw-tool-btn" id="sw-tool-visual">Visual modes</button>
        </div>
        <div class="sw-tools-row">
          <button type="button" class="sw-tool-btn" id="sw-tool-gesture">Gesture Mode</button>
          <button type="button" class="sw-tool-btn" id="sw-tool-keyboard">Virtual Keyboard</button>
        </div>
        <div class="sw-command-row">
          <label for="sw-command-input" class="sw-command-label">Typed command (Ctrl+Space)</label>
          <input
            id="sw-command-input"
            type="text"
            autocomplete="off"
            spellcheck="false"
            placeholder="Type commands like: click login, scroll down, open widget"
          />
        </div>
        <div class="sw-tools-row">
          <button type="button" class="sw-tool-btn sw-recovery-btn" id="sw-assistant-restart">Restart Assistant</button>
        </div>
        
        <div class="sw-separator" style="height: 1px; background: rgba(255,255,255,0.08); margin: 6px 0;"></div>
        <button type="button" class="sw-tool-btn-close" id="sw-tool-close">
          <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <line x1="18" y1="6" x2="6" y2="18"></line>
            <line x1="6" y1="6" x2="18" y2="18"></line>
          </svg>
          Close Widget
        </button>
      </div>
      <div id="sw-results"></div>
    `;
    document.documentElement.appendChild(hudEl);
    statusEl = hudEl.querySelector("#sw-status");
    chipEl = hudEl.querySelector("#sw-chip");
    toolsContainerEl = hudEl.querySelector("#sw-tools");
    commandInputEl = hudEl.querySelector("#sw-command-input");

    const overviewBtn = hudEl.querySelector("#sw-tool-overview");
    const headingsBtn = hudEl.querySelector("#sw-tool-headings");
    const navHelperBtn = hudEl.querySelector("#sw-tool-nav-helper");
    const languageBtn = hudEl.querySelector("#sw-tool-language");
    const visualBtn = hudEl.querySelector("#sw-tool-visual");
    const closeBtn = hudEl.querySelector("#sw-tool-close");
    const gestureBtn = hudEl.querySelector("#sw-tool-gesture");
    const keyboardBtn = hudEl.querySelector("#sw-tool-keyboard");
    if (overviewBtn) {
      overviewBtn.addEventListener("click", () => {
        describePageOverview();
      });
    }
    if (headingsBtn) {
      headingsBtn.addEventListener("click", () => {
        listHeadingsForNavigation();
      });
    }
    if (navHelperBtn) {
      navHelperBtn.addEventListener("click", () => {
        const lang = (settings.language || DEFAULTS.language || "en").toLowerCase();
        const statusText =
          lang === "te"
            ? "Click login, scroll down, headings lanti commands cheppandi."
            : lang === "hi"
              ? "Click login, scroll neeche, headings jaise commands bol sakte hain."
              : "Say things like: click login, scroll down, or headings.";
        const spoken =
          lang === "te"
            ? "Navigation helper ready. Click login, scroll down, headings lanti commands cheppandi."
            : lang === "hi"
              ? "Navigation helper tayyar hai. Click login, scroll neeche, headings jaise commands bol sakte hain."
              : "Navigation helper ready. Say things like: click login, scroll down, or headings.";
        setStatus(statusText, { openHud: true });
        speak(spoken);
      });
    }

    if (visualBtn) {
      visualBtn.addEventListener("click", () => {
        cycleVisualMode();
      });
    }

    if (languageBtn) {
      languageBtn.addEventListener("click", () => {
        cycleLanguage();
      });
    }

    if (closeBtn) {
      closeBtn.addEventListener("click", () => {
        closeWidget();
      });
    }

    if (gestureBtn) {
      gestureBtn.addEventListener("click", () => {
        if (window.soulWhisper && window.soulWhisper.gestureEnabled) {
          if (typeof window.soulWhisper.stopGestureMode === "function") window.soulWhisper.stopGestureMode();
        } else {
          if (typeof window.soulWhisper.startGestureMode === "function") window.soulWhisper.startGestureMode();
        }
      });
    }

    if (keyboardBtn) {
      keyboardBtn.addEventListener("click", () => {
        if (window.soulWhisper && window.soulWhisper.virtualKeyboard) {
          window.soulWhisper.virtualKeyboard.toggle();
        }
      });
    }

    const restartBtn = hudEl.querySelector("#sw-assistant-restart");
    if (restartBtn) {
      restartBtn.addEventListener("click", () => {
        restartAssistant();
      });
    }

    if (commandInputEl) {
      commandInputEl.addEventListener("keydown", (e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          const value = commandInputEl.value || "";
          const normalized = window.soulWhisper.nlp.normalize(value);
          if (!normalized) return;
          const lang = (settings.language || DEFAULTS.language || "en").toLowerCase();
          const msg =
            lang === "te"
              ? "Typed command ni execute chesthunnanu."
              : lang === "hi"
                ? "Typed command ko chalaaya jaa raha hai."
                : "Executing typed command.";
          speak(msg);
          handleCommand(normalized);
        }
      });
    }
  }

  if (!listeningTextEl) {
    listeningTextEl = document.createElement("div");
    listeningTextEl.id = "soulwhisper-text";
    listeningTextEl.innerText = "Ready";
    listeningTextEl.style.display = "none"; // Hide debug text, rely on HUD/Orb
    document.body.appendChild(listeningTextEl);
  }

  if (!document.getElementById("sw-result-overlay")) {
    resultsEl = document.createElement("div");
    resultsEl.id = "sw-result-overlay";
    resultsEl.setAttribute("data-open", "false");
    document.documentElement.appendChild(resultsEl);
  } else {
    resultsEl = document.getElementById("sw-result-overlay");
  }

  if (!document.getElementById("sw-accessibility-panel")) {
    const aPanel = document.createElement("div");
    aPanel.id = "sw-accessibility-panel";
    aPanel.setAttribute("data-open", "false");
    aPanel.innerHTML = `
      <div class="sw-a-panel-title">Accessibility Tools <span id="sw-close-a-panel" style="cursor:pointer; float:right;">✕</span></div>
      <div class="sw-a-tools-row">
        <button type="button" class="sw-a-btn" id="sw-btn-colorblind">Color Blind Mode</button>
        <button type="button" class="sw-a-btn" id="sw-btn-contrast">High Contrast Mode</button>
      </div>
      <div class="sw-a-tools-row">
        <button type="button" class="sw-a-btn" id="sw-btn-summary">Page Summary</button>
        <button type="button" class="sw-a-btn" id="sw-btn-headings">Headings</button>
      </div>
    `;
    // We append this panel inside the HUD if it exists, otherwise to document body.
    if (hudEl) {
      hudEl.appendChild(aPanel);
    } else {
      document.documentElement.appendChild(aPanel);
    }

    document.getElementById("sw-close-a-panel")?.addEventListener("click", () => {
      aPanel.style.display = "none";
      const swTools = document.getElementById("sw-tools");
      if (swTools) swTools.style.display = "block";
    });
    document.getElementById("sw-btn-colorblind")?.addEventListener("click", () => {
      if (typeof applyColorBlindMode === "function") applyColorBlindMode();
    });
    document.getElementById("sw-btn-contrast")?.addEventListener("click", () => {
      applyVisualMode("high_contrast");
    });
    document.getElementById("sw-btn-summary")?.addEventListener("click", () => {
      describePageOverview();
    });
    document.getElementById("sw-btn-headings")?.addEventListener("click", () => {
      listHeadingsForNavigation();
    });
  }

  if (!activationEl) {
    activationEl = document.createElement("div");
    activationEl.id = "sw-activation";
    activationEl.setAttribute("data-active", "false");
    document.documentElement.appendChild(activationEl);

    // Wave animation logic for activation setup
    activationEl.style.display = 'none';
  }

  // Inject Conversation Panel
  if (!document.getElementById("sw-conversation-panel")) {
    const convoPanel = document.createElement("div");
    convoPanel.id = "sw-conversation-panel";
    document.documentElement.appendChild(convoPanel);
  }

  if (!document.getElementById("sw-radial-container")) {
    const radialContainer = document.createElement("div");
    radialContainer.id = "sw-radial-container";
    radialContainer.innerHTML = `
      <div class="sw-radial-center" id="sw-close-radial">✕</div>
      <div class="sw-radial-items" id="sw-radial-items"></div>
      <div class="sw-radial-submenu" id="sw-radial-submenu"></div>
      <div id="sw-camera-preview">
        <video autoplay playsinline></video>
        <span class="label">Gesture Mode Active</span>
      </div>
    `;
    document.documentElement.appendChild(radialContainer);

    const gestureFeedback = document.createElement("div");
    gestureFeedback.id = "sw-gesture-feedback";
    gestureFeedback.textContent = "Gesture Detected: Scroll Down";
    document.documentElement.appendChild(gestureFeedback);

    if (typeof initRadialMenu === "function") {
      initRadialMenu();
    }
  }

  if (!document.getElementById("sw-global-actions")) {
    const container = document.createElement("div");
    container.id = "sw-global-actions";
    
    const chatBtn = document.createElement("button");
    chatBtn.id = "sw-chat-btn-global";
    chatBtn.innerHTML = `
      <svg viewBox="0 0 24 24" width="16" height="16" style="vertical-align: middle; margin-right: 4px;" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
        <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"></path>
      </svg>Chat Assistant`;
    chatBtn.onclick = () => {
      ensureChatUI();
      toggleChatPanel();
    };

    const micBtn = document.createElement("button");
    micBtn.id = "sw-mic-btn-global";
    micBtn.innerHTML = `
      <svg viewBox="0 0 24 24" width="16" height="16" style="vertical-align: middle; margin-right: 4px;">
        <path fill="currentColor" d="M12 14c1.66 0 3-1.34 3-3V5c0-1.66-1.34-3-3-3S9 3.34 9 5v6c0 1.66 1.34 3 3 3z"/>
        <path fill="currentColor" d="M17 11c0 2.76-2.24 5-5 5s-5-2.24-5-5H5c0 3.53 2.61 6.43 6 6.92V21h2v-3.08c3.39-.49 6-3.39 6-6.92h-2z"/>
      </svg>Mic`;
    micBtn.onclick = () => {
      AudioFeedback.resume();
      if (state.session === "active") {
        sleepSystem({ hard: false });
      } else {
        activateSession();
      }
    };

    const restartBtn = document.createElement("button");
    restartBtn.id = "sw-restart-btn-global";
    restartBtn.innerHTML = `
      <svg viewBox="0 0 24 24" width="16" height="16" style="vertical-align: middle; margin-right: 4px;" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
        <path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"></path>
        <path d="M3 3v5h5"></path>
      </svg>Restart Assistant`;
    restartBtn.onclick = restartAssistant;

    container.appendChild(micBtn);
    container.appendChild(chatBtn);
    container.appendChild(restartBtn);
    document.documentElement.appendChild(container);
  }
}

function toggleHud(open) {
  ensureUI();
  hudEl.setAttribute("data-open", open ? "true" : "false");
  if (open && commandInputEl) {
    // Move focus inside the widget for keyboard users
    requestAnimationFrame(() => {
      commandInputEl.focus();
      commandInputEl.select();
    });
  }
}

function openWidget(from = "keyboard") {
  ensureUI();
  toggleHud(true);
  if (from === "voice") {
    const lang = (settings.language || DEFAULTS.language || "en").toLowerCase();
    const msg =
      lang === "te"
        ? "Tools: page summary, headings, navigation helper, visual modes mariyu language."
        : lang === "hi"
          ? "Tools: page summary, headings, navigation helper, visual modes aur language."
          : "Tools: page summary, headings, navigation helper, visual modes, and language.";
    speak(msg);
  } else {
    const lang = (settings.language || DEFAULTS.language || "en").toLowerCase();
    const statusText =
      lang === "te"
        ? "Accessibility widget open. Command type cheyandi leka tool ni select cheyandi."
        : lang === "hi"
          ? "Accessibility widget khula hai. Command type karein ya koi tool chunein."
          : "Accessibility widget open. Type a command or choose a tool.";
    const spoken =
      lang === "te"
        ? "Accessibility widget open ayyindi."
        : lang === "hi"
          ? "Accessibility widget khul gaya hai."
          : "Accessibility widget open.";
    setStatus(statusText, { openHud: true });
    speak(spoken);
  }
}

function closeWidget() {
  ensureUI();
  toggleHud(false);
  toggleResults(false);

  if (window.speechSynthesis) {
    window.speechSynthesis.cancel();
  }
  isSummarizing = false;
  if (typeof stopPageSummary === 'function') {
    stopPageSummary();
  }

  const lang = (settings.language || DEFAULTS.language || "en").toLowerCase();
  const readyMsg = lang === "te" ? "Ready" : lang === "hi" ? "Tayyar" : "Ready";
  setStatus(readyMsg, { openHud: false });

  const msg =
    lang === "te"
      ? "Widget close chesanu."
      : lang === "hi"
        ? "Widget band kar diya gaya hai."
        : "Widget closed.";
  speak(msg);
}

// -------------------- VISUAL MODES & LANGUAGE CYCLE --------------------
function applyVisualMode(mode) {
  try {
    const html = document.documentElement;
    const normalized = mode || "none";
    if (normalized === "none") {
      html.removeAttribute("data-sw-visual");
      html.style.filter = "";
    } else {
      html.setAttribute("data-sw-visual", normalized);
      if (normalized === "invert") html.style.filter = "invert(1) hue-rotate(180deg)";
      else if (normalized === "high_contrast") html.style.filter = "contrast(1.5) saturate(1.2)";
      else if (normalized === "dim") html.style.filter = "brightness(0.6)";
      else if (normalized === "soft") html.style.filter = "saturate(0.6) sepia(0.2)";
    }
  } catch {
    // ignore
  }
}

let currentColorBlindMode = "none";
function applyColorBlindMode() {
  const modes = ["none", "protanopia", "deuteranopia", "tritanopia", "achromatopsia"];
  const idx = modes.indexOf(currentColorBlindMode);
  currentColorBlindMode = modes[(idx + 1) % modes.length];
  
  const html = document.documentElement;
  if (currentColorBlindMode === "none") {
    html.style.filter = "";
    setStatus("Color blind mode: Off", { openHud: true });
    speak("Color blind mode disabled");
  } else if (currentColorBlindMode === "protanopia") {
    html.style.filter = "hue-rotate(330deg) contrast(1.2)";
    setStatus("Protanopia mode", { openHud: true });
    speak("Protanopia mode enabled");
  } else if (currentColorBlindMode === "deuteranopia") {
    html.style.filter = "hue-rotate(90deg) contrast(1.2)";
    setStatus("Deuteranopia mode", { openHud: true });
    speak("Deuteranopia mode enabled");
  } else if (currentColorBlindMode === "tritanopia") {
    html.style.filter = "hue-rotate(180deg) contrast(1.2)";
    setStatus("Tritanopia mode", { openHud: true });
    speak("Tritanopia mode enabled");
  } else if (currentColorBlindMode === "achromatopsia") {
    html.style.filter = "grayscale(100%) contrast(1.2)";
    setStatus("Achromatopsia mode", { openHud: true });
    speak("Achromatopsia mode enabled");
  }
}

function cycleVisualMode() {
  const order = ["none", "invert", "high_contrast", "dim", "soft"];
  const current = settings.visualMode || DEFAULTS.visualMode || "none";
  const idx = order.indexOf(current);
  const next = order[(idx + 1 + order.length) % order.length];
  settings.visualMode = next;
  saveSettings({ visualMode: next });
  applyVisualMode(next);

  let label = "normal";
  if (next === "invert") label = "inverted colors";
  else if (next === "high_contrast") label = "high contrast";
  else if (next === "dim") label = "reduced brightness";
  else if (next === "soft") label = "low saturation soft colors";

  const lang = (settings.language || DEFAULTS.language || "en").toLowerCase();
  const spoken =
    lang === "te"
      ? `Visual mode ${label} ki set chesanu.`
      : lang === "hi"
        ? `Visual mode ${label} par set kar diya hai.`
        : `Visual mode set to ${label}.`;
  setStatus(`Visual mode: ${label}.`, { openHud: true });
  speak(spoken, { slow: true });
}

function cycleLanguage() {
  const langs = ["en", "te", "hi"];
  const currentLang = (settings.language || DEFAULTS.language || "en").toLowerCase();
  const nextIndex = (langs.indexOf(currentLang) + 1) % langs.length;
  const nextLang = langs[nextIndex];

  settings.language = nextLang;
  saveSettings({ language: nextLang });

  const langLabel = nextLang === "te" ? "Telugu" : nextLang === "hi" ? "Hindi" : "English";

  setStatus(`Language: ${langLabel}.`, { openHud: true });
  const spoken =
    nextLang === "te"
      ? "Language ni Telugu ki marchanu."
      : nextLang === "hi"
        ? "Language ko Hindi par set kar diya hai."
        : "Language set to English.";
  speak(spoken, { slow: true });

  // Restart recognition to pick up new language
  if (settings.enabled) {
    stopRecognition();
    setTimeout(() => startRecognition(), 100);
  }
}

function getChatSystemPrompt() {
  const pageTitle = (document.title || "").trim().slice(0, 120) || "this page";
  const host = location.hostname || "the web";
  return (
    "You are SoulWhisper, a warm, natural assistant helping someone browse the web. " +
    "Talk like a real person—friendly, concise, no robotic bullet lists unless they ask. " +
    'The user is on "' + pageTitle + '" (' + host + "). " +
    "You can answer questions and give advice. If they want to click or navigate on the page, " +
    'suggest voice commands like "click [link name]" or use the mic—you cannot click from chat alone.'
  );
}

async function callGroqChat(messages) {
  if (!GROQ_API_KEY) {
    return "I'm not connected right now. Please try again in a moment.";
  }

  const trimmed = (messages || []).slice(-14);
  try {
    const response = await fetch(GROQ_CHAT_URL, {
      method: "POST",
      headers: {
        Authorization: "Bearer " + GROQ_API_KEY,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        messages: [{ role: "system", content: getChatSystemPrompt() }, ...trimmed],
        model: "llama-3.3-70b-versatile",
        temperature: 0.85,
        max_tokens: 512,
      }),
    });

    if (!response.ok) {
      console.error("Groq chat failed:", response.status, response.statusText);
      return "I'm having a little trouble thinking right now—mind trying again?";
    }

    const data = await response.json();
    return data.choices?.[0]?.message?.content?.trim() || "I didn't catch that. What would you like to know?";
  } catch (err) {
    console.error("Groq Chat Error:", err);
    return "Something went wrong on my end. Give it another shot?";
  }
}

function getResponseLanguageInstruction() {
  const lang = (settings.language || DEFAULTS.language || "en").toLowerCase();
  if (lang === "te") return " Respond in Telugu (natural spoken style).";
  if (lang === "hi") return " Respond in Hindi (natural spoken style).";
  return " Respond in English.";
}

function collectPageNavContext() {
  const targets = getTargets();
  const links = [...new Set(
    targets
      .map((t) => (t.label || "").trim())
      .filter((l) => l.length > 1 && l.length < 80)
  )].slice(0, 45);
  const headings = [...new Set(
    Array.from(document.querySelectorAll("h1, h2, h3"))
      .map((el) => (el.innerText || "").trim())
      .filter((t) => t.length > 2 && t.length < 100)
  )].slice(0, 18);
  return {
    url: location.href,
    title: (document.title || "").trim(),
    hostname: location.hostname || "",
    links,
    headings,
  };
}

function getLastNavAgentReason() {
  return document.querySelector("#sw-nav-ui #sw-status")?.textContent?.trim() || "";
}

function fallbackNavigationFailureMessage(failureKind, target) {
  const label = target ? `"${target}"` : "that";
  if (failureKind === "click_failed") {
    return `I found ${label} on this page but couldn't open it—it might be hidden or blocked.`;
  }
  if (failureKind === "agent_stuck" || failureKind === "max_depth") {
    return `I couldn't finish getting to ${label}. It may not be on this site, or it might be under a different menu name.`;
  }
  return `I couldn't find ${label} on this page. It might not exist here, or it could be named something else—check the main menu links.`;
}

function getNavigationFailureSystemPrompt() {
  return (
    "You are SoulWhisper. The user tried to navigate on the current website and it failed." +
    getResponseLanguageInstruction() +
    " In 2–4 short, warm sentences (like a helpful friend, not a robot): explain why it likely failed; " +
    "say whether that page or feature probably exists on this site (use the link/heading list); " +
    "suggest 1–2 concrete next steps (e.g. try a related link name, rephrase, scroll, or use the mic). " +
    "Do not claim you succeeded. No bullet lists unless truly needed. Mention similar on-page links by name if relevant."
  );
}

async function explainNavigationFailure({
  userRequest = "",
  target = "",
  intent = "navigate",
  failureKind = "not_found",
  technicalDetail = "",
} = {}) {
  const ctx = collectPageNavContext();
  const detail = technicalDetail || getLastNavAgentReason();
  const payload = {
    userRequest,
    target,
    intent,
    failureKind,
    technicalDetail: detail,
    page: ctx,
  };

  if (!GROQ_API_KEY) {
    return fallbackNavigationFailureMessage(failureKind, target);
  }

  try {
    const response = await fetch(GROQ_CHAT_URL, {
      method: "POST",
      headers: {
        Authorization: "Bearer " + GROQ_API_KEY,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        messages: [
          { role: "system", content: getNavigationFailureSystemPrompt() },
          {
            role: "user",
            content: "Navigation failed. Context (JSON):\n" + JSON.stringify(payload),
          },
        ],
        model: "llama-3.3-70b-versatile",
        temperature: 0.75,
        max_tokens: 300,
      }),
    });

    if (!response.ok) {
      return fallbackNavigationFailureMessage(failureKind, target);
    }

    const data = await response.json();
    return (
      data.choices?.[0]?.message?.content?.trim() ||
      fallbackNavigationFailureMessage(failureKind, target)
    );
  } catch (err) {
    console.error("Navigation failure explanation error:", err);
    return fallbackNavigationFailureMessage(failureKind, target);
  }
}

async function reportNavigationFailure({
  userRequest = "",
  target = "",
  intent = "navigate",
  failureKind = "not_found",
  technicalDetail = "",
  openHud = true,
} = {}) {
  setOrbState("active");
  const hint = target
    ? `Couldn't get to "${target}"…`
    : "That navigation didn't work…";
  setStatus(hint, { openHud, minimal: true });

  const explanation = await explainNavigationFailure({
    userRequest,
    target,
    intent,
    failureKind,
    technicalDetail,
  });

  const statusText =
    explanation.length > 140 ? explanation.slice(0, 137) + "…" : explanation;
  setStatus(statusText, { openHud, minimal: false });
  speak(explanation);
  return explanation;
}

function ensureChatUI() {
  if (document.getElementById("sw-chat-panel")) return;

  const panel = document.createElement("div");
  panel.id = "sw-chat-panel";
  panel.setAttribute("data-open", "false");
  panel.innerHTML = `
    <div class="sw-chat-header">
      <div class="sw-chat-title">SoulWhisper Assistant</div>
      <div class="sw-chat-close">✕</div>
    </div>
    <div class="sw-chat-messages" id="sw-chat-messages">
      <div class="sw-chat-bubble assistant">Hey! I'm SoulWhisper. Ask me anything about this page—or use the mic if you want me to click or scroll for you.</div>
    </div>
    <div class="sw-chat-input-area">
      <input type="text" class="sw-chat-input" id="sw-chat-input" placeholder="Type your message..." autocomplete="off" />
      <button class="sw-chat-send" id="sw-chat-send">➤</button>
    </div>
  `;
  document.documentElement.appendChild(panel);

  const closeBtn = panel.querySelector(".sw-chat-close");
  const input = panel.querySelector("#sw-chat-input");
  const sendBtn = panel.querySelector("#sw-chat-send");

  closeBtn.onclick = () => toggleChatPanel(false);

  chatHistory = [
    {
      role: "assistant",
      content:
        "Hey! I'm SoulWhisper. Ask me anything about this page—or use the mic if you want me to click or scroll for you.",
    },
  ];

  const performSubmit = async () => {
    const text = input.value.trim();
    if (!text) return;

    appendChatMessage("user", text);
    input.value = "";
    input.disabled = true;
    sendBtn.disabled = true;
    resetSessionTimer();

    chatHistory.push({ role: "user", content: text });
    const thinkingId = appendChatMessage("assistant", "…");

    const reply = await callGroqChat(chatHistory);
    chatHistory.push({ role: "assistant", content: reply });

    const thinkingBubble = document.getElementById(thinkingId);
    if (thinkingBubble) {
      thinkingBubble.textContent = reply;
    }

    input.disabled = false;
    sendBtn.disabled = false;
    input.focus();
  };

  sendBtn.onclick = performSubmit;
  input.onkeydown = (e) => {
    if (e.key === "Enter") performSubmit();
  };
}

function toggleChatPanel(force) {
  const panel = document.getElementById("sw-chat-panel");
  if (!panel) return;
  const isOpen = force !== undefined ? force : panel.getAttribute("data-open") === "false";
  panel.setAttribute("data-open", isOpen ? "true" : "false");
  if (isOpen) {
    resetSessionTimer();
    panel.querySelector("#sw-chat-input").focus();
  }
}

function appendChatMessage(role, text) {
  const container = document.getElementById("sw-chat-messages");
  if (!container) return;
  
  const bubble = document.createElement("div");
  const id = "msg-" + Date.now();
  bubble.id = id;
  bubble.className = `sw-chat-bubble ${role}`;
  bubble.textContent = text;
  container.appendChild(bubble);
  
  // Auto-scroll
  container.scrollTop = container.scrollHeight;
  return id;
}

// -------------------- PAGE STRUCTURE (SUMMARY & HEADINGS) --------------------
function describePageOverview() {
  isSummarizing = true;
  try {
    const isHome = location.pathname === "/" || location.pathname.endsWith("index.html");
    const title = (document.title || "").split("|")[0].split("-")[0].trim();
    const metaDesc = document.querySelector('meta[name="description"]')?.content ||
      document.querySelector('meta[property="og:description"]')?.content || "";

    const h1 = document.querySelector("h1")?.innerText?.trim() || "";
    const mainSections = Array.from(document.querySelectorAll("h2, h3"))
      .map(el => (el.innerText || "").trim())
      .filter(t => t.length > 3 && t.length < 60)
      .slice(0, 4);

    const inputs = getFormFields();
    const inputLabels = inputs.map(f => f.label).slice(0, 5);
    const hasForm = inputs.length > 0;

    const lang = (settings.language || DEFAULTS.language || "en").toLowerCase();

    let about = title;
    if (h1 && h1.toLowerCase() !== title.toLowerCase()) {
      about = h1;
    }

    let description = "";
    if (lang === "te") {
      if (isHome) {
        description = "Ee website mukhya udeshyam mariyu vivaralu ikada unnayi.";
      } else {
        description = `Ee page ${about || "vishayam"} gurinchi vivaristhundi.`;
      }
      if (metaDesc) description += " " + (metaDesc.length > 120 ? metaDesc.slice(0, 120) + "..." : metaDesc);
      if (mainSections.length) {
        description += ` Indulo mukhyamaina vibhagalu: ${mainSections.join(", ")}.`;
      }
      if (hasForm) {
        description += ` Ee page lo ${inputLabels.join(", ")} lanti fields unna form undi. Miru deenni fill cheyavachhu.`;
      }
    } else if (lang === "hi") {
      if (isHome) {
        description = "Yeh is website ka mukhy prishth hai.";
      } else {
        description = `Yeh page ${about || "is vishay"} ki jaankari deta hai.`;
      }
      if (metaDesc) description += " " + (metaDesc.length > 120 ? metaDesc.slice(0, 120) + "..." : metaDesc);
      if (mainSections.length) {
        description += ` Ismein mukhyatah ${mainSections.join(", ")} ke baare mein bataya gaya hai.`;
      }
      if (hasForm) {
        description += ` Is page par ek form hai jismein ${inputLabels.join(", ")} jaise fields hain.`;
      }
    } else {
      if (isHome) {
        description = `Welcome to ${about || "this website"}. This is the home page.`;
      } else {
        description = `This page is about ${about || "the current section"}.`;
      }
      if (metaDesc) {
        description += " " + (metaDesc.length > 150 ? metaDesc.slice(0, 150) + "..." : metaDesc);
      }
      if (mainSections.length) {
        description += ` Key sections include ${mainSections.slice(0, -1).join(", ")}${mainSections.length > 1 ? " and " + mainSections[mainSections.length - 1] : mainSections[0]}.`;
      }
      if (hasForm) {
        description += ` There is a form on this page with fields such as ${inputLabels.join(", ")}. You can fill these using voice commands.`;
      }
    }

    setStatus(description, { openHud: true });
    speak(description);
  } catch {
    const lang = (settings.language || DEFAULTS.language || "en").toLowerCase();
    const msg =
      lang === "te"
        ? "Ee page ni analyze cheyaleka potunnanu."
        : lang === "hi"
          ? "Main is page ka vishleshan nahi kar paaya."
          : "I could not analyze this page.";
    setStatus(msg, { openHud: true });
    speak(msg);
  }
}

function getHeadingsList() {
  try {
    return Array.from(document.querySelectorAll("h1, h2, h3, h4, h5, h6")).map((el, idx) => {
      const level = parseInt(el.tagName.slice(1), 10) || 1;
      const text = (el.innerText || el.textContent || "").trim() || `Heading ${idx + 1}`;
      return { el, level, text, index: idx + 1 };
    });
  } catch {
    return [];
  }
}

function listHeadingsForNavigation() {
  const list = getHeadingsList();
  if (!list.length) {
    const lang = (settings.language || DEFAULTS.language || "en").toLowerCase();
    const msg =
      lang === "te"
        ? "Ee page lo headings kanipinchaledu."
        : lang === "hi"
          ? "Is page par koi headings nahi mili."
          : "No headings found on this page.";
    setStatus(msg, { openHud: true });
    speak(msg);
    return;
  }
  ensureUI();
  toggleResults(true);
  resultsEl.innerHTML = "";
  list.slice(0, 12).forEach((h) => {
    const div = document.createElement("div");
    div.className = "sw-result";
    div.innerHTML = `<div class="sw-label">#${h.index} (H${h.level}) ${escapeHtml(h.text)}</div>`;
    div.addEventListener("click", () => goToHeadingIndex(h.index));
    resultsEl.appendChild(div);
  });
  const lang = (settings.language || DEFAULTS.language || "en").toLowerCase();
  const texts = list.slice(0, 6).map((h) => h.text).filter(Boolean);
  const spoken =
    lang === "te"
      ? texts.join(". ") || "Headings unnayi kani chala unnayi."
      : lang === "hi"
        ? texts.join(". ") || "Headings hain lekin bahut zyaada hain."
        : texts.join(". ") || "There are headings, but too many to read.";
  setStatus("Headings listed.", { openHud: true });
  speak(spoken, { slow: true });
}

function goToHeadingIndex(n) {
  const list = getHeadingsList();
  const item = list.find((h) => h.index === n);
  if (!item) {
    const lang = (settings.language || DEFAULTS.language || "en").toLowerCase();
    const msg =
      lang === "te"
        ? `Heading ${n} kanipinchaledu.`
        : lang === "hi"
          ? `Heading ${n} nahi mili.`
          : `Heading ${n} not found.`;
    setStatus(msg, { openHud: true });
    speak(msg);
    return;
  }
  try {
    item.el.scrollIntoView({ behavior: "smooth", block: "center" });
    window.soulWhisper.executor.highlight(item.el, 1200);
    if (typeof item.el.focus === "function") item.el.focus();
  } catch {
    // ignore
  }
  const lang = (settings.language || DEFAULTS.language || "en").toLowerCase();
  const msg =
    lang === "te"
      ? item.text
      : lang === "hi"
        ? item.text
        : `Heading: ${item.text}.`;
  setStatus(msg, { openHud: true });
  speak(msg, { slow: true });
}

function setOrbState(s) {
  ensureUI();
  // Map internal states to visual CSS states
  // internal: idle, active, processing, navigating, sleeping
  // css: idle, listening, processing (thinking), navigating, sleeping
  let visualState = "idle";
  if (s === "active") visualState = "listening";
  else if (s === "processing" || s === "thinking") visualState = "processing";
  else if (s === "navigating") visualState = "navigating";
  else if (s === "sleeping" || s === "stopped") visualState = "sleeping";
  else visualState = "idle";

  orbEl.setAttribute("data-state", visualState);
  chipEl && (chipEl.textContent = s);
}

function setStatus(text, { openHud = true, minimal = true, isInterim = false } = {}) {
  ensureUI();
  if (openHud) toggleHud(true);
  if (statusEl) statusEl.textContent = text;
  if (minimal && listeningTextEl) listeningTextEl.innerText = text;

  if (!isInterim && typeof window.soulWhisper.logActivity === "function" && text) {
    const ignoreList = ["Listening.", "Ready", "Settings updated.", "Headings listed.", "Continuing navigation…", "Gesture Mode Active", "Gesture Mode Disabled"];
    if (!ignoreList.includes(text) && !text.startsWith("Say '")) {
      window.soulWhisper.logActivity(text, "assistant");
    }
  }
}

function showHelp() {
  setStatus("Say: wake word → 'click <label>', 'scroll down', 'go back', 'repeat', 'deep search <label>', 'sleep'", { openHud: true });
  toggleResults(false);
}

function toggleResults(open) {
  ensureUI();
  resultsEl.setAttribute("data-open", open ? "true" : "false");
  if (!open) resultsEl.innerHTML = "";
}

function renderResults(matches, onPick) {
  ensureUI();
  if (resultsEl) {
    resultsEl.innerHTML = "";
    resultsEl.setAttribute("data-open", "true");

    // Create title
    const title = document.createElement("div");
    title.className = "sw-result-title";
    title.innerHTML = "Multiple items found. <br>Select one (1-6):";
    resultsEl.appendChild(title);

    matches.slice(0, 6).forEach((m, idx) => {
      const div = document.createElement("div");
      div.className = "sw-result-item";
      div.innerHTML = `<span class="sw-result-number">${idx + 1}</span> <span class="sw-result-text">${escapeHtml(m.label || "item")}</span>`;
      div.addEventListener("click", () => {
        toggleResults(false);
        onPick(idx);
      });
      resultsEl.appendChild(div);

      // Highlight corresponding element if possible
      try {
        if (window.soulWhisper && window.soulWhisper.executor && m.el) {
          window.soulWhisper.executor.highlight(m.el, 5000);
        }
      } catch (e) { }
    });
  }
}

function escapeHtml(s) {
  return String(s || "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#039;" }[c]));
}

// -------------------- STATE MACHINE --------------------
let recognition;
let lastFinalText = "";
let interactionLock = false; // Prevents competing inputs
let recognitionRestarting = false; // Prevents multiple rapid restarts

const state = {
  system: "stopped", // stopped | running
  session: "idle", // idle | active
  mode: "normal", // normal | deep_search
  deepDepth: 0,
  awaitingChoice: null, // { matches, onPick }
  lastCommand: null, // { raw, parsed }
  sessionTimer: null,
  cancelToken: 0,
  lastActivationAt: 0,
};

// Global helper to execute an action with a cooldown
function withInteractionLock(actionFn, timeout = 1200) {
  if (interactionLock) return false;
  interactionLock = true;
  try {
    const result = actionFn();
    // If it returns a promise, wait for it
    if (result instanceof Promise) {
      result.finally(() => {
        setTimeout(() => { interactionLock = false; }, timeout);
      });
      return true;
    }
  } catch (e) {
    console.error("Action error:", e);
  }
  setTimeout(() => { interactionLock = false; }, timeout);
  return true;
}

// Central interaction controller
function processInput(source, actionFn) {
  if (interactionLock) {
    console.log(`[Interaction Controller] Input from ${source} ignored due to interaction lock.`);
    return false;
  }
  return withInteractionLock(actionFn, 1200);
}

// key in settings object to remember if cinematic intro already shown
const INTRO_FLAG_KEY = "introSeen";

function generateEnergyLines() {
  const container = activationEl.querySelector("#sw-energy-container");
  if (!container) return;
  container.innerHTML = "";
  // Create 12 random energy lines
  for (let i = 0; i < 12; i++) {
    const line = document.createElement("div");
    line.className = "sw-energy-line";
    line.style.top = Math.random() * 100 + "%";
    line.style.opacity = Math.random() * 0.3 + 0.1;
    line.style.transform = `scaleX(${Math.random() * 0.5 + 0.5})`;
    // Stagger animations manually if needed, or rely on CSS loops
    // Here we'll just place them. CSS animation could move them.
    // Let's animate them simply via JS for this one-shot
    const duration = 2000 + Math.random() * 3000;
    line.style.transition = `transform ${duration}ms linear, opacity ${duration}ms ease`;

    // Animate immediately
    requestAnimationFrame(() => {
      line.style.transform = `translateX(${Math.random() > 0.5 ? 100 : -100}%) scaleX(2)`;
      line.style.opacity = "0";
    });

    container.appendChild(line);
  }
}

function playActivationCinematicOnce() {
  try {
    // skip entirely for reduced motion users
    if (window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      return;
    }
  } catch {
    // ignore
  }
  ensureUI();
  if (!activationEl) return;

  // Re-generate lines
  generateEnergyLines();

  activationEl.setAttribute("data-active", "true");

  // Sequence:
  // 0s: Fade in (CSS)
  // 1.5s: "SoulWhisper activated"
  // 4.5s: Fade out

  setTimeout(() => {
    const lang = (settings.language || DEFAULTS.language || "en").toLowerCase();
    const msg =
      lang === "te"
        ? "SoulWhisper activate ayyindi. Vinutunnanu."
        : lang === "hi"
          ? "SoulWhisper chalu ho gaya hai. Sun raha hoon."
          : "SoulWhisper activated. Listening.";
    speak(msg);
  }, 1200);

  setTimeout(() => {
    if (activationEl) activationEl.setAttribute("data-active", "false");
  }, 5000);
}

const HIER = {
  MAX_DEPTH: 6,
  CATEGORY_WORDS: [
    "syllabus",
    "regulation",
    "regulations",
    "curriculum",
    "course",
    "courses",
    "semester",
    "coe",
    "examination",
    "examinations",
    "academics",
    "academic",
  ],
  STOPWORDS: new Set([
    "the", "a", "an", "to", "for", "of", "and", "or", "in", "on", "at", "with", "from",
    "open", "go", "navigate", "click", "show", "find", "search", "please",
  ]),
};

function tokenize(s) {
  return String(s || "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .split(/\s+/g)
    .map((t) => t.trim())
    .filter(Boolean);
}

function extractHierarchyQuery(rawTarget) {
  const tokens = tokenize(rawTarget).filter((t) => !HIER.STOPWORDS.has(t));
  const categoryTokens = tokens.filter((t) => HIER.CATEGORY_WORDS.includes(t));

  // Heuristic: department/branch often looks like 2-6 letters (csbs, cse, ece, it)
  const branchish = tokens.filter((t) => /^[a-z]{2,6}$/.test(t) && !HIER.CATEGORY_WORDS.includes(t));
  const filterTokens = branchish.length ? branchish : tokens.filter((t) => !HIER.CATEGORY_WORDS.includes(t));

  return {
    tokens,
    categoryTokens: Array.from(new Set(categoryTokens)),
    filterTokens: Array.from(new Set(filterTokens)),
  };
}

function isHierarchicalCandidate(rawTarget) {
  const { categoryTokens, filterTokens } = extractHierarchyQuery(rawTarget);
  // A "deeply nested" intent usually has a content category + a qualifier
  return categoryTokens.length >= 1 && filterTokens.length >= 1;
}

function pageHasAnyToken(tokenList) {
  if (!tokenList || tokenList.length === 0) return false;
  const pageText = (document.body?.innerText || "").toLowerCase();
  return tokenList.some((t) => pageText.includes(t));
}

async function waitForPageReady() {
  if (document.readyState === "complete") return;
  await new Promise((resolve) => window.addEventListener("load", resolve, { once: true }));
}

function disambiguateAndPick(matches, prompt, onPickIdx) {
  setStatus(prompt, { openHud: true });
  renderResults(matches, (idx) => onPickIdx(idx));
  state.awaitingChoice = {
    matches,
    onPick: (idx) => onPickIdx(idx),
  };
  const lang = (settings.language || DEFAULTS.language || "en").toLowerCase();
  const msg =
    lang === "te"
      ? "Chala options dorikayi. Okati, rendu lanti number cheppandi."
      : lang === "hi"
        ? "Kai options mile hain. Ek, do jaise number bolen."
        : "I found multiple options. Say one, two, or another number.";
  speak(msg);
}

async function startHierarchicalNav(rawTarget) {
  const { categoryTokens, filterTokens, tokens } = extractHierarchyQuery(rawTarget);
  const plan = {
    active: true,
    startedAt: Date.now(),
    startUrl: location.href,
    depth: 0,
    maxDepth: HIER.MAX_DEPTH,
    categoryTokens,
    filterTokens,
    originalTokens: tokens,
    stage: "seek_category", // seek_category | filter_branch | done
    lastStepLabel: null,
  };
  await navSet(plan);
  state.mode = "hier_nav";
  activateSession();
  resetSessionTimer();
  const lang = (settings.language || DEFAULTS.language || "en").toLowerCase();
  const targetText = categoryTokens.join(" ");
  const statusText =
    lang === "te"
      ? `Step-by-step ga ${targetText} daggara ki teesukeltunnanu…`
      : lang === "hi"
        ? `${targetText} tak step-by-step le jaa raha hoon…`
        : `Navigating step-by-step to ${targetText}…`;
  const spoken =
    lang === "te"
      ? `${targetText} daggara ki step-by-step navigate chesthunnanu.`
      : lang === "hi"
        ? `${targetText} tak step-by-step navigate kar raha hoon.`
        : `Navigating step by step to ${targetText}.`;
  setStatus(statusText, { openHud: true });
  if (categoryTokens.length) {
    speak(spoken);
  }
  return continueHierarchicalNav();
}

async function continueHierarchicalNav() {
  const plan = await navGet();
  if (!plan?.active) return false;

  // safety: max depth
  if (plan.depth >= (plan.maxDepth || HIER.MAX_DEPTH)) {
    await navClear();
    const hierTarget = [...(plan.categoryTokens || []), ...(plan.filterTokens || [])].join(" ").trim();
    await reportNavigationFailure({
      userRequest: hierTarget,
      target: hierTarget,
      intent: "hierarchical_nav",
      failureKind: "max_depth",
      technicalDetail: "Reached maximum navigation depth without finding the target.",
    });
    return false;
  }

  // 1. Index Page
  const allTargets = getTargets();

  // 2. Identify Current State (Phase 1 vs Phase 2)
  const categoryTerms = plan.categoryTokens || [];
  const filterTerms = plan.filterTokens || [];

  const pageText = (document.body?.innerText || "").toLowerCase();
  const url = location.href.toLowerCase();
  const title = (document.title || "").toLowerCase();

  // Heuristic: Are we "in" the category section?
  // e.g. URL has "syllabus", title has "curriculum", or we see "Regulation 2021" big header
  const categoryKeywords = [...categoryTerms, "regulation", "curriculum", "academic", "examination"];
  const inCategorySection = categoryKeywords.some(w => url.includes(w) || title.includes(w));

  // Plan Upgrade: If we found the category, switch phase
  if (plan.stage === "seek_category" && inCategorySection) {
    plan.stage = "filter_branch"; // Switch to looking for "CSBS", "7th"
    await navSet(plan);
  }

  // 3. Define Goal for this step
  let queryTerms = [];
  let broadFallbacks = [];

  if (plan.stage === "seek_category") {
    // Goal: Find "Syllabus", "Curriculum", etc.
    queryTerms = categoryTerms;
    // Fallbacks: If exact category not found, look for "Academics", "Student Corner", "Departments"
    broadFallbacks = ["academics", "academic", "departments", "student corner", "examinations", "coe", "courses", "programmes"];
  } else {
    // Goal: Find "CSBS", "7th", "Computer Science"
    queryTerms = filterTerms;
    // Fallback: none, Phase 2 is specific.
  }

  const query = queryTerms.join(" ").trim();
  if (!query && plan.stage === "filter_branch") {
    // We arrived at category but have no filters? Done.
    await navClear();
    setStatus(`Arrived at ${plan.categoryTokens.join(" ")}.`, { openHud: true });
    const lang = (settings.language || DEFAULTS.language || "en").toLowerCase();
    const spoken =
      lang === "te"
        ? "Ikada konni samachaaram dorikindi."
        : lang === "hi"
          ? "Yahaan kuch jaankari mil gayi hai."
          : "Here is what I found.";
    speak(spoken);
    return true;
  }

  // 4. FIND MATCHES (Prioritize Nav Elements)
  // Filter targets to prioritized navigation links if possible
  const navTargets = allTargets.filter(t => t.isNav || window.soulWhisper.executor.isNavCandidate(t.el));

  // Try primary query
  let match = window.soulWhisper.matcher.bestMatch(query, navTargets.length ? navTargets : allTargets, {
    minScore: 0.35,
    exactFirst: true
  });

  // If no match in Phase 1, try broad fallbacks
  if (!match.best && plan.stage === "seek_category") {
    for (const fb of broadFallbacks) {
      match = window.soulWhisper.matcher.bestMatch(fb, navTargets, { minScore: 0.4 });
      if (match.best) {
        setStatus(`Navigating to ${match.best.label} to find ${query}...`, { openHud: true });
        break;
      }
    }
  }

  // 5. EXECUTE or FAIL
  if (!match.best) {
    await navClear();
    const targetName = plan.stage === "seek_category" ? categoryTerms.join(" ") : filterTerms.join(" ");
    await reportNavigationFailure({
      userRequest: targetName,
      target: targetName,
      intent: "hierarchical_nav",
      failureKind: "not_found",
      technicalDetail: `No link on this page for stage "${plan.stage}".`,
    });
    return false;
  }

  const chosen = match.best;

  // Feedback
  toggleResults(false);
  state.awaitingChoice = null;
  window.soulWhisper.executor.highlight(chosen.el, 1100);
  setOrbState("navigating");

  const ok = window.soulWhisper.executor.performAction(chosen, "click");
  setOrbState("processing"); // loading state

  if (!ok) {
    await navClear();
    await reportNavigationFailure({
      userRequest: chosen.label || "",
      target: chosen.label || "",
      intent: "hierarchical_nav",
      failureKind: "click_failed",
      technicalDetail: "Matched element found but click action failed.",
    });
    return false;
  }

  // Next Step Prep
  const nextDepth = plan.depth + 1;
  const nextPlan = { ...plan, depth: nextDepth, lastStepLabel: chosen.label };
  await navSet(nextPlan);

  const lang = (settings.language || DEFAULTS.language || "en").toLowerCase();
  const spoken =
    lang === "te"
      ? `${chosen.label || "item"} meeda click chesthunnanu.`
      : lang === "hi"
        ? `${chosen.label || "item"} par click kar raha hoon.`
        : `Clicking ${chosen.label}.`;
  speak(spoken);
  setStatus(`Step ${nextDepth}: ${chosen.label}`, { openHud: false, minimal: true });

  // Wait for load (handled by boot check, but if SPA, recurse)
  setTimeout(() => continueHierarchicalNav(), 1500);
  return true;
}

function resetSessionTimer() {
  if (state.sessionTimer) clearTimeout(state.sessionTimer);
  state.sessionTimer = setTimeout(() => {
    // timeout ends session but keeps listening for wake word
    state.session = "idle";
    state.mode = "normal";
    state.deepDepth = 0;
    state.awaitingChoice = null;
    setOrbState("listening");
    const ww = window.soulWhisper.nlp.getWakeWord(settings);
    const lang = (settings.language || DEFAULTS.language || "en").toLowerCase();
    const statusText =
      lang === "te"
        ? `Inactivity valla session close ayyindi. Malli nannu pilavadaniki '${ww}' ani cheppandi.`
        : lang === "hi"
          ? `Inactivity ki wajah se session samaapt ho gaya. Dubara bulaane ke liye '${ww}' bolen.`
          : `Say '${ww}' to wake me`;
    const spoken =
      lang === "te"
        ? `Inactivity valla session close ayyindi. Malli nannu pilavadaniki '${ww}' ani cheppandi.`
        : lang === "hi"
          ? `Inactivity ki wajah se session samaapt ho gaya. Dubara bulaane ke liye '${ww}' bolen.`
          : `Session ended due to inactivity. Say ${ww} to wake me again.`;
    setStatus(statusText, { openHud: false, minimal: true });
    speak(spoken);
    toggleResults(false);
    sessionSet({
      active: false,
      lastActivity: Date.now(),
    });
    // Aggressively restart recognition to clear browser throttling/hanging after long silence
    if (settings.enabled) {
      safeRestartRecognition({ immediate: true });
    }
  }, Math.max(settings.sessionTimeoutMs || 15000, 5000));
}
window.soulWhisper.resetSessionTimer = resetSessionTimer;

function activateSession(options = {}) {
  const force = options.force || false;
  const alreadyActive = state.session === "active";
  
  if (alreadyActive && !force) {
    resetSessionTimer();
    return;
  }

  // 1. Instant UI Feedback (Top Priority)
  const lang = (settings.language || DEFAULTS.language || "en").toLowerCase();
  const msg = lang === "te" ? "Vinutunnanu..." : lang === "hi" ? "Sun raha hoon..." : "Listening...";
  
  setStatus(msg, { openHud: true, minimal: true });
  setOrbState("active");
  AudioFeedback.playStart();

  const now = Date.now();
  state.session = "active";
  state.lastActivationAt = now;
  resetSessionTimer();
  
  ensureUI();

  // Premium intro logic (migrated from duplicate function)
  if (activationEl && !window.soulWhisper.introPlayed) {
    window.soulWhisper.introPlayed = true;
    activationEl.innerHTML = '';
    activationEl.style.display = 'flex';
    // ... rest of SVG logic ...
    const container = document.createElement('div');
    container.className = 'sw-premium-intro';
    const svgNS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(svgNS, 'svg');
    svg.setAttribute('class', 'wave-svg');
    svg.setAttribute('viewBox', '0 0 800 200');
    svg.setAttribute('preserveAspectRatio', 'xMidYMid meet');
    const defs = document.createElementNS(svgNS, 'defs');
    const linearGradient = document.createElementNS(svgNS, 'linearGradient');
    linearGradient.setAttribute('id', 'waveGradient');
    linearGradient.setAttribute('x1', '0%');
    linearGradient.setAttribute('y1', '0%');
    linearGradient.setAttribute('x2', '100%');
    linearGradient.setAttribute('y2', '0%');
    const stop1 = document.createElementNS(svgNS, 'stop');
    stop1.setAttribute('offset', '0%');
    stop1.setAttribute('stop-color', '#4f9cff');
    stop1.setAttribute('stop-opacity', '0.8');
    const stop2 = document.createElementNS(svgNS, 'stop');
    stop2.setAttribute('offset', '100%');
    stop2.setAttribute('stop-color', '#a5d8ff');
    stop2.setAttribute('stop-opacity', '1');
    linearGradient.appendChild(stop1);
    linearGradient.appendChild(stop2);
    defs.appendChild(linearGradient);
    svg.appendChild(defs);
    const path = document.createElementNS(svgNS, 'path');
    path.setAttribute('class', 'wave-path');
    path.setAttribute('d', 'M0,100 C50,30 150,170 200,100 C250,30 350,170 400,100 C450,30 550,170 600,100 C650,30 750,170 800,100');
    svg.appendChild(path);
    container.appendChild(svg);
    const textDiv = document.createElement('div');
    textDiv.className = 'sw-final-text';
    textDiv.textContent = 'SoulWhisper';
    container.appendChild(textDiv);
    activationEl.appendChild(container);
    void activationEl.offsetWidth;
    activationEl.classList.remove('fade-out');
    activationEl.setAttribute("data-active", "false");
    setTimeout(() => {
      activationEl.classList.add('fade-out');
      setTimeout(() => {
        activationEl.setAttribute('data-active', 'false');
        activationEl.style.display = 'none';
        activationEl.innerHTML = '';
      }, 500);
    }, 2600);
  } else {
    announceListeningState(true);
  }

  if (typeof window.soulWhisper.logActivity === "function") {
    window.soulWhisper.logActivity("Assistant Activated", "system");
  }
}

function sleepSystem({ hard = false } = {}) {
  const wasActive = state.session === "active";
  state.session = "idle";
  state.mode = "normal";
  state.deepDepth = 0;
  state.awaitingChoice = null;
  if (state.sessionTimer) clearTimeout(state.sessionTimer);
  state.sessionTimer = null;
  navClear();
  sessionSet({
    active: false,
    lastActivity: Date.now(),
  });

  if (wasActive) {
    announceListeningState(false);
  }

  if (hard) {
    stopRecognition();
    saveSettings({ enabled: false });
    setOrbState("idle");
    const lang = (settings.language || DEFAULTS.language || "en").toLowerCase();
    const statusText =
      lang === "te"
        ? "System off lo undi. Malli start cheyadaniki orb ni click cheyandi."
        : lang === "hi"
          ? "System band hai. Dobara chalu karne ke liye orb par click karein."
          : "Sleeping (system off). Click orb to enable.";
    const spoken =
      lang === "te"
        ? "Sleeping. Voice control off chesanu."
        : lang === "hi"
          ? "Sleeping. Voice control band kar diya gaya hai."
          : "Sleeping. Voice control off.";
    setStatus(statusText, { openHud: true });
    speak(spoken);
    if (typeof window.soulWhisper.logActivity === "function") window.soulWhisper.logActivity("Assistant Sleeping", "system");
  } else {
    setOrbState("listening");
    const ww = window.soulWhisper.nlp.getWakeWord(settings);
    const lang = (settings.language || DEFAULTS.language || "en").toLowerCase();
    const statusText =
      lang === "te"
        ? `Session mugisindi. Malli nannu pilavadaniki '${ww}' ani cheppandi.`
        : lang === "hi"
          ? `Session samaapt ho gaya. Dobara bulaane ke liye '${ww}' bolen.`
          : `Say '${ww}' to wake me`;
    const spoken =
      lang === "te"
        ? "Session mugisindi."
        : lang === "hi"
          ? "Session samaapt ho gaya."
          : "Session ended.";
    setStatus(statusText, { openHud: false, minimal: true });
    speak(spoken);
  }
  toggleResults(false);
}


// -------------------- CONVERSATION PANEL LOGGING --------------------
window.soulWhisper = window.soulWhisper || {};

window.soulWhisper.logActivity = function (message, type = "system") {
  const panel = document.getElementById("sw-conversation-panel");
  if (!panel) return;

  // Wake up panel if idle
  panel.classList.remove("sw-idle");
  clearTimeout(panel.idleTimeout);
  panel.idleTimeout = setTimeout(() => {
    panel.classList.add("sw-idle");
  }, 5000);

  const msgDiv = document.createElement("div");
  msgDiv.className = `sw-log-message ${type}`;

  const iconDiv = document.createElement("div");
  iconDiv.className = "sw-log-icon";
  let icon = "⚡";
  if (type === "user") icon = "🎤";
  else if (type === "assistant") icon = "🤖";
  else if (type === "gesture") icon = "✋";
  else if (type === "deep") icon = "🌐";
  iconDiv.textContent = icon;

  const contentDiv = document.createElement("div");
  contentDiv.className = "sw-log-content";

  if (type === "user") {
    contentDiv.innerHTML = `<strong>You:</strong> ${message}`;
  } else if (type === "assistant") {
    contentDiv.innerHTML = `<strong>SoulWhisper:</strong> ${message}`;
  } else if (type === "gesture") {
    contentDiv.innerHTML = `<strong>Gesture:</strong> ${message}`;
  } else if (type === "deep") {
    contentDiv.innerHTML = `<strong>Deep Mode:</strong> ${message}`;
  } else {
    contentDiv.innerHTML = `<em>${message}</em>`;
  }

  msgDiv.appendChild(iconDiv);
  msgDiv.appendChild(contentDiv);

  panel.appendChild(msgDiv);

  // Keep only last 6-8 messages (let's say 8 maximum)
  while (panel.children.length > 8) {
    if (panel.firstChild) panel.removeChild(panel.firstChild);
  }

  // Smooth auto-scroll
  setTimeout(() => {
    panel.scrollTo({ top: panel.scrollHeight, behavior: 'smooth' });
  }, 10);
};

// -------------------- COMMAND PIPELINE --------------------
function describeNoMatch(intent) {
  if (intent === "deep_search") return "No matches for deep search.";
  return "Didn't find a clear match.";
}

function getTargets() {
  try {
    return window.soulWhisper.domIndexer.indexDom();
  } catch {
    return [];
  }
}

function getFormFields() {
  try {
    const fields = Array.from(document.querySelectorAll("input, textarea, select"));
    return fields
      .filter((el) => {
        const type = (el.getAttribute("type") || "").toLowerCase();
        // Include most field types but skip hidden inputs
        return type !== "hidden";
      })
      .map((el) => {
        const aria = el.getAttribute("aria-label") || "";
        const placeholder = el.getAttribute("placeholder") || "";
        const name = el.getAttribute("name") || "";
        const id = el.getAttribute("id") || "";
        const labelEl = id ? document.querySelector(`label[for="${id}"]`) : el.closest("label");
        const labelText = (labelEl && (labelEl.innerText || labelEl.textContent)) || "";
        const text = [aria, placeholder, labelText, name, id] // Added id to searchable block
          .filter(Boolean)
          .join(" ")
          .replace(/\s+/g, " ")
          .trim();
        return {
          el,
          nameAttr: name,
          idAttr: id,
          placeholder: placeholder,
          label: text || "field",
        };
      });
  } catch {
    return [];
  }
}

function matchFormFieldByName(name) {
  const fields = getFormFields();
  if (!fields.length) return null;

  const raw = String(name || "").toLowerCase().trim();

  const matches = fields.filter(f => {
    const el = f.el;
    const label = (f.label || "").toLowerCase();
    const id = (el.id || "").toLowerCase();
    const name = (el.name || "").toLowerCase();
    const placeholder = (el.getAttribute("placeholder") || "").toLowerCase();
    const aria = (el.getAttribute("aria-label") || "").toLowerCase();

    return label.includes(raw) || id.includes(raw) || name.includes(raw) || placeholder.includes(raw) || aria.includes(raw);
  });

  if (matches.length > 0) {
    // Return most direct match (shortest label or attribute length)
    return matches.sort((a, b) => {
      const aLen = Math.min(a.label.length, (a.el.id || "xxxxxx").length);
      const bLen = Math.min(b.label.length, (b.el.id || "xxxxxx").length);
      return aLen - bLen;
    })[0];
  }

  const USERNAME_TERMS = ["username", "user name", "login", "user id", "userid", "user_id"];
  const EMAIL_TERMS = ["email", "mail", "e-mail"];
  const PASSWORD_TERMS = ["password", "pwd", "passcode"];

  const isUsername = USERNAME_TERMS.some((t) => raw === t);
  const isEmail = EMAIL_TERMS.some((t) => raw === t);
  const isPassword = PASSWORD_TERMS.some((t) => raw === t);

  function fieldMeta(f) {
    const el = f.el;
    const aria = el.getAttribute("aria-label") || "";
    const placeholder = el.getAttribute("placeholder") || "";
    const nameAttr = el.getAttribute("name") || "";
    const idAttr = el.getAttribute("id") || "";
    const type = (el.getAttribute("type") || "").toLowerCase();
    const label = f.label || "";
    const full = [label, aria, placeholder, nameAttr, idAttr, type]
      .filter(Boolean)
      .join(" ")
      .toLowerCase();
    return { full, type, nameAttr, idAttr };
  }

  // Stage 1: semantic mapping against common terms
  let semanticCandidates = [];
  if (isUsername || isEmail || isPassword) {
    for (const f of fields) {
      const meta = fieldMeta(f);
      const txt = meta.full;
      if (isUsername) {
        if (
          USERNAME_TERMS.some((t) => txt.includes(t)) ||
          /^user/.test(meta.nameAttr.toLowerCase()) ||
          /^user/.test(meta.idAttr.toLowerCase())
        ) {
          semanticCandidates.push({ field: f, meta });
        }
      } else if (isEmail) {
        if (
          EMAIL_TERMS.some((t) => txt.includes(t)) ||
          meta.type === "email"
        ) {
          semanticCandidates.push({ field: f, meta });
        }
      } else if (isPassword) {
        if (
          PASSWORD_TERMS.some((t) => txt.includes(t)) ||
          meta.type === "password"
        ) {
          semanticCandidates.push({ field: f, meta });
        }
      }
    }
  }

  if (semanticCandidates.length) {
    // Prefer sensible input types
    if (isUsername) {
      const byType =
        semanticCandidates.find((c) => c.meta.type === "text") ||
        semanticCandidates[0];
      return byType.field;
    }
    if (isEmail) {
      const byType =
        semanticCandidates.find((c) => c.meta.type === "email") ||
        semanticCandidates[0];
      return byType.field;
    }
    if (isPassword) {
      const byType =
        semanticCandidates.find((c) => c.meta.type === "password") ||
        semanticCandidates[0];
      return byType.field;
    }
  }

  // Stage 2: contextual fallback for username on login/register pages
  if (isUsername) {
    try {
      const url = (location.href || "").toLowerCase();
      const bodyText = (document.body?.innerText || "").toLowerCase();
      const loginHints = ["login", "log in", "sign in", "signin", "account"];
      const registerHints = ["register", "sign up", "signup", "create account"];
      const looksLikeAuth = [...loginHints, ...registerHints].some(
        (t) => url.includes(t) || bodyText.includes(t)
      );
      if (looksLikeAuth) {
        const fallback = fields.find((f) => {
          const el = f.el;
          const tag = (el.tagName || "").toLowerCase();
          const type = (el.getAttribute("type") || "").toLowerCase();
          if (tag !== "input") return false;
          if (!type || type === "text" || type === "email" || type === "tel") return true;
          return false;
        });
        if (fallback) return fallback;
      }
    } catch {
      // ignore fallback errors
    }
  }

  // Fallback: generic fuzzy label matching
  const { best } = window.soulWhisper.matcher.bestMatch(name, fields, {
    minScore: 0.35,
    maxResults: 6,
    exactFirst: true,
    fuzzyFallbackOnly: true,
  });
  return best || null;
}

function focusAndAnnounceField(field) {
  if (!field?.el) return;
  try {
    field.el.scrollIntoView({ behavior: "smooth", block: "center" });
  } catch {
    // ignore scroll failures
  }
  try {
    if (typeof field.el.focus === "function") {
      field.el.focus();
    }
  } catch {
    // ignore
  }
  const label = field.label || "field";
  setStatus(`Focusing ${label}.`, { openHud: true });
  speak(`Focusing ${label}.`, { slow: true });
}

function fillFormField(field, value) {
  if (!field?.el) return false;
  const el = field.el;
  focusAndAnnounceField(field);

  try {
    const tag = (el.tagName || "").toLowerCase();
    const type = (el.getAttribute("type") || "").toLowerCase();
    if (tag === "select") {
      // Simple select: try exact text match on options
      const options = Array.from(el.options || []);
      const normVal = String(value || "")
        .toLowerCase()
        .trim();
      const match = options.find((opt) =>
        (opt.innerText || opt.textContent || "")
          .toLowerCase()
          .includes(normVal),
      );
      if (match) {
        el.value = match.value;
      } else if (options.length) {
        el.value = options[0].value;
      }
      el.dispatchEvent(new Event("change", { bubbles: true }));
    } else if (tag === "textarea" || tag === "input") {
      // Setup natural typing for modern SPAs
      el.value = "";
      el.dispatchEvent(new Event("input", { bubbles: true }));
      el.value = value;
      el.dispatchEvent(new Event("input", { bubbles: true }));
      el.dispatchEvent(new Event("change", { bubbles: true }));
      if (typeof el.blur === "function") el.blur();
    }
  } catch {
    return false;
  }

  const label = field.label || "field";
  const isPassword = (el.getAttribute("type") || "").toLowerCase() === "password";
  const lang = (settings.language || DEFAULTS.language || "en").toLowerCase();
  if (isPassword) {
    const msg =
      lang === "te"
        ? "Password field ni fill chesanu."
        : lang === "hi"
          ? "Password field bhar diya gaya hai."
          : "Filled password field.";
    speak(msg, { slow: true });
  } else {
    const msg =
      lang === "te"
        ? `${label} field ni fill chesanu.`
        : lang === "hi"
          ? `${label} field bhar diya gaya hai.`
          : `Filled ${label}.`;
    speak(msg, { slow: true });
  }
  setStatus(`Filled ${label}.`, { openHud: true });

  if (typeof window.soulWhisper.logActivity === "function") {
    window.soulWhisper.logActivity(`Form Fill: ${isPassword ? 'Password' : label} entered`, "system");
  }

  return true;
}

function submitCurrentForm() {
  let targetForm = null;
  const active = document.activeElement;
  if (active && active.form) {
    targetForm = active.form;
  }
  if (!targetForm) {
    // Fallback: first non-trivial form
    const forms = Array.from(document.querySelectorAll("form"));
    targetForm = forms[0] || null;
  }
  if (!targetForm) {
    const lang = (settings.language || DEFAULTS.language || "en").toLowerCase();
    const msg =
      lang === "te"
        ? "Submit cheyadaniki form kanipinchaledu."
        : lang === "hi"
          ? "Submit karne ke liye koi form nahi mila."
          : "No form found to submit.";
    setStatus(msg, { openHud: true });
    speak(msg);
    return false;
  }

  try {
    if (typeof targetForm.requestSubmit === "function") {
      targetForm.requestSubmit();
    } else {
      const btn =
        targetForm.querySelector("button[type='submit'], input[type='submit']") ||
        targetForm.querySelector("button, input[type='button']");
      if (btn && typeof btn.click === "function") {
        btn.click();
      } else {
        targetForm.submit();
      }
    }
  } catch {
    const lang = (settings.language || DEFAULTS.language || "en").toLowerCase();
    const msg =
      lang === "te"
        ? "Form submit cheyadam lo tappu jarigindi."
        : lang === "hi"
          ? "Form submit karne mein samasya aayi."
          : "Form submission failed.";
    setStatus(msg, { openHud: true });
    speak(msg);
    return false;
  }

  const lang = (settings.language || DEFAULTS.language || "en").toLowerCase();
  const okMsg =
    lang === "te"
      ? "Form ni submit chesanu."
      : lang === "hi"
        ? "Form submit ho gaya."
        : "Form submitted.";
  setStatus(okMsg, { openHud: true });
  speak(okMsg, { slow: true });
  return true;
}

/**
 * Handle Login Submission & Success/Failure Indicators
 */
async function submitLoginForm() {
  const lang = (settings.language || DEFAULTS.language || "en").toLowerCase();

  // 1. Find best candidate form (contains password field)
  const allForms = Array.from(document.querySelectorAll("form"));
  const loginFormCandidates = allForms.filter(f => f.querySelector("input[type='password']"));

  let targetForm = loginFormCandidates[0] || (document.querySelector("input[type='password']")?.form) || null;

  if (!targetForm) {
    const msg = lang === "te" ? "Login form kanipinchaledu." : lang === "hi" ? "Login form nahi mila." : "No login form found.";
    setStatus(msg, { openHud: true }); speak(msg);
    return false;
  }

  // 2. Find best button inside that form
  const buttons = Array.from(targetForm.querySelectorAll("button, input[type='submit'], input[type='button']"));
  const keywords = ["login", "sign in", "submit", "log in", "signin"];

  const matches = buttons.map(btn => {
    const text = (btn.innerText || btn.value || btn.getAttribute("aria-label") || "").toLowerCase();
    const type = (btn.getAttribute("type") || "").toLowerCase();
    let score = 0;
    if (keywords.some(k => text.includes(k))) score += 0.5;
    if (type === "submit") score += 0.5;
    return { el: btn, label: text.trim() || "Button", score };
  }).filter(m => m.score > 0).sort((a, b) => b.score - a.score);

  if (matches.length === 0) {
    const msg = lang === "te" ? "Login button kanipinchaledu." : lang === "hi" ? "Login button nahi mila." : "No login button found.";
    setStatus(msg, { openHud: true }); speak(msg);
    return false;
  }

  if (matches.length > 1 && (matches[0].score === matches[1].score)) {
    disambiguateAndPick(matches.slice(0, 6), "Which button should I click?", (idx) => {
      performLoginAction(matches[idx].el);
    });
    return;
  }

  performLoginAction(matches[0].el);
}

function performLoginAction(btn) {
  const lang = (settings.language || DEFAULTS.language || "en").toLowerCase();
  const msg = lang === "te" ? "Signing in..." : lang === "hi" ? "Login ho raha hai..." : "Signing in.";
  speak(msg);
  setStatus(msg, { openHud: true });

  const startUrl = location.href;
  btn.click();

  // Monitor outcome
  setTimeout(() => monitorLoginOutcome(startUrl), 1000);
}

async function monitorLoginOutcome(startUrl, attempts = 0) {
  const lang = (settings.language || DEFAULTS.language || "en").toLowerCase();

  // Success check: URL change or form disappearance
  const currentUrl = location.href;
  const loginFormStillPresent = !!document.querySelector("input[type='password']");

  if (currentUrl !== startUrl || !loginFormStillPresent) {
    const msg = lang === "te" ? "Login success ayyindi." : lang === "hi" ? "Login safal raha." : "Login successful.";
    speak(msg);
    setStatus(msg, { openHud: true });
    return;
  }

  // Failure check: Error keywords near form
  const errorKeywords = ["invalid", "incorrect", "wrong password", "login failed", "error", "mismatch"];
  const pageText = (document.body.innerText || "").toLowerCase();

  if (errorKeywords.some(k => pageText.includes(k))) {
    const msg = lang === "te"
      ? "Login fail ayyindi. Username mariyu password check cheyandi."
      : lang === "hi"
        ? "Login fail ho gaya. Kripya username aur password check karein."
        : "Login failed. Please check your username or password.";
    speak(msg);
    setStatus(msg, { openHud: true });
    return;
  }

  // Poll for up to 5 seconds
  if (attempts < 10) {
    setTimeout(() => monitorLoginOutcome(startUrl, attempts + 1), 500);
  }
}

function pickFromNumber(text) {
  const t = text.toLowerCase();
  const map = {
    "1": 0, "one": 0, "ek": 0, "okati": 0,
    "2": 1, "two": 1, "do": 1, "rendu": 1,
    "3": 2, "three": 2, "teen": 2, "moodu": 2,
    "4": 3, "four": 3, "chaar": 3, "naalugu": 3,
    "5": 4, "five": 4, "paanch": 4, "aidu": 4,
    "6": 5, "six": 5, "che": 5, "aaru": 5
  };

  for (const key in map) {
    if (new RegExp(`\\b${key}\\b`).test(t)) {
      return map[key];
    }
  }
  return null;
}

function runMatch(target, { deep = false } = {}) {
  const targets = getTargets();
  const { best, top } = window.soulWhisper.matcher.bestMatch(target, targets, {
    minScore: deep ? 0.32 : 0.35,
    maxResults: 6,
    exactFirst: true,
    fuzzyFallbackOnly: true,
  });
  return { best, top };
}

async function executeParsed(parsed, rawText) {
  const cancelToken = ++state.cancelToken;
  const intent = parsed?.intent;

  if (intent === "submit_login") {
    submitLoginForm();
    return;
  }
  if (intent === "screenshot" || intent === "screenshot_share") {
    const lang = (settings.language || DEFAULTS.language || "en").toLowerCase();
    const msg = lang === "te" ? "Screenshot theestunnanu..." : lang === "hi" ? "Screenshot le raha hoon..." : "Taking screenshot...";
    setStatus(msg, { openHud: true });
    speak(msg);
    chrome.runtime.sendMessage({ 
      type: "SW_CAPTURE_SCREENSHOT", 
      share: intent === "screenshot_share", 
      contact: parsed.target 
    });
    return;
  }

  // Control commands
  if (intent === "help") return showHelp();
  if (intent === "open_widget") {
    openWidget("voice");
    return;
  }
  if (intent === "close_widget") {
    closeWidget();
    return;
  }
  if (intent === "stop_listening") return sleepSystem({ hard: true });
  if (intent === "sleep") return sleepSystem({ hard: false });
  if (intent === "exit") return sleepSystem({ hard: false });
  if (intent === "cancel") {
    state.cancelToken++;
    state.awaitingChoice = null;
    toggleResults(false);
    await navClear();
    const lang = (settings.language || DEFAULTS.language || "en").toLowerCase();
    const msg =
      lang === "te"
        ? "Cancel chesanu."
        : lang === "hi"
          ? "Cancel kar diya gaya hai."
          : "Cancelled.";
    setStatus(msg, { openHud: true });
    speak(msg);
    return;
  }
  if (intent === "back") {
    window.soulWhisper.executor.goBack();
    const lang = (settings.language || DEFAULTS.language || "en").toLowerCase();
    const statusText =
      lang === "te"
        ? "Back ki velthunnanu."
        : lang === "hi"
          ? "Peeche jaa raha hoon."
          : "Going back.";
    const spoken =
      lang === "te"
        ? "Mundhu unna page ki back velthunnanu."
        : lang === "hi"
          ? "Pichhle page par wapas jaa raha hoon."
          : "Going back to previous page.";
    setStatus(statusText, { openHud: true });
    speak(spoken);
    return;
  }
  if (intent === "repeat") {
    if (state.lastCommand?.parsed) {
      const lang = (settings.language || DEFAULTS.language || "en").toLowerCase();
      const statusText =
        lang === "te"
          ? "Last command ni repeat chesthunnanu…"
          : lang === "hi"
            ? "Last command ko dobara chalaaya jaa raha hai…"
            : "Repeating last command…";
      const spoken =
        lang === "te"
          ? "Last command ni repeat chesthunnanu."
          : lang === "hi"
            ? "Main last command ko dobara chala raha hoon."
            : "Repeating last command.";
      setStatus(statusText, { openHud: true });
      speak(spoken);
      return executeParsed(state.lastCommand.parsed, state.lastCommand.raw);
    }
    const lang = (settings.language || DEFAULTS.language || "en").toLowerCase();
    const statusText =
      lang === "te"
        ? "Repeat cheyadaniki mundu command ledu."
        : lang === "hi"
          ? "Repeat karne ke liye koi pichhli command nahi hai."
          : "No previous command to repeat.";
    const spoken =
      lang === "te"
        ? "Repeat cheyadaniki mundu command ledu."
        : lang === "hi"
          ? "Repeat karne ke liye koi pichhli command nahi hai."
          : "There is no previous command to repeat.";
    setStatus(statusText, { openHud: true });
    speak(spoken);
    return;
  }

  // Awaiting choice selection
  if (state.awaitingChoice) {
    const idx = pickFromNumber(rawText);
    if (idx != null) {
      const chooser = state.awaitingChoice;
      state.awaitingChoice = null;
      toggleResults(false);
      return chooser.onPick(idx);
    }
  }

  if (cancelToken !== state.cancelToken) return;
  resetSessionTimer();
  sessionSet({
    active: true,
    lastActivity: Date.now(),
  });

  if (intent === "scroll") {
    setOrbState("processing");
    window.soulWhisper.executor.scroll(parsed.direction, parsed.amount);
    setOrbState("active");
    const lang = (settings.language || DEFAULTS.language || "en").toLowerCase();
    const statusText =
      lang === "te"
        ? `Scrolled ${parsed.direction}.`
        : lang === "hi"
          ? `Scrolled ${parsed.direction}.`
          : `Scrolled ${parsed.direction}.`;
    const spoken =
      lang === "te"
        ? `${parsed.direction} direction lo scroll chesthunnanu.`
        : lang === "hi"
          ? `${parsed.direction} ki taraf scroll kar raha hoon.`
          : `Scrolling ${parsed.direction}.`;
    setStatus(statusText, { openHud: false, minimal: true });
    speak(spoken);
    return;
  }

  // 1a. Hybrid AI Navigation (Local Graph -> Groq AI Fallback)
  if (["click", "search", "deep_search"].includes(intent)) {
      const ok = await window.soulWhisper.crawlNavigator.soulNavigate(rawText);
      if (ok) return;
      await reportNavigationFailure({
        userRequest: rawText,
        target: (parsed.target || rawText || "").trim(),
        intent,
        failureKind: "agent_stuck",
        technicalDetail: getLastNavAgentReason(),
      });
      return;
  }

  // ---------- Exact match MUST win (for focus or fallback click) ----------
  function normalizeForMatch(s) {
    return String(s || "")
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s]/gu, " ")
      .replace(/\s+/g, " ")
      .trim();
  }

  if (["click", "search", "deep_search", "focus"].includes(intent)) {
    const targetText = (parsed.target || "").trim();
    if (targetText) {
      const targets = getTargets();
      const normTarget = normalizeForMatch(targetText);
      const exacts = targets
        .map((t) => ({ ...t, _n: normalizeForMatch(t.label || "") }))
        .filter((t) => t._n && t._n === normTarget);
      if (exacts.length) {
        const chosen = exacts[0];
        toggleResults(false);
        state.awaitingChoice = null;
        setOrbState("processing");
        window.soulWhisper.executor.highlight(chosen.el, 1100);
        const ok = window.soulWhisper.executor.performAction(chosen, intent === "focus" ? "focus" : "click");
        setOrbState("active");
        if (ok) {
          const spoken = `Opening ${chosen.label || "selected item"}.`;
          setStatus(`✅ ${chosen.label}`, { openHud: false, minimal: true });
          speak(spoken);
        } else {
          await reportNavigationFailure({
            userRequest: rawText,
            target: targetText,
            intent,
            failureKind: "click_failed",
            technicalDetail: `Exact match "${chosen.label}" but performAction failed.`,
          });
        }
        return;
      }
    }
  }

  // Automatic hierarchical navigation for nested queries like "csbs syllabus"
  if ((intent === "click" || intent === "search") && parsed.target && isHierarchicalCandidate(parsed.target)) {
    await startHierarchicalNav(parsed.target);
    return;
  }

  const isDeep = intent === "deep_search";
  const targetText = (parsed.target || "").trim();
  if (!targetText) {
    setStatus(isDeep ? "Deep search needs a target." : "Say what to click.", { openHud: true });
    return;
  }

  // Deep-search: hierarchical steps (2–3 levels max)
  if (isDeep) {
    state.mode = "deep_search";
    state.deepDepth = 0;
  }

  const { best, top } = runMatch(targetText, { deep: isDeep });
  const hasMulti = top && top.length > 1 && (top[0]?.score - top[1]?.score) < 0.18;

  // Right after activation, ignore ultra-short/noisy fragments instead of saying "no match"
  const justActivated = Date.now() - (state.lastActivationAt || 0) < 900;
  const shortQuery = targetText.length < 4 || targetText.split(/\s+/).length < 2;

  if (!best) {
    if (!isDeep && justActivated && shortQuery) {
      // Treat as noise—stay in listening state without error feedback
      return;
    }

    await reportNavigationFailure({
      userRequest: rawText,
      target: targetText,
      intent,
      failureKind: "not_found",
      technicalDetail: describeNoMatch(intent),
    });
    return;
  }

  // Multiple matches: show overlay ONLY in that case
  if (hasMulti) {
    setStatus("Multiple matches. Say a number (1-6) or click one.", { openHud: true });
    renderResults(top, (idx) => {
      const chosen = top[idx];
      if (!chosen) return;
      window.soulWhisper.executor.performAction(chosen, parsed.intent === "focus" ? "focus" : "click");
      setStatus(`✅ ${chosen.label}`, { openHud: false, minimal: true });
      if (state.mode === "deep_search") {
        state.deepDepth++;
        if (state.deepDepth >= (settings.deepSearchMaxDepth || DEFAULTS.deepSearchMaxDepth || 3)) {
          state.mode = "normal";
          setStatus("Deep search complete.", { openHud: true });
        } else {
          setStatus(`Deep search step ${state.deepDepth}. Say next target.`, { openHud: true });
        }
      }
    });
    state.awaitingChoice = {
      matches: top,
      onPick: (idx) => {
        const chosen = top[idx];
        if (!chosen) return;
        window.soulWhisper.executor.performAction(chosen, parsed.intent === "focus" ? "focus" : "click");
        setStatus(`✅ ${chosen.label}`, { openHud: false, minimal: true });
      },
    };
    return;
  }

  // Single clear match: no list
  setOrbState("processing");
  toggleResults(false);
  const ok = window.soulWhisper.executor.performAction(best, parsed.intent === "focus" ? "focus" : "click");
  setOrbState("active");
  if (ok) {
    const lang = (settings.language || DEFAULTS.language || "en").toLowerCase();
    const spoken =
      lang === "te"
        ? `${best.label || "item"} ni open chesthunnanu.`
        : lang === "hi"
          ? `${best.label || "item"} ko khol raha hoon.`
          : `Opening ${best.label || "selected item"}.`;
    setStatus(`✅ ${best.label}`, { openHud: false, minimal: true });
    speak(spoken);
  } else {
    await reportNavigationFailure({
      userRequest: rawText,
      target: targetText,
      intent,
      failureKind: "click_failed",
      technicalDetail: `Fuzzy match "${best.label}" but performAction failed.`,
    });
  }

  if (state.mode === "deep_search") {
    state.deepDepth++;
    if (state.deepDepth >= (settings.deepSearchMaxDepth || DEFAULTS.deepSearchMaxDepth || 3)) {
      state.mode = "normal";
      setStatus("Deep search complete.", { openHud: true });
    } else {
      setStatus(`Deep search step ${state.deepDepth}. Say next target.`, { openHud: true });
    }
  }
}

function handleCommand(rawText) {
  if (typeof window.soulWhisper.logActivity === "function") {
    window.soulWhisper.logActivity(rawText, "user");
  }
  return processInput("voice", () => _handleCommand(rawText));
}

async function _handleCommand(rawText) {
  if (!rawText || !rawText.trim()) return;

  const normalized = window.soulWhisper.nlp.normalize(rawText);
  const lang = (settings.language || DEFAULTS.language || "en").toLowerCase();

  // Multilingual direct intent mapping for core commands (rule-based)
  function mapMultilingualToParsed(text, language) {
    if (language === "te") {
      if (text.includes("venaka") || text.includes("venaka vell")) {
        return { intent: "back" };
      }
      if (text.includes("scroll kindha") || text.includes("kindha scroll")) {
        return { intent: "scroll", direction: "down", amount: 600 };
      }
      if (text.includes("scroll paina") || text.includes("paina scroll")) {
        return { intent: "scroll", direction: "up", amount: 600 };
      }
      if (text.includes("form submit") || text.includes("submit cheyyi")) {
        return { intent: "submit_form" };
      }
      if (text.includes("widget open") || text.includes("tools chupinchu")) {
        return { intent: "open_widget" };
      }
      if (text.includes("bhasha telugu") || text.includes("language telugu")) {
        return { intent: "set_language", language: "te" };
      }
      if (text.includes("bhasha hindi") || text.includes("language hindi")) {
        return { intent: "set_language", language: "hi" };
      }
      if (text.includes("bhasha english") || text.includes("language english")) {
        return { intent: "set_language", language: "en" };
      }
      if (text.includes("headings")) {
        return { intent: "headings" };
      }
      if (text.includes("page summary") || text.includes("page gurinchi cheppu")) {
        return { intent: "page_summary" };
      }
      if (text.includes("color blind mode on") || text.includes("color blind mode") || text.includes("color blind on")) {
        return { intent: "color_blind_on" };
      }
      if (text.includes("color blind mode off")) {
        return { intent: "color_blind_off" };
      }
    } else if (language === "hi") {
      if (text.includes("peeche jao") || text.includes("peeche jana")) {
        return { intent: "back" };
      }
      if (text.includes("neeche scroll") || text.includes("scroll neeche")) {
        return { intent: "scroll", direction: "down", amount: 600 };
      }
      if (text.includes("upar scroll") || text.includes("scroll upar")) {
        return { intent: "scroll", direction: "up", amount: 600 };
      }
      if (text.includes("form jama karo") || text.includes("form submit karo")) {
        return { intent: "submit_form" };
      }
      if (text.includes("widget kholo") || text.includes("tools dikhao")) {
        return { intent: "open_widget" };
      }
      if (text.includes("bhasha telugu") || text.includes("bhasha ko telugu")) {
        return { intent: "set_language", language: "te" };
      }
      if (text.includes("bhasha hindi") || text.includes("bhasha ko hindi")) {
        return { intent: "set_language", language: "hi" };
      }
      if (text.includes("bhasha english") || text.includes("bhasha ko english")) {
        return { intent: "set_language", language: "en" };
      }
      if (text.includes("headings")) {
        return { intent: "headings" };
      }
      if (text.includes("page summary") || text.includes("is website ko describe karo")) {
        return { intent: "page_summary" };
      }
      if (text.includes("color blind mode on") || text.includes("color blind mode") || text.includes("color blind on")) {
        return { intent: "color_blind_on" };
      }
      if (text.includes("color blind mode off")) {
        return { intent: "color_blind_off" };
      }
    }
    return null;
  }

  if (lang !== "en") {
    const mapped = mapMultilingualToParsed(normalized, lang);
    if (mapped) {
      if (mapped.intent === "set_language" && mapped.language) {
        settings.language = mapped.language;
        saveSettings({ language: mapped.language });
        const label =
          mapped.language === "te" ? "Telugu" : mapped.language === "hi" ? "Hindi" : "English";
        setStatus(`Language: ${label}.`, { openHud: true });
        speak(`Language set to ${label}.`, { slow: true });
        if (recognition) {
          stopRecognition();
          startRecognition();
        }
        return;
      }
      if (mapped.intent === "headings") {
        listHeadingsForNavigation();
        return;
      }
      if (mapped.intent === "page_summary") {
        describePageOverview();
        return;
      }
      if (mapped.intent === "color_blind_on") {
        settings.colorBlindMode = true;
        saveSettings({ colorBlindMode: true });
        applyColorBlindMode();
        speak(
          lang === "te"
            ? "Color blind mode enable chesanu."
            : lang === "hi"
              ? "Color blind mode chalu kar diya hai."
              : "Color blind mode enabled.",
          { slow: true }
        );
        return;
      }
      if (mapped.intent === "color_blind_off") {
        settings.colorBlindMode = false;
        saveSettings({ colorBlindMode: false });
        applyColorBlindMode();
        speak(
          lang === "te"
            ? "Color blind mode off chesanu."
            : lang === "hi"
              ? "Color blind mode band kar diya hai."
              : "Color blind mode disabled.",
          { slow: true }
        );
        return;
      }
      state.lastCommand = { raw: rawText, parsed: mapped };
      return executeParsed(mapped, normalized);
    }
  }

  // 1. High Priority Explicit Tools (Summary, Headings)
  if (
    normalized.includes("summarize this page") ||
    normalized.includes("summarise this page") ||
    normalized.includes("describe this website") ||
    normalized.includes("page summary") ||
    normalized.includes("describe page")
  ) {
    describePageOverview();
    return;
  }
  if (
    normalized === "headings" ||
    normalized.includes("list headings") ||
    normalized.includes("show headings") ||
    normalized.includes("headings list")
  ) {
    listHeadingsForNavigation();
    return;
  }

  // 2. Pre-parse NLP to prioritize Navigation commands over Form-Fill 
  const parsed = window.soulWhisper.nlp.parseCommand(normalized);
  const isNavVerb = /^(go to|navigate to|open|click)\b/i.test(normalized);

  // 3. Navigation check
  if (isNavVerb || ["click", "search", "deep_search", "scroll", "back", "sleep", "exit", "stop_listening", "help", "open_widget", "close_widget", "cancel", "repeat", "submit_login"].includes(parsed.intent)) {
    // Let command executor run natively
    state.lastCommand = { raw: rawText, parsed };
    return executeParsed(parsed, normalized);
  }

  // 4. Form filling flexibility
  if (parsed.intent === "form_fill") {
    const fieldName = parsed.field;
    const value = parsed.value;
    if (fieldName && value) {
      const field = matchFormFieldByName(fieldName);
      if (!field) {
        const lower = fieldName.toLowerCase();
        const isUsername =
          ["username", "user name", "login", "user id", "userid", "user_id"].some(
            (t) => lower === t
          );
        const lang = (settings.language || DEFAULTS.language || "en").toLowerCase();
        if (isUsername) {
          const msg =
            lang === "te"
              ? "Ee page lo username field kanipinchaledu."
              : lang === "hi"
                ? "Is page par username field nahi mila."
                : "No username field found on this page.";
          setStatus(msg, { openHud: true });
          speak(msg);
        } else {
          const msg =
            lang === "te"
              ? `${fieldName} ane field kanipinchaledu.`
              : lang === "hi"
                ? `${fieldName} naam ka field nahi mila.`
                : `I could not find a field called ${fieldName}.`;
          setStatus(msg, { openHud: true });
          speak(msg);
        }
        return;
      }
      // Semantic voice for username
      const lower = fieldName.toLowerCase();
      const isUsername =
        ["username", "user name", "login", "user id", "userid", "user_id"].some(
          (t) => lower === t
        );
      if (isUsername) {
        const lang = (settings.language || DEFAULTS.language || "en").toLowerCase();
        const msg =
          lang === "te"
            ? "Username field kanipettanu."
            : lang === "hi"
              ? "Username field mil gaya."
              : "Username field found.";
        speak(msg, { slow: true });
      }
      fillFormField(field, value);
      return;
    }
  }
  if (normalized === "submit form" || normalized === "submit the form") {
    submitCurrentForm();
    return;
  }
  const headingMatch = normalized.match(/\bheading\s+(\d{1,2})\b/);
  if (headingMatch) {
    const idx = parseInt(headingMatch[1], 10);
    if (!Number.isNaN(idx)) {
      goToHeadingIndex(idx);
      return;
    }
  }
  // Fallback: If no custom overrides match, pass down to traditional NLP executor
  state.lastCommand = { raw: rawText, parsed };
  resetSessionTimer();
  return executeParsed(parsed, normalized);
}

// -------------------- SPEECH RECOGNITION --------------------
function stopRecognition() {
  try { recognition && recognition.stop(); } catch { /* ignore */ }
  recognition = null;
  state.system = "stopped";
  state.stopTimestamp = Date.now();
}

function safeRestartRecognition(options = {}) {
  if (!settings.enabled) return;
  if (recognitionRestarting) return;

  const isSpeaking = window.speechSynthesis && window.speechSynthesis.speaking;

  // Don't restart while speaking UNLESS it's an immediate transition out of a session
  if (isSpeaking && !options.immediate) {
    console.log("Speech Recognition: Delaying restart because assistant is speaking.");
    return;
  }

  const restartDelay = options.immediate ? 0 : 10;
  recognitionRestarting = true;
  
  const performRestart = () => {
    recognitionRestarting = false;
    if (settings.enabled) {
      // Re-check speaking only for non-immediate restarts
      if (!options.immediate && window.speechSynthesis && window.speechSynthesis.speaking) return;
      try {
        stopRecognition(); // Force clear any stale browser state
        startRecognition();
        if (state.session === "active") {
          announceListeningState(true, { interrupted: true });
        }
      } catch (err) {
        console.error("Speech Recognition restart failed:", err);
      }
    }
  };

  if (restartDelay === 0 || options.immediate) {
    performRestart();
  } else {
    setTimeout(performRestart, restartDelay);
  }
}

function startRecognition() {
  if (!("webkitSpeechRecognition" in window)) {
    setStatus("Speech Recognition not supported in this browser.", { openHud: true });
    return;
  }

  if (recognition && state.system === "running") {
    // If already running but not listening (e.g. stalled), stop and restart
    return;
  }

  ensureUI();
  recognition = new webkitSpeechRecognition();
  recognition.continuous = true;
  recognition.interimResults = true;
  recognition.maxAlternatives = 10;
  
  // Tune for better sensitivity over distance and natural speaking
  const grammar = '#JSGF V1.0; grammar commands; public <command> = ' + 
    'screenshot | scroll | click | open | deep search | fill | go | stop | back | widget | headings | text ;';
  if (window.webkitSpeechGrammarList) {
      const speechRecognitionList = new webkitSpeechGrammarList();
      speechRecognitionList.addFromString(grammar, 1);
      recognition.grammars = speechRecognitionList;
  }
  
  recognition.lang = getLanguageCode();

  let pendingCommandText = "";
  let commandCompletionTimeout = null;

  recognition.onstart = () => {
    state.system = "running";
    if (state.session === "active") {
      // Session was restored or already active: no wake-word prompt
      setOrbState("active");
      setStatus("Listening.", { openHud: false, minimal: true });
    } else {
      setOrbState("listening");
      setStatus(`Say '${window.soulWhisper.nlp.getWakeWord(settings)}' to wake me`, { openHud: false, minimal: true });
    }
  };

  recognition.onresult = (event) => {
    let interim = "";
    for (let i = event.resultIndex; i < event.results.length; i++) {
      const isFinal = event.results[i].isFinal;
      const transcript = event.results[i][0].transcript || "";
      const confidence = event.results[i][0].confidence || 0;

      // PRIORITY 1: Instant Wake Word Match (even before confidence check)
      if (state.session !== "active") {
        const norm = transcript.trim().toLowerCase();
        const ww = (settings.wakeWord || "thalaiva").toLowerCase();
        if (norm.includes(ww)) {
          activateSession();
          pendingCommandText = "";
          if (isFinal) continue;
        }
      }

      // Ignore low confidence transcripts otherwise
      if (confidence < 0.25) continue;

      // --- isFinal === false (Interim) ---
      if (!isFinal) {
        if (state.session === "active") {
          interim += transcript;
        }
        continue;
      }

      // --- isFinal === true (End of speech) ---

      if (state.session !== "active") {
        const normalized = window.soulWhisper.nlp.normalize(transcript);
        if (normalized && window.soulWhisper.nlp.containsWakeWord(normalized, settings)) {
          activateSession();
          const withoutWake = window.soulWhisper.nlp.stripWakeWord(normalized, settings);
          if (withoutWake) {
            handleCommand(withoutWake);
          }
          // Performance: continue to clear this result from further processing
        }
        continue;
      }

      // 2. Active Session Command Parsing
      // Check maxAlternatives for a better match if confidence is low
      if (confidence < 0.8 && event.results[i].length > 1) {
        for (let j = 1; j < event.results[i].length; j++) {
          const altText = event.results[i][j].transcript || "";
          const altNorm = window.soulWhisper.nlp.normalize(altText);
          const parsed = window.soulWhisper.nlp.parseCommand(altNorm);
          if (["help", "open_widget", "close_widget", "stop_listening", "sleep", "cancel", "back", "repeat", "exit", "submit_login"].includes(parsed.intent) || parsed.intent === "scroll" || altNorm.startsWith("fill ") || altNorm.startsWith("click ") || altNorm.startsWith("open ") || altNorm.startsWith("enter ")) {
            transcript = altText;
            confidence = event.results[i][j].confidence || 0;
            break;
          }
        }
      }

      const normalized = window.soulWhisper.nlp.normalize(transcript);
      if (!normalized) continue;

      const now = Date.now();
      const isRepeatQuickly = normalized === lastFinalText && (state.lastCommandAt && (now - state.lastCommandAt < 2000));
      if (isRepeatQuickly) continue;

      lastFinalText = normalized;
      state.lastCommandAt = now;

      // Handle accidental wake word inclusion while already awake
      if (window.soulWhisper.nlp.containsWakeWord(normalized, settings) && !window.soulWhisper.nlp.stripWakeWord(normalized, settings)) {
        continue;
      }

      pendingCommandText += " " + normalized;
      pendingCommandText = pendingCommandText.trim();

      commandCompletionTimeout = setTimeout(() => {
        if (pendingCommandText) {
          handleCommand(pendingCommandText);
          pendingCommandText = "";
        }
      }, 350); 
    }
    if (interim && state.session === "active") {
      setStatus(interim.trim(), { openHud: true, minimal: false, isInterim: true });
    }
  };

  recognition.onerror = (event) => {
    const err = event?.error || "unknown";
    // Ignore harmless errors that occur during normal inactivity timeouts or manual stops
    if (err === "no-speech" || err === "aborted") {
      console.log(`Speech Recognition: Handled expected error: ${err}`);
      return;
    }
    console.error(`Speech Recognition error: ${err}`);
    setStatus("Mic/Speech error: " + err, { openHud: true });
  };

  recognition.onend = () => {
    console.log("Speech Recognition: onend triggered. State was:", state.system);
    const wasRunningInterrupted = settings.enabled && state.system === "running";
    state.system = "stopped";
    state.stopTimestamp = Date.now();

    if (settings.enabled) {
      if (wasRunningInterrupted) {
        console.warn("Recognition interrupted/timed out.");
      }
      safeRestartRecognition();
    } else {
      setOrbState("idle");
    }
  };

  try {
    recognition.start();
  } catch {
    // ignore
  }
}

async function askMicPermissionAndStart() {
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    stream.getTracks().forEach((t) => t.stop());
    startRecognition();
  } catch (err) {
    console.error("Microphone access denied:", err);
    setStatus("Microphone permission denied.", { openHud: true });
  }
}

async function startSystem() {
  await loadSettings();
  ensureUI();
  if (!settings.enabled) {
    setOrbState("idle");
    setStatus("Sleeping (system off). Click orb to enable.", { openHud: false, minimal: true });
    return;
  }
  askMicPermissionAndStart();
}

function startRecognitionWatchdog() {
  if (recognitionWatchdog) clearInterval(recognitionWatchdog);
  recognitionWatchdog = setInterval(() => {
    try {
      if (!settings.enabled) return;

      const isDead = !recognition || state.system === "stopped";
      const isStoppedLong = state.system === "stopped" && state.stopTimestamp && (Date.now() - state.stopTimestamp > 1000);

      if (isDead || isStoppedLong) {
        console.log("Watchdog: Aggressive recovery triggered.");
        safeRestartRecognition();
      }
    } catch {
      // ignore
    }
  }, 1000);
}

// -------------------- KEYBOARD ACCESS (Command Palette) --------------------
function setupKeyboardShortcuts() {
  try {
    window.addEventListener(
      "keydown",
      (e) => {
        // Ctrl+Space: toggle widget / command palette
        if (e.ctrlKey && !e.shiftKey && !e.altKey && e.code === "Space") {
          e.preventDefault();
          AudioFeedback.resume(); // Resume AudioContext on user gesture
          if (hudEl?.getAttribute("data-open") === "true") {
            closeWidget();
          } else {
            openWidget("keyboard");
          }
        }
      },
      { capture: true }
    );
  } catch {
    // ignore
  }
}

// -------------------- MESSAGING (Popup/Background) --------------------
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "sync" && changes[STORAGE_KEY]) {
    loadSettings().then(() => {
      const newWW = window.soulWhisper.nlp.getWakeWord(settings);
      console.log(`Wake word updated to: ${newWW}`);
      console.log(`Content script using wake word: ${newWW}`);

      // If idle/listening for wake word, update the status message immediately
      if (state.session !== "active" && settings.enabled) {
        setStatus(`Say '${newWW}' to wake me`, { openHud: false, minimal: true });
      }
    });
  }
});

chrome.runtime.onMessage.addListener((msg) => {
  if (!msg || typeof msg !== "object") return;
  if (msg.type === "SW_SETTINGS_UPDATED") {
    loadSettings().then(() => {
      setStatus("Settings updated.", { openHud: true });
      if (settings.enabled && state.system === "stopped") startSystem();
      if (!settings.enabled) sleepSystem({ hard: true });
    });
  }
  if (msg.type === "SW_SCREENSHOT_ERROR") {
    const errorMsg = msg.message || "Unknown capture error.";
    setStatus("Screenshot failed: " + errorMsg, { openHud: true });
    speak("I'm sorry, I couldn't capture the screenshot of this page.");
  }
  if (msg.type === "SW_TOGGLE") {
    saveSettings({ enabled: !settings.enabled }).then(() => {
      if (settings.enabled) startSystem();
      else sleepSystem({ hard: true });
    });
  }
  if (msg.type === "SW_CRAWLER_STATUS") {
    if (msg.text) {
      setStatus(msg.text, { openHud: false, minimal: true });
      if (orbEl) orbEl.setAttribute("data-badge", msg.text);
    } else {
      if (orbEl) orbEl.removeAttribute("data-badge");
    }
  }
});

// Boot
(async function boot() {
  // Track last active input field for Virtual Keyboard focus restoration
  document.addEventListener("focusin", (e) => {
    const tag = (e.target.tagName || "").toLowerCase();
    if (tag === "input" || tag === "textarea" || e.target.isContentEditable) {
      window.soulWhisper.lastActiveField = e.target;
    }
  }, true);

  try {
    await waitForPageReady();
    await loadSettings();
    const [plan, persistedSession] = await Promise.all([navGet(), sessionGet()]);
    ensureUI();
    applyVisualMode(settings.visualMode || DEFAULTS.visualMode || "none");
    setupKeyboardShortcuts();

    const timeoutMs = settings.sessionTimeoutMs || DEFAULTS.sessionTimeoutMs || 15000;
    const now = Date.now();
    const stillActive =
      persistedSession?.active &&
      typeof persistedSession.lastActivity === "number" &&
      now - persistedSession.lastActivity < timeoutMs;

    // If we have a valid persisted active session, restore it immediately
    if (stillActive) {
      state.session = "active";
      state.lastActivationAt = Date.now();
    }

    // Start speech recognition
    if (!settings.enabled) {
      setOrbState("idle");
      setStatus("Sleeping (system off). Click orb to enable.", { openHud: false, minimal: true });
    } else {
      askMicPermissionAndStart();
    }
    startRecognitionWatchdog();

    // After recognition is up, continue any in-flight hierarchical navigation
    if (plan?.active) {
      setTimeout(() => {
        // keep session active, but don't replay cinematic; just resume nav
        state.session = "active";
        state.lastActivationAt = Date.now();
        setOrbState("active");
        setStatus("Continuing navigation…", { openHud: true });
        // Give SPAs a moment to render
        setTimeout(() => continueHierarchicalNav(), 450);
      }, 600);
    }
  } catch {
    // ignore
  }
  
  // WhatsApp Share Automation
  if (location.href.includes("web.whatsapp.com")) {
    try {
      const storage = await chrome.storage.local.get(["swPendingScreenshot", "swScreenshotContact", "swScreenshotData"]);
      if (storage.swPendingScreenshot && storage.swScreenshotData) {
        await chrome.storage.local.remove(["swPendingScreenshot"]);
        // Slight delay to ensure WhatsApp finishes its internal redirect
        setTimeout(() => automateWhatsAppShare(storage.swScreenshotContact, storage.swScreenshotData), 3500);
      }
    } catch {}
  }
})();

async function automateWhatsAppShare(contact, dataUrl) {
  const lang = (settings.language || DEFAULTS.language || "en").toLowerCase();
  setStatus("WhatsApp automation started...", { openHud: true });
  speak(lang === "te" ? "WhatsApp automation start ayyindi." : lang === "hi" ? "WhatsApp automation shuru ho gaya." : "WhatsApp automation started.");
  
  // 1. Wait for WhatsApp to load (search bar)
  const searchBoxSelector = 'div[contenteditable="true"][data-tab="3"]';
  let searchBox = null;
  for (let i = 0; i < 30; i++) { // wait up to 15s
    searchBox = document.querySelector(searchBoxSelector);
    if (searchBox) break;
    await new Promise(r => setTimeout(r, 500));
  }
  
  if (!searchBox) {
    setStatus("Failed to load WhatsApp Web search.", { openHud: true });
    return;
  }
  
  // 2. Type contact name if provided
  if (contact) {
    searchBox.focus();
    document.execCommand("insertText", false, contact);
    searchBox.dispatchEvent(new Event('input', { bubbles: true }));
    
    // 3. Wait for search results and click chat
    await new Promise(r => setTimeout(r, 1500)); 
    
    const titleEl = Array.from(document.querySelectorAll('span[title]')).find(el => el.getAttribute('title').toLowerCase() === contact.toLowerCase());
    if (titleEl) {
      const clickableParent = titleEl.closest('div[role="listitem"]') || titleEl.closest('div[role="button"]');
      if (clickableParent) clickableParent.click();
      else titleEl.click();
    } else {
      const firstChat = document.querySelector('div[aria-label="Search results."] div[role="listitem"]') || 
                        document.querySelector('#pane-side div[role="listitem"]'); 
      if (firstChat) firstChat.click();
      else {
        setStatus("Could not find contact.", { openHud: true });
        return;
      }
    }
  }
  
  // 4. Wait for chat to open (message input)
  await new Promise(r => setTimeout(r, 1000));
  const messageBoxSelector = 'div[contenteditable="true"][data-tab="10"], div[contenteditable="true"][title="Type a message"]';
  const messageBox = document.querySelector(messageBoxSelector);
  if (!messageBox) {
    setStatus("Failed to open chat window.", { openHud: true });
    return;
  }
  
  // 5. Convert dataURL to Blob and trigger Paste event
  try {
    const res = await fetch(dataUrl);
    const blob = await res.blob();
    const file = new File([blob], "screenshot.png", { type: "image/png" });
    const dataTransfer = new DataTransfer();
    dataTransfer.items.add(file);
    const pasteEvent = new ClipboardEvent("paste", {
      clipboardData: dataTransfer,
      bubbles: true,
      cancelable: true
    });
    
    messageBox.focus();
    messageBox.dispatchEvent(pasteEvent);
    
    // 6. Wait for image preview and send button
    await new Promise(r => setTimeout(r, 1500));
    const sendBtn = document.querySelector('div[aria-label="Send"]') || document.querySelector('span[data-icon="send"]');
    if (sendBtn) {
      const btnParent = sendBtn.closest('div[role="button"]');
      if (btnParent) btnParent.click();
      else sendBtn.click();
      
    const successMsg = lang === "te" ? "Screenshot pampabadindi." : lang === "hi" ? "Screenshot bhej diya gaya." : "Screenshot sent.";
      setStatus(successMsg, { openHud: true });
      speak(successMsg);
      
      // Cleanup sensitive data
      chrome.storage.local.remove(["swScreenshotData", "swScreenshotContact"]);
    } else {
      setStatus("Could not find send button.", { openHud: true });
      chrome.storage.local.remove(["swScreenshotData", "swScreenshotContact"]);
    }
  } catch (err) {
    console.error("Paste automation failed", err);
    setStatus("Paste automation failed.", { openHud: true });
    chrome.storage.local.remove(["swScreenshotData", "swScreenshotContact"]);
  }
}

// -------------------- GESTURE INTEGRATION --------------------
window.soulWhisper = window.soulWhisper || {};

window.soulWhisper.startGestureMode = async function () {
  if (window.soulWhisper.gestureEnabled) return;

  try {
    window.soulWhisper.cameraStream = await navigator.mediaDevices.getUserMedia({ video: true });
    const cameraPreview = document.getElementById('sw-camera-preview');
    const video = cameraPreview?.querySelector('video');
    if (video) video.srcObject = window.soulWhisper.cameraStream;
    if (cameraPreview) cameraPreview.style.display = 'block';
  } catch (err) {
    console.warn('Camera access denied or not available', err);
    if (typeof setStatus === "function") setStatus("Gesture error: Camera access denied.", { openHud: true });
    return;
  }

  window.soulWhisper.gestureEnabled = true;

  const script = document.createElement("script");
  script.src = chrome.runtime.getURL("scripts/gesture-inject.js");
  script.id = "sw-gesture-script";
  document.head.appendChild(script);

  if (typeof setStatus === "function") setStatus("Gesture Mode Active", { openHud: true });
};

window.soulWhisper.stopGestureMode = function () {
  if (!window.soulWhisper.gestureEnabled) return;

  window.soulWhisper.gestureEnabled = false;
  window.postMessage({ type: "SW_STOP_GESTURE" }, "*");

  const script = document.getElementById("sw-gesture-script");
  if (script) script.remove();

  if (window.soulWhisper.cameraStream) {
    window.soulWhisper.cameraStream.getTracks().forEach(track => track.stop());
    window.soulWhisper.cameraStream = null;
  }

  const cameraPreview = document.getElementById('sw-camera-preview');
  const video = cameraPreview?.querySelector('video');
  if (video) video.srcObject = null;
  if (cameraPreview) cameraPreview.style.display = 'none';

  interactionLock = false;
  if (typeof setStatus === "function") setStatus("Gesture Mode Disabled", { openHud: true });

  if (settings && settings.enabled && state.system !== "running") {
    try { startRecognition(); } catch (e) { }
  }
};

window.addEventListener("message", (e) => {
  if (e.data && e.data.type === "SW_GESTURE_ERROR") {
    console.error("Gesture system error:", e.data.message);
    if (typeof setStatus === "function") setStatus("Gesture error: Camera access denied.", { openHud: true });
    window.soulWhisper.stopGestureMode();
  }

  if (e.data && e.data.type === "SW_CURSOR_MOVE") {
    if (window.soulWhisper && window.soulWhisper.virtualKeyboard && window.soulWhisper.virtualKeyboard.isActive) {
        window.soulWhisper.virtualKeyboard.handleCursorMove(e.data.x, e.data.y);
    }
  }

  if (e.data && e.data.type === "SW_GESTURE") {
    const g = e.data.gesture;
    
    // Divert gesture to Virtual Keyboard if active
    if (window.soulWhisper && window.soulWhisper.virtualKeyboard && window.soulWhisper.virtualKeyboard.isActive) {
      if (window.soulWhisper.virtualKeyboard.handleGesture(g)) {
          return;
      }
    }

    if (!window.soulWhisper.gestureEnabled) return;

    if (typeof window.soulWhisper.logActivity === "function") {
      window.soulWhisper.logActivity(g, "gesture");
    }

    const feedback = document.getElementById("sw-gesture-feedback");
    if (feedback) {
      feedback.textContent = `Gesture Detected: ${g}`;
      feedback.classList.add("show");
      setTimeout(() => feedback.classList.remove("show"), 2000);
    }

    processInput("gesture", () => {
      if (g === "Open Palm") {
        if (typeof activateSession === "function") activateSession();
      } else if (g === "Thumbs Up" || g === "Pinch Gesture") {
        if (typeof state !== "undefined" && state.awaitingChoice) {
          state.awaitingChoice.onPick(0);
        } else {
          const highlighted = document.querySelector(".sw-highlight");
          if (highlighted) {
            window.soulWhisper.executor.performAction({ el: highlighted }, "click");
          } else if (document.activeElement && document.activeElement !== document.body) {
            document.activeElement.click();
          }
        }
      } else if (g === "Swipe Left") {
        window.soulWhisper.executor.goBack();
      } else if (g === "Swipe Right") {
        history.forward();
      } else if (g === "Scroll Up") {
        window.scrollBy({ top: -400, behavior: "smooth" });
      } else if (g === "Scroll Down") {
        window.scrollBy({ top: 400, behavior: "smooth" });
      } else if (g === "Closed Fist") {
        if (typeof sleepSystem === "function") sleepSystem();
      } else if (g === "Index Finger Up" || g === "Two Fingers Up") {
        if (typeof describePageOverview === "function") describePageOverview();
      } else if (g === "Hand Circle Motion") {
        location.reload();
      }
    }, 500);
  }
});

// -------------------- RADIAL MENU INITIALIZATION --------------------
function initRadialMenu() {
  'use strict';

  // ---------- Configuration ----------
  const menuItems = [
    { action: 'voice', label: 'Voice Mode', icon: `<svg viewBox="0 0 24 24" width="20" height="20"><path fill="currentColor" d="M12 14c1.66 0 3-1.34 3-3V5c0-1.66-1.34-3-3-3S9 3.34 9 5v6c0 1.66 1.34 3 3 3z"/><path fill="currentColor" d="M17 11c0 2.76-2.24 5-5 5s-5-2.24-5-5H5c0 3.53 2.61 6.43 6 6.92V21h2v-3.08c3.39-.49 6-3.39 6-6.92h-2z"/></svg>` },
    { action: 'gesture', label: 'Gesture Mode', icon: `<svg viewBox="0 0 24 24" width="20" height="20"><path fill="currentColor" d="M9 5c0-1.1.9-2 2-2s2 .9 2 2v6h2V4c0-1.1.9-2 2-2s2 .9 2 2v10h2V7c0-1.1.9-2 2-2s2 .9 2 2v11c0 2.21-1.79 4-4 4H10c-2.21 0-4-1.79-4-4V8c0-1.1.9-2 2-2s2 .9 2 2v6h1V5zM4 14c0-.83.67-1.5 1.5-1.5S7 13.17 7 14v4c0 .83-.67 1.5-1.5 1.5S4 18.83 4 18v-4z"/></svg>` },
    { action: 'summary', label: 'Page Summary', icon: `<svg viewBox="0 0 24 24" width="20" height="20"><path fill="currentColor" d="M14 2H6c-1.1 0-2 .9-2 2v16c0 1.1.9 2 2 2h12c1.1 0 2-.9 2-2V8l-6-6zm2 16H8v-2h8v2zm0-4H8v-2h8v2zm-3-5V3.5L18.5 9H13z"/></svg>` },
    { action: 'deep', label: 'Deep Navigation', icon: `<svg viewBox="0 0 24 24" width="20" height="20"><path fill="currentColor" d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm-1 17.93c-3.95-.49-7-3.85-7-7.93 0-.62.08-1.21.21-1.79L9 15v1c0 1.1.9 2 2 2v1.93zm6.9-2.54c-.26-.81-1-1.39-1.9-1.39h-1v-3c0-.55-.45-1-1-1H8v-2h2c.55 0 1-.45 1-1V7h2c1.1 0 2-.9 2-2v-.41c2.93 1.19 5 4.06 5 7.41 0 2.08-.8 3.97-2.1 5.39z"/></svg>` },
    { action: 'language', label: 'Language', icon: `<svg viewBox="0 0 24 24" width="20" height="20"><path fill="currentColor" d="M11.99 2C6.47 2 2 6.48 2 12s4.47 10 9.99 10C17.52 22 22 17.52 22 12S17.52 2 11.99 2zm6.93 6h-2.95a15.65 15.65 0 0 0-1.38-3.56c1.84.63 3.37 1.91 4.33 3.56zM12 4.04c.83 1.2 1.48 2.53 1.91 3.96h-3.82c.43-1.43 1.08-2.76 1.91-3.96zM4.26 14C4.1 13.36 4 12.69 4 12s.1-1.36.26-2h3.38c-.08.66-.14 1.32-.14 2s.06 1.34.14 2H4.26zm.82 2h2.95c.32 1.25.78 2.45 1.38 3.56-1.84-.63-3.37-1.9-4.33-3.56zm2.95-8H5.08c.96-1.66 2.49-2.93 4.33-3.56C8.81 5.55 8.35 6.75 8.03 8zM12 19.96c-.83-1.2-1.48-2.53-1.91-3.96h3.82c-.43 1.43-1.08 2.76-1.91 3.96zM14.34 14H9.66c-.09-.66-.16-1.32-.16-2s.07-1.34.16-2h4.68c.09.66.16 1.32.16 2s-.07 1.34-.16 2zm.25 5.56c.6-1.11 1.06-2.31 1.38-3.56h2.95a15.65 15.65 0 0 1-4.33 3.56zM16.36 14c.08-.66.14-1.32.14-2s-.06-1.34-.14-2h3.38c.16.64.26 1.31.26 2s-.1 1.36-.26 2h-3.38z"/></svg>` },
    { action: 'virtual_keyboard', label: 'Virtual Keyboard', icon: `<svg viewBox="0 0 24 24" width="20" height="20"><path fill="currentColor" d="M20 5H4c-1.1 0-1.99.9-1.99 2L2 17c0 1.1.9 2 2 2h16c1.1 0 2-.9 2-2V7c0-1.1-.9-2-2-2zm-9 3h2v2h-2V8zm0 3h2v2h-2v-2zM8 8h2v2H8V8zm0 3h2v2H8v-2zm-1 2H5v-2h2v2zm0-3H5V8h2v2zm9 7H8v-2h8v2zm0-4h-2v-2h2v2zm0-3h-2V8h2v2zm3 3h-2v-2h2v2zm0-3h-2V8h2v2z"/></svg>` },
    {
      action: 'accessibility',
      label: 'Accessibility',
      icon: `<svg viewBox="0 0 24 24" width="20" height="20"><path fill="currentColor" d="M12 2c1.1 0 2 .9 2 2s-.9 2-2 2-2-.9-2-2 .9-2 2-2zm9 7h-6v13h-2v-6h-2v6H9V9H3V7h18v2z"/></svg>`
    }
  ];

  // Elements
  const orb = document.getElementById('sw-orb');
  const radialContainer = document.getElementById('sw-radial-container');
  const radialItems = document.getElementById('sw-radial-items');
  const radialSubmenu = document.getElementById('sw-radial-submenu');
  const closeBtn = document.getElementById('sw-close-radial');

  // State
  let currentRotation = 0;
  let isListening = false;
  let originalHud = document.getElementById('sw-hud');

  function applyVisualMode(mode) {
    if (mode === "colorblind") {
      document.body.style.filter = "invert(1) hue-rotate(180deg)";
    } else if (mode === "protanopia") {
      document.body.style.filter = "hue-rotate(330deg) contrast(1.2)";
    } else if (mode === "deuteranopia") {
      document.body.style.filter = "hue-rotate(90deg) contrast(1.2)";
    } else if (mode === "tritanopia") {
      document.body.style.filter = "hue-rotate(180deg) contrast(1.2)";
    } else if (mode === "reset") {
      document.body.style.filter = "none";
    }
  }

  function openAccessibilityPanel() {
    let panel = document.getElementById("sw-radial-accessibility-panel");

    if (panel) {
      if (panel.style.display === "none") {
        panel.style.display = "flex";
      } else {
        panel.style.display = "none";
      }
      return;
    }

    if (!panel) {
      panel = document.createElement("div");
      panel.id = "sw-radial-accessibility-panel";
      panel.style.cssText = `
        position: fixed;
        top: 50%;
        left: 50%;
        transform: translate(-50%, -50%);
        z-index: 999999;
        display: flex;
        flex-direction: column;
        gap: 8px;
        min-width: 260px;
        padding: 24px;
      `;

      panel.innerHTML = `
        <div class="sw-a-title">Accessibility Modes</div>
        <button class="sw-a-btn" data-mode="colorblind">Color Blind Mode</button>
        <button class="sw-a-btn" data-mode="protanopia">Protanopia Mode</button>
        <button class="sw-a-btn" data-mode="deuteranopia">Deuteranopia Mode</button>
        <button class="sw-a-btn" data-mode="tritanopia">Tritanopia Mode</button>
        <button class="sw-a-btn" data-mode="reset">Reset Vision</button>
        <button id="sw-close-accessibility" class="sw-a-btn sw-a-close">Close</button>
      `;

      document.body.appendChild(panel);

      document.getElementById("sw-close-accessibility").onclick = () => {
        panel.style.display = "none";
      };

      const btns = panel.querySelectorAll('button[data-mode]');
      btns.forEach(b => {
        b.addEventListener('click', (e) => {
          const mode = e.target.getAttribute('data-mode');
          applyVisualMode(mode);
          if (typeof setStatus === "function") setStatus(`Visual mode: ${mode}`, { openHud: true });
        });
      });
    }

    if (panel && panel.style.display !== "none") {
        panel.style.display = "flex";
    }
  }

  function notifyMicSens() {
    if (typeof setStatus === "function") setStatus("Microphone sensitivity is Auto", { openHud: true });
    if (typeof speak === "function") speak("Microphone sensitivity is auto-adjusted.");
  }



  // ---------- Build radial menu items ----------
  function buildMenu() {
    radialItems.innerHTML = '';
    menuItems.forEach((item, index) => {
      const angle = (index / menuItems.length) * 360;
      const el = document.createElement('div');
      el.className = 'sw-radial-item';
      el.setAttribute('data-action', item.action);
      el.style.setProperty('--item-rotation', angle + 'deg');
      el.innerHTML = `${item.icon}<span class="tooltip">${item.label}</span>`;
      el.addEventListener('click', (e) => {
        e.stopPropagation();

        if (item.action === 'accessibility') {
          openAccessibilityPanel();
        } else if (item.action === 'summary') {
          if (typeof describePageOverview === 'function') describePageOverview();
        } else if (item.action === 'language') {
          if (typeof cycleLanguage === 'function') cycleLanguage();
        } else if (item.action === 'deep') {
          if (typeof toggleDeepNav === 'function') toggleDeepNav();
        } else if (item.action === 'voice') {
          // Voice activation handled by orb click / standard
        } else if (item.action === 'gesture') {
          if (window.soulWhisper && window.soulWhisper.gestureEnabled) {
            window.soulWhisper.stopGestureMode();
          } else {
            window.soulWhisper.startGestureMode();
          }
        } else if (item.action === 'virtual_keyboard') {
          if (window.soulWhisper && window.soulWhisper.virtualKeyboard) {
            window.soulWhisper.virtualKeyboard.toggle();
          }
        } else {
          if (originalHud) {
            const oldBtn = originalHud.querySelector(`[data-command="${item.action}"]`);
            if (oldBtn) oldBtn.click();
          } else if (item.defaultAction) {
            item.defaultAction();
          }
        }
        updateActiveStates();
      });
      radialItems.appendChild(el);
    });
    updateItemPositions();
  }

  buildMenu();

  function updateItemPositions() {
    radialItems.style.setProperty('--rotation', currentRotation + 'deg');
  }

  radialContainer.addEventListener('wheel', (e) => {
    e.preventDefault();
    const delta = e.deltaY > 0 ? 15 : -15;
    currentRotation = (currentRotation + delta) % 360;
    updateItemPositions();
  });

  orb.addEventListener('click', (e) => {
    e.stopPropagation();
    radialContainer.classList.toggle('open');
  });

  if (closeBtn) {
    closeBtn.addEventListener('click', () => {
      radialContainer.classList.remove('open');
    });
  }

  document.addEventListener('click', (e) => {
    if (!radialContainer.contains(e.target) && !orb.contains(e.target)) {
      radialContainer.classList.remove('open');
    }
  });

  function updateActiveStates() {
    if (!originalHud) originalHud = document.getElementById('sw-hud');

    // Orb/Voice State
    const isVoiceActive = orb.getAttribute('data-state') === 'listening';
    if (isVoiceActive !== isListening) {
      isListening = isVoiceActive;
      orb.classList.toggle('listening', isListening);
    }

    // Gesture State Feedback
    const gestureBtn = document.querySelector('.sw-radial-item[data-action="gesture"]');
    if (gestureBtn) {
      if (window.soulWhisper && window.soulWhisper.gestureEnabled) {
        gestureBtn.classList.add('active');
        gestureBtn.style.boxShadow = '0 0 20px rgba(13, 148, 136, 0.8)';
      } else {
        gestureBtn.classList.remove('active');
        gestureBtn.style.boxShadow = '';
      }
    }
  }

  setInterval(updateActiveStates, 200);

  orb.style.display = 'flex';
}

function restartAssistant() {
  console.log("Assistant: Manual restart triggered.");
  stopRecognition();
  if (window.speechSynthesis) window.speechSynthesis.cancel();
  
  // Clear pending commands
  if (commandCompletionTimeout) clearTimeout(commandCompletionTimeout);

  // Reset assistant state variables
  state.session = "idle";
  state.mode = "normal";
  state.deepDepth = 0;
  state.awaitingChoice = null;
  state.lastCommand = null;
  state.lastActivationAt = 0;

  speak("Restarting assistant...");
  setStatus("Restarting...", { openHud: true });

  setTimeout(() => {
    startRecognition();
    setStatus("Assistant ready.", { openHud: true });
  }, 600);
}

// Export for other scripts
window.soulWhisper.restartAssistant = restartAssistant;

// Build Navigation Graph on load
window.addEventListener("load", () => {
    setTimeout(() => {
      if (window.soulWhisper && window.soulWhisper.navGraphBuilder) {
        window.soulWhisper.navGraphBuilder.build();
      }
    }, 2000);
});
