const STORAGE_KEY = "soulWhisperSettings";

const $ = (id) => document.getElementById(id);
const statusEl = $("status");

function setStatus(text) {
  statusEl.textContent = text || "";
}

async function getSettings() {
  const out = await chrome.storage.sync.get(STORAGE_KEY);
  return out?.[STORAGE_KEY] || {};
}

async function setSettings(next) {
  const current = await getSettings();
  const merged = { ...current, ...(next || {}) };
  await chrome.storage.sync.set({ [STORAGE_KEY]: merged });
  return merged;
}

async function hydrate() {
  const s = await getSettings();
  $("enabled").checked = s.enabled !== false; // default true
  $("wakeWord").value = s.wakeWord || "thalaiva";
  $("visualMode").value = s.visualMode || "none";
  console.log(`Popup: Initial wake word loaded = ${$("wakeWord").value}`);
}

async function notifyActiveTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id) return;
  try {
    await chrome.tabs.sendMessage(tab.id, { type: "SW_SETTINGS_UPDATED" });
  } catch {
    // If content script isn't ready, user can press Inject/Start
  }
}

$("save").addEventListener("click", async () => {
  const enabled = $("enabled").checked;
  const wakeWord = ($("wakeWord").value || "").trim().toLowerCase() || "thalaiva";
  const visualMode = $("visualMode").value || "none";
  await setSettings({ enabled, wakeWord, visualMode });
  console.log(`Popup: Saved wake word = ${wakeWord}`);
  setStatus("Saved.");
  notifyActiveTab();
});

$("activate").addEventListener("click", async () => {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id) return;
  // Content scripts are already declared in manifest; this is just a “poke” to refresh state.
  try {
    await chrome.tabs.sendMessage(tab.id, { type: "SW_SETTINGS_UPDATED" });
    setStatus("Started (if enabled).");
  } catch {
    setStatus("Open/refresh the page once, then try again.");
  }
});

hydrate().catch(() => setStatus("Failed to load settings."));
