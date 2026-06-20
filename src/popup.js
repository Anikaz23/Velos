const MAX_BYPASS_MINUTES = 180;
const DAILY_BREAK_KEY = "dailyBreak";
const DAILY_BREAK_DURATION_MS = 2 * 60 * 60 * 1000;
const DAILY_BREAK_COOLDOWN_MS = 24 * 60 * 60 * 1000;
const AUTH_PENDING_SECRET_KEY = "hardBlockPendingTotpSecret";
const TOTP_LABEL = "Velos";
const extensionApi = globalThis.browser ?? globalThis.chrome;

const DEFAULT_SETTINGS = {
  searchOnlyRules: {
    youtube: { enabled: true },
    reddit: { enabled: true },
    amazon: { enabled: true }
  },
  hardBlock: {
    enabled: true,
    bypassMinutes: MAX_BYPASS_MINUTES,
    requireTotp: true,
    hosts: [
      "x.com",
      "twitter.com",
      "instagram.com",
      "tiktok.com",
      "facebook.com"
    ]
  },
  bypassLog: []
};

const HOST_ALIASES = Object.freeze({
  facebook: "facebook.com",
  fb: "facebook.com",
  instagram: "instagram.com",
  insta: "instagram.com",
  reddit: "reddit.com",
  tiktok: "tiktok.com",
  twitter: "twitter.com",
  x: "x.com",
  yt: "youtube.com",
  youtube: "youtube.com"
});

const blockedSitesForm = document.getElementById("blocked-sites-form");
const blockedSitesStatusNode = document.getElementById("blocked-sites-status");
const dailyBreakStatusNode = document.getElementById("daily-break-status");
const authStatusNode = document.getElementById("auth-status");
const currentHostNode = document.getElementById("current-host");
const useCurrentSiteButton = document.getElementById("use-current-site");
const takeDailyBreakButton = document.getElementById("take-daily-break");
const toggleRemoveSiteButton = document.getElementById("toggle-remove-site");
const configureAuthenticatorButton = document.getElementById("toggle-authenticator-setup");
const startAuthCheckButton = document.getElementById("start-auth-check");
const verifyAuthenticatorButton = document.getElementById("verify-authenticator");
const blockedHostInput = document.getElementById("blocked-host-input");
const removeSiteFlowNode = document.getElementById("remove-site-flow");
const removeStageAuth = document.getElementById("remove-stage-auth");
const removeStageSearch = document.getElementById("remove-stage-search");
const unlockRemoveSiteButton = document.getElementById("unlock-remove-site");
const confirmRemoveHostButton = document.getElementById("confirm-remove-host");
const cancelRemoveSiteButton = document.getElementById("cancel-remove-site");
const closeRemoveSiteButton = document.getElementById("close-remove-site");
const removeHostInput = document.getElementById("remove-host-input");
const authQrShellNode = document.getElementById("totp-qr-shell");
const authQrDisplayNode = document.getElementById("totp-qr-display");
const authStageIdle = document.getElementById("auth-stage-idle");
const authStageSecret = document.getElementById("auth-stage-secret");
const authStageVerify = document.getElementById("auth-stage-verify");
const authOtpInputs = Array.from(
  document.querySelectorAll("#auth-otp-inputs .popup-otp__digit")
);
const removeOtpInputs = Array.from(
  document.querySelectorAll("#remove-otp-inputs .popup-otp__digit")
);
const bypassLogListNode = document.getElementById("bypass-log-list");
const bypassLogEmptyNode = document.getElementById("bypass-log-empty");

let currentHost = "";
let currentSettings = null;
let removeFlowStage = "closed";
let authState = {
  pendingSecret: "",
  persistedSecret: "",
  configured: false,
  stage: "idle"
};

void init();

async function init() {
  const [settings, host] = await Promise.all([loadSettings(), getCurrentHost()]);
  currentSettings = settings;
  currentHost = host;
  hydrateState(settings);
  showBlockedSitesStatus("");
  showDailyBreakStatus("");
  showAuthStatus("");

  blockedSitesForm?.addEventListener("submit", onAddSpecificSite);
  useCurrentSiteButton?.addEventListener("click", onUseCurrentSite);
  takeDailyBreakButton?.addEventListener("click", onTakeDailyBreak);
  toggleRemoveSiteButton?.addEventListener("click", onOpenRemoveSiteFlow);
  configureAuthenticatorButton?.addEventListener("click", onConfigureAuthenticator);
  startAuthCheckButton?.addEventListener("click", onStartAuthCheck);
  verifyAuthenticatorButton?.addEventListener("click", onVerifyAuthenticator);
  unlockRemoveSiteButton?.addEventListener("click", onUnlockRemoveSiteFlow);
  confirmRemoveHostButton?.addEventListener("click", onConfirmRemoveHost);
  cancelRemoveSiteButton?.addEventListener("click", closeRemoveSiteFlow);
  closeRemoveSiteButton?.addEventListener("click", closeRemoveSiteFlow);
  installOtpGroupHandlers(authOtpInputs);
  installOtpGroupHandlers(removeOtpInputs);
  await renderDailyBreakState();
  await renderBypassLog();
  extensionApi.storage.onChanged.addListener(() => {
    void renderBypassLog();
  });
  window.setInterval(() => {
    void renderDailyBreakState();
    void renderBypassLog();
  }, 30000);
}

async function renderBypassLog() {
  if (!bypassLogListNode || !bypassLogEmptyNode) {
    return;
  }

  const [{ bypassLog = [] }, { activeBypasses = {} }] = await Promise.all([
    extensionApi.storage.sync.get({ bypassLog: [] }),
    extensionApi.storage.local.get({ activeBypasses: {} })
  ]);
  const entries = (Array.isArray(bypassLog) ? bypassLog : []).slice(0, 6);
  bypassLogListNode.replaceChildren();
  bypassLogEmptyNode.hidden = entries.length > 0;

  const now = Date.now();
  for (const entry of entries) {
    const host = normalizeHost(String(entry?.host || "")) || "unknown";
    const active = activeBypasses[host];
    const isActive =
      Boolean(active) && typeof active.expiresAt === "number" && active.expiresAt > now;

    const item = document.createElement("li");
    item.className = "popup-log__item";

    const row = document.createElement("div");
    row.className = "popup-log__row";
    const hostNode = document.createElement("span");
    hostNode.className = "popup-log__host";
    hostNode.textContent = host;
    const metaNode = document.createElement("span");
    metaNode.className = isActive
      ? "popup-log__meta popup-log__meta--active"
      : "popup-log__meta";
    metaNode.textContent = isActive
      ? `${formatDuration(active.expiresAt - now)} left`
      : formatLogTimestamp(entry?.createdAt);
    row.append(hostNode, metaNode);

    const reasonNode = document.createElement("p");
    reasonNode.className = "popup-log__reason";
    const minutes = Number(entry?.minutes) || 0;
    reasonNode.textContent = `${minutes}m — ${String(entry?.reason || "").trim()}`;

    item.append(row, reasonNode);
    bypassLogListNode.appendChild(item);
  }
}

function formatLogTimestamp(isoString) {
  const time = Date.parse(String(isoString || ""));
  if (Number.isNaN(time)) {
    return "";
  }

  const deltaMs = Date.now() - time;
  if (deltaMs < 60 * 1000) {
    return "just now";
  }
  if (deltaMs < 60 * 60 * 1000) {
    return `${Math.floor(deltaMs / 60000)}m ago`;
  }
  if (deltaMs < 24 * 60 * 60 * 1000) {
    return `${Math.floor(deltaMs / 3600000)}h ago`;
  }
  return `${Math.floor(deltaMs / 86400000)}d ago`;
}

async function onAddSpecificSite(event) {
  event.preventDefault();
  const host = normalizeHost(blockedHostInput?.value || "");
  if (!host) {
    showBlockedSitesStatus("Enter a valid host.");
    return;
  }

  await addBlockedHost(host);
}

async function onUseCurrentSite() {
  if (!currentHost) {
    showBlockedSitesStatus("Open a normal web page first, then try again.");
    return;
  }

  await addBlockedHost(currentHost);
}

async function onTakeDailyBreak() {
  const state = await loadDailyBreakState();
  const manualHosts = currentSettings?.hardBlock?.hosts || [];
  if (manualHosts.length === 0) {
    showDailyBreakStatus("Add at least one blocked site before taking a break.");
    return;
  }

  if (state.active) {
    await pauseDailyBreak(state);
    return;
  }

  if (!state.available) {
    showDailyBreakStatus(
      `Break unavailable. Try again in ${formatDuration(state.availableInMs)}.`
    );
    return;
  }

  const now = Date.now();
  const breakDurationMs = state.paused
    ? Math.max(1, state.remainingMs)
    : DAILY_BREAK_DURATION_MS;
  await extensionApi.storage.local.set({
    [DAILY_BREAK_KEY]: {
      startsAt: now,
      expiresAt: now + breakDurationMs,
      cooldownUntil: now + breakDurationMs + DAILY_BREAK_COOLDOWN_MS
    }
  });
  showDailyBreakStatus(
    state.paused
      ? `Break resumed. ${formatDuration(breakDurationMs)} available.`
      : "Break started. Manual blocked sites are open for 2 hours."
  );
  await renderDailyBreakState();
}

async function pauseDailyBreak(state) {
  const remainingMs = Math.max(0, state.activeRemainingMs);
  if (remainingMs <= 0) {
    await renderDailyBreakState();
    return;
  }

  await extensionApi.storage.local.set({
    [DAILY_BREAK_KEY]: {
      startsAt: state.startsAt || Date.now(),
      expiresAt: 0,
      cooldownUntil: 0,
      pausedAt: Date.now(),
      remainingMs
    }
  });
  showDailyBreakStatus(`Break ended. ${formatDuration(remainingMs)} saved for later.`);
  await renderDailyBreakState();
}

async function onConfigureAuthenticator() {
  if (authState.configured) {
    authState.stage = "idle";
    renderAuthState();
    return;
  }

  const existingPendingSecret = normalizeTotpSecret(authState.pendingSecret);
  const nextPendingSecret = existingPendingSecret || generateBase32Secret();
  if (!existingPendingSecret) {
    await extensionApi.storage.local.set({ [AUTH_PENDING_SECRET_KEY]: nextPendingSecret });
  }

  authState.pendingSecret = nextPendingSecret;
  authState.configured = false;
  authState.stage = "secret";
  clearOtpGroup(authOtpInputs);
  renderAuthState();
  showAuthStatus("");
}

async function onStartAuthCheck() {
  if (authState.configured) {
    return;
  }

  if (!authState.pendingSecret) {
    await onConfigureAuthenticator();
  }

  authState.stage = "verify";
  clearOtpGroup(authOtpInputs);
  renderAuthState();
  showAuthStatus("");
  authOtpInputs[0]?.focus();
}

async function onVerifyAuthenticator() {
  const secretToVerify =
    normalizeTotpSecret(authState.pendingSecret) ||
    normalizeTotpSecret(authState.persistedSecret);
  if (!secretToVerify) {
    showAuthStatus("Set up authentication first.");
    return;
  }

  const enteredCode = readOtpGroup(authOtpInputs);
  if (enteredCode.length !== 6) {
    showAuthStatus("Enter 6 digits.");
    return;
  }

  const verified = await verifyTotpCode(secretToVerify, enteredCode);
  if (!verified) {
    clearOtpGroup(authOtpInputs);
    authState.stage = "verify";
    renderAuthState();
    authOtpInputs[0]?.focus();
    showAuthStatus("Code didn't match.");
    return;
  }

  authState.persistedSecret = secretToVerify;
  authState.pendingSecret = "";
  authState.configured = true;
  authState.stage = "idle";
  await extensionApi.storage.local.set({ hardBlockTotpSecret: authState.persistedSecret });
  await extensionApi.storage.local.remove(AUTH_PENDING_SECRET_KEY);
  currentSettings = {
    ...currentSettings,
    hardBlock: {
      ...(currentSettings?.hardBlock || {}),
      totpSecret: authState.persistedSecret,
      pendingTotpSecret: ""
    }
  };
  renderAuthState();
  showAuthStatus("Verified.");
  window.setTimeout(() => {
    if (authStatusNode.textContent === "Verified.") {
      showAuthStatus("");
    }
  }, 1200);
}

function hydrateState(settings) {
  currentSettings = settings;
  currentHostNode.textContent = currentHost || "No active web page";
  authState = {
    pendingSecret: settings.hardBlock.pendingTotpSecret || "",
    persistedSecret: settings.hardBlock.totpSecret || "",
    configured: Boolean(settings.hardBlock.totpSecret),
    stage:
      settings.hardBlock.totpSecret
        ? "idle"
        : settings.hardBlock.pendingTotpSecret
          ? "secret"
          : "idle"
  };
  renderRemoveSiteFlow();
  renderAuthState();
}

function renderAuthState() {
  const pendingSecret = normalizeTotpSecret(authState.pendingSecret);
  const showQr = Boolean(pendingSecret) && !authState.configured;

  renderTotpQr(showQr ? pendingSecret : "");
  authQrShellNode.hidden = !showQr;
  authStageIdle.hidden = authState.stage !== "idle";
  authStageSecret.hidden = authState.stage !== "secret";
  authStageVerify.hidden = authState.stage !== "verify";

  configureAuthenticatorButton.textContent = authState.configured ? "Configured" : "Configure";
  configureAuthenticatorButton.classList.toggle("popup-button--success", authState.configured);
  configureAuthenticatorButton.disabled = authState.configured;

  startAuthCheckButton.textContent = "Verify";
  startAuthCheckButton.classList.remove("popup-button--success");
  startAuthCheckButton.disabled = false;
}

function renderRemoveSiteFlow() {
  if (!removeSiteFlowNode || !removeStageAuth || !removeStageSearch) {
    return;
  }

  removeSiteFlowNode.hidden = removeFlowStage === "closed";
  removeStageAuth.hidden = removeFlowStage !== "auth";
  removeStageSearch.hidden = removeFlowStage !== "search";
}

async function renderDailyBreakState() {
  if (!takeDailyBreakButton) {
    return;
  }

  const state = await loadDailyBreakState();
  const manualHosts = currentSettings?.hardBlock?.hosts || [];

  if (manualHosts.length === 0) {
    takeDailyBreakButton.disabled = true;
    takeDailyBreakButton.textContent = "Add blocked sites first";
    return;
  }

  if (state.active) {
    takeDailyBreakButton.disabled = false;
    takeDailyBreakButton.textContent = `End break (${formatDuration(state.activeRemainingMs)} left)`;
    return;
  }

  if (state.paused) {
    takeDailyBreakButton.disabled = false;
    takeDailyBreakButton.textContent = `Resume break (${formatDuration(state.remainingMs)} left)`;
    return;
  }

  if (!state.available) {
    takeDailyBreakButton.disabled = true;
    takeDailyBreakButton.textContent = `Next in ${formatDuration(state.availableInMs)}`;
    return;
  }

  takeDailyBreakButton.disabled = false;
  takeDailyBreakButton.textContent = "Take a break";
}

function installOtpGroupHandlers(inputs) {
  for (const input of inputs) {
    input.addEventListener("input", (event) => {
      const target = event.currentTarget;
      if (!(target instanceof HTMLInputElement)) {
        return;
      }

      const sanitized = target.value.replace(/\D/g, "").slice(-1);
      target.value = sanitized;
      if (!sanitized) {
        return;
      }

      const index = Number(target.dataset.otpIndex);
      inputs[index + 1]?.focus();
      inputs[index + 1]?.select();
    });

    input.addEventListener("keydown", (event) => {
      const target = event.currentTarget;
      if (!(target instanceof HTMLInputElement)) {
        return;
      }

      const index = Number(target.dataset.otpIndex);
      if (event.key === "Backspace" && !target.value && index > 0) {
        inputs[index - 1]?.focus();
      }

      if (event.key === "ArrowLeft" && index > 0) {
        event.preventDefault();
        inputs[index - 1]?.focus();
      }

      if (event.key === "ArrowRight" && index < inputs.length - 1) {
        event.preventDefault();
        inputs[index + 1]?.focus();
      }
    });

    input.addEventListener("paste", (event) => {
      event.preventDefault();
      const pasted = event.clipboardData?.getData("text")?.replace(/\D/g, "").slice(0, 6) || "";
      if (!pasted) {
        return;
      }

      fillOtpGroup(inputs, pasted);
    });
  }
}

function fillOtpGroup(inputs, value) {
  const digits = value.split("");
  for (const [index, input] of inputs.entries()) {
    input.value = digits[index] || "";
  }

  const focusIndex = Math.min(digits.length, inputs.length - 1);
  inputs[focusIndex]?.focus();
}

function clearOtpGroup(inputs) {
  for (const input of inputs) {
    input.value = "";
  }
}

function readOtpGroup(inputs) {
  return inputs.map((input) => input.value.replace(/\D/g, "")).join("");
}

function renderTotpQr(secret) {
  if (!authQrDisplayNode) {
    return;
  }

  authQrDisplayNode.replaceChildren();
  if (!secret || typeof qrcode !== "function") {
    return;
  }

  try {
    const qr = qrcode(0, "M");
    qr.addData(buildTotpUri(secret), "Byte");
    qr.make();
    authQrDisplayNode.innerHTML = qr.createSvgTag({
      cellSize: 8,
      margin: 0,
      scalable: true,
      alt: { text: "TOTP QR code" },
      title: { text: "Velos TOTP QR code" }
    });
  } catch {
    showAuthStatus("QR unavailable.");
  }
}

function buildTotpUri(secret) {
  const label = encodeURIComponent(TOTP_LABEL);
  return `otpauth://totp/${label}?secret=${secret}&issuer=${label}&algorithm=SHA1&digits=6&period=30`;
}

async function getCurrentHost() {
  const [tab] = await extensionApi.tabs.query({ active: true, currentWindow: true });
  if (!tab?.url) {
    return "";
  }

  try {
    const url = new URL(tab.url);
    if (!/^https?:$/.test(url.protocol)) {
      return "";
    }
    return url.hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
}

async function loadSettings() {
  const [stored, local] = await Promise.all([
    extensionApi.storage.sync.get(DEFAULT_SETTINGS),
    extensionApi.storage.local.get({
      hardBlockTotpSecret: "",
      [AUTH_PENDING_SECRET_KEY]: ""
    })
  ]);
  return {
    searchOnlyRules: normalizeSearchOnlyRules(stored.searchOnlyRules),
    hardBlock: {
      ...DEFAULT_SETTINGS.hardBlock,
      ...(stored.hardBlock || {}),
      enabled: true,
      bypassMinutes: MAX_BYPASS_MINUTES,
      requireTotp: true,
      totpSecret: local.hardBlockTotpSecret || "",
      pendingTotpSecret: local[AUTH_PENDING_SECRET_KEY] || ""
    },
    bypassLog: stored.bypassLog || []
  };
}

async function loadDailyBreakState() {
  const { [DAILY_BREAK_KEY]: stored = null } = await extensionApi.storage.local.get({
    [DAILY_BREAK_KEY]: null
  });
  if (!stored || typeof stored !== "object") {
    return {
      active: false,
      paused: false,
      available: true,
      startsAt: 0,
      activeRemainingMs: 0,
      remainingMs: 0,
      availableInMs: 0
    };
  }

  const now = Date.now();
  const remainingMs = Number(stored.remainingMs) || 0;
  if (remainingMs > 0) {
    return {
      active: false,
      paused: true,
      available: true,
      startsAt: Number(stored.startsAt) || 0,
      activeRemainingMs: 0,
      remainingMs,
      availableInMs: 0
    };
  }

  if (
    typeof stored.startsAt !== "number" ||
    typeof stored.expiresAt !== "number" ||
    typeof stored.cooldownUntil !== "number"
  ) {
    await extensionApi.storage.local.remove(DAILY_BREAK_KEY);
    return {
      active: false,
      paused: false,
      available: true,
      startsAt: 0,
      activeRemainingMs: 0,
      remainingMs: 0,
      availableInMs: 0
    };
  }

  if (now < stored.expiresAt) {
    return {
      active: true,
      paused: false,
      available: false,
      startsAt: stored.startsAt,
      activeRemainingMs: stored.expiresAt - now,
      remainingMs: 0,
      availableInMs: stored.cooldownUntil - now
    };
  }

  if (now < stored.cooldownUntil) {
    return {
      active: false,
      paused: false,
      available: false,
      startsAt: stored.startsAt,
      activeRemainingMs: 0,
      remainingMs: 0,
      availableInMs: stored.cooldownUntil - now
    };
  }

  await extensionApi.storage.local.remove(DAILY_BREAK_KEY);
  return {
    active: false,
    paused: false,
    available: true,
    startsAt: 0,
    activeRemainingMs: 0,
    remainingMs: 0,
    availableInMs: 0
  };
}

async function clearBypassesForHosts(hosts) {
  const { activeBypasses = {} } = await extensionApi.storage.local.get({ activeBypasses: {} });
  const normalizedHosts = Array.from(
    new Set((Array.isArray(hosts) ? hosts : []).map((host) => normalizeHost(host)).filter(Boolean))
  );

  if (normalizedHosts.length === 0) {
    return;
  }

  let changed = false;

  for (const key of Object.keys(activeBypasses)) {
    const normalizedKey = normalizeHost(key);
    if (
      normalizedHosts.some(
        (host) => normalizedKey === host || normalizedKey.endsWith(`.${host}`)
      )
    ) {
      delete activeBypasses[key];
      changed = true;
    }
  }

  if (changed) {
    await extensionApi.storage.local.set({ activeBypasses });
  }
}

function parseBlockedHosts(value) {
  return Array.from(
    new Set(
      String(value || "")
        .split(/[\n,]/)
        .map((entry) => normalizeHost(entry))
        .filter(Boolean)
    )
  ).sort();
}

async function addBlockedHost(host) {
  const normalizedHost = normalizeHost(host);
  if (!normalizedHost) {
    showBlockedSitesStatus("Enter a valid host.");
    return;
  }

  const current = await loadSettings();
  const currentHosts = Array.isArray(current?.hardBlock?.hosts)
    ? current.hardBlock.hosts.map((entry) => normalizeHost(entry)).filter(Boolean)
    : [];

  if (currentHosts.includes(normalizedHost)) {
    if (blockedHostInput) {
      blockedHostInput.value = "";
    }
    showBlockedSitesStatus(`${normalizedHost} is already blocked.`);
    return;
  }

  const nextHosts = Array.from(new Set([...currentHosts, normalizedHost])).sort();
  closeRemoveSiteFlow();
  clearOtpGroup(removeOtpInputs);
  await persistBlockedHosts(nextHosts, `${normalizedHost} added.`);
}

async function persistBlockedHosts(hosts, successMessage) {
  const current = await loadSettings();
  const previousHosts = Array.isArray(current?.hardBlock?.hosts)
    ? current.hardBlock.hosts.map((host) => normalizeHost(host)).filter(Boolean)
    : [];
  const nextHosts = Array.from(
    new Set((Array.isArray(hosts) ? hosts : []).map((host) => normalizeHost(host)).filter(Boolean))
  ).sort();

  const settings = {
    searchOnlyRules: {
      youtube: { enabled: true },
      reddit: { enabled: true },
      amazon: { enabled: true }
    },
    hardBlock: {
      enabled: true,
      bypassMinutes: MAX_BYPASS_MINUTES,
      requireTotp: true,
      hosts: nextHosts
    },
    bypassLog: current.bypassLog || []
  };

  await extensionApi.storage.sync.set(settings);
  await clearBypassesForHosts([...previousHosts, ...nextHosts]);
  currentSettings = {
    ...currentSettings,
    ...settings,
    hardBlock: {
      ...settings.hardBlock,
      totpSecret: current.hardBlock.totpSecret || "",
      pendingTotpSecret: current.hardBlock.pendingTotpSecret || ""
    }
  };

  if (blockedHostInput) {
    blockedHostInput.value = "";
  }

  renderRemoveSiteFlow();
  showBlockedSitesStatus(successMessage);
  await renderDailyBreakState();
}

function onOpenRemoveSiteFlow() {
  if (!authState.configured || !normalizeTotpSecret(authState.persistedSecret)) {
    showBlockedSitesStatus("Configure authentication before removing blocked sites.");
    return;
  }

  const manualHosts = Array.isArray(currentSettings?.hardBlock?.hosts)
    ? currentSettings.hardBlock.hosts.map((host) => normalizeHost(host)).filter(Boolean)
    : [];
  if (manualHosts.length === 0) {
    showBlockedSitesStatus("Add blocked sites first.");
    return;
  }

  removeFlowStage = "auth";
  clearOtpGroup(removeOtpInputs);
  if (removeHostInput) {
    removeHostInput.value = "";
  }
  renderRemoveSiteFlow();
  showBlockedSitesStatus("");
  removeOtpInputs[0]?.focus();
}

async function onUnlockRemoveSiteFlow() {
  const secret = normalizeTotpSecret(authState.persistedSecret);
  if (!secret) {
    showBlockedSitesStatus("Configure authentication before removing blocked sites.");
    return;
  }

  const enteredCode = readOtpGroup(removeOtpInputs);
  if (enteredCode.length !== 6) {
    showBlockedSitesStatus("Enter 6 digits to continue.");
    return;
  }

  const verified = await verifyTotpCode(secret, enteredCode);
  if (!verified) {
    clearOtpGroup(removeOtpInputs);
    renderRemoveSiteFlow();
    removeOtpInputs[0]?.focus();
    showBlockedSitesStatus("Code didn't match.");
    return;
  }

  removeFlowStage = "search";
  clearOtpGroup(removeOtpInputs);
  renderRemoveSiteFlow();
  showBlockedSitesStatus("");
  removeHostInput?.focus();
}

async function onConfirmRemoveHost() {
  const targetHost = normalizeHost(removeHostInput?.value || "");

  if (!targetHost) {
    showBlockedSitesStatus("Enter a valid host to remove.");
    return;
  }

  const current = await loadSettings();
  const currentHosts = Array.isArray(current?.hardBlock?.hosts)
    ? current.hardBlock.hosts.map((host) => normalizeHost(host)).filter(Boolean)
    : [];

  if (!currentHosts.includes(targetHost)) {
    showBlockedSitesStatus("That site isn't currently blocked.");
    return;
  }

  const nextHosts = currentHosts.filter((host) => host !== targetHost);

  closeRemoveSiteFlow();
  await persistBlockedHosts(nextHosts, `${targetHost} removed.`);
}

function closeRemoveSiteFlow() {
  removeFlowStage = "closed";
  clearOtpGroup(removeOtpInputs);
  if (removeHostInput) {
    removeHostInput.value = "";
  }
  renderRemoveSiteFlow();
}

function normalizeHost(value) {
  const trimmed = value.trim().toLowerCase();
  if (!trimmed) {
    return "";
  }

  try {
    const candidate = trimmed.includes("://") ? trimmed : `https://${trimmed}`;
    const url = new URL(candidate);
    return applyHostAlias(url.hostname.replace(/^www\./, ""));
  } catch {
    return applyHostAlias(trimmed.replace(/^www\./, "").replace(/\/.*$/, ""));
  }
}

function applyHostAlias(host) {
  return HOST_ALIASES[host] || host;
}

function normalizeTotpSecret(value) {
  return String(value || "")
    .toUpperCase()
    .replace(/[^A-Z2-7]/g, "");
}

function generateBase32Secret() {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  const bytes = crypto.getRandomValues(new Uint8Array(20));
  let secret = "";
  for (const byte of bytes) {
    secret += alphabet[byte % alphabet.length];
  }
  return secret;
}

function normalizeSearchOnlyRules(storedRules = {}) {
  return {
    youtube: { enabled: true },
    reddit: { enabled: true },
    amazon: { enabled: true }
  };
}

function formatDuration(durationMs) {
  const totalMinutes = Math.max(1, Math.ceil(durationMs / 60000));
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (hours && minutes) {
    return `${hours}h ${minutes}m`;
  }
  if (hours) {
    return `${hours}h`;
  }
  return `${minutes}m`;
}

async function verifyTotpCode(secret, code) {
  const normalizedCode = code.replace(/\s+/g, "");
  if (!/^\d{6}$/.test(normalizedCode)) {
    return false;
  }

  const timestamp = Math.floor(Date.now() / 1000);
  for (const offset of [-30, 0, 30]) {
    const candidate = await generateTotp(secret, timestamp + offset);
    if (candidate === normalizedCode) {
      return true;
    }
  }

  return false;
}

async function generateTotp(secret, timestampSeconds) {
  const secretBytes = decodeBase32(secret);
  const counter = Math.floor(timestampSeconds / 30);
  const counterBytes = new ArrayBuffer(8);
  const view = new DataView(counterBytes);
  view.setUint32(4, counter, false);

  const key = await crypto.subtle.importKey(
    "raw",
    secretBytes,
    { name: "HMAC", hash: "SHA-1" },
    false,
    ["sign"]
  );
  const signature = new Uint8Array(
    await crypto.subtle.sign("HMAC", key, counterBytes)
  );
  const offset = signature[signature.length - 1] & 0x0f;
  const binary =
    ((signature[offset] & 0x7f) << 24) |
    ((signature[offset + 1] & 0xff) << 16) |
    ((signature[offset + 2] & 0xff) << 8) |
    (signature[offset + 3] & 0xff);

  return String(binary % 1_000_000).padStart(6, "0");
}

function decodeBase32(value) {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  const normalized = value.toUpperCase().replace(/[^A-Z2-7]/g, "");
  let bits = "";
  for (const character of normalized) {
    const index = alphabet.indexOf(character);
    if (index === -1) {
      throw new Error("Invalid Base32 secret");
    }
    bits += index.toString(2).padStart(5, "0");
  }

  const bytes = [];
  for (let index = 0; index + 8 <= bits.length; index += 8) {
    bytes.push(Number.parseInt(bits.slice(index, index + 8), 2));
  }
  return new Uint8Array(bytes);
}

function showBlockedSitesStatus(message) {
  blockedSitesStatusNode.textContent = message;
  blockedSitesStatusNode.hidden = !message;
}

function showDailyBreakStatus(message) {
  dailyBreakStatusNode.textContent = message;
  dailyBreakStatusNode.hidden = !message;
}

function showAuthStatus(message) {
  authStatusNode.textContent = message;
  authStatusNode.hidden = !message;
}
