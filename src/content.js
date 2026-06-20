const MAX_BYPASS_MINUTES = 180;
const DAILY_BREAK_KEY = "dailyBreak";
const YOUTUBE_FOCUS_SESSION_KEY = "youtubeFocusSession";
const YOUTUBE_FOCUS_IDLE_MS = 20 * 60 * 1000;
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

const SITE_RULES = [
  {
    key: "youtube",
    name: "YouTube",
    hosts: ["youtube.com", "www.youtube.com", "m.youtube.com"],
    apply(pageType) {
      document.documentElement.dataset.focusMode = `youtube-${pageType}`;
      injectSiteStyle("focus-youtube-style", youtubeCss());
      if (pageType === "blocked-surface") {
        mountSearchOverlay({
          siteKey: this.key,
          siteName: "YouTube",
          fallbackBrandMarkup: `
            <div class="focus-search-overlay__brand-mark focus-search-overlay__brand-mark--youtube">
              <span class="focus-search-overlay__play"></span>
            </div>
            <span class="focus-search-overlay__brand-label">YouTube</span>
          `,
          placeholder: "Search YouTube",
          actionUrl: "https://www.youtube.com/results",
          queryFieldName: "search_query",
          theme: "youtube"
        });
        return;
      }
      removeSearchOverlay();
      removeSurfaceNote();
    },
    refresh(pageType) {
      pruneYouTubeChrome(pageType);
    }
  },
  {
    key: "amazon",
    name: "Amazon",
    hosts: ["amazon.com", "www.amazon.com", "smile.amazon.com", "m.amazon.com", "amazon.ca", "www.amazon.ca"],
    apply(pageType) {
      document.documentElement.dataset.focusMode = `amazon-${pageType}`;
      injectSiteStyle("focus-amazon-style", amazonCss());
      if (pageType === "blocked-surface") {
        mountSearchOverlay({
          siteKey: this.key,
          siteName: "Amazon",
          brandSelectors: [
            "#nav-logo .nav-logo-link",
            "#nav-logo-sprites",
            "a[aria-label='Amazon']"
          ],
          fallbackBrandMarkup: `
            <div class="focus-search-overlay__brand-amazon">
              <span class="focus-search-overlay__brand-label focus-search-overlay__brand-label--amazon">amazon</span>
              <span class="focus-search-overlay__brand-smile" aria-hidden="true"></span>
            </div>
          `,
          placeholder: "Search Amazon",
          actionUrl: "/s",
          queryFieldName: "k",
          theme: "amazon",
          submitLabel: "Search"
        });
        return;
      }
      removeSearchOverlay();
      removeSurfaceNote();
    },
    refresh(pageType) {
      pruneAmazonChrome(pageType);
    }
  },
  {
    key: "reddit",
    name: "Reddit",
    hosts: ["reddit.com", "www.reddit.com", "new.reddit.com", "old.reddit.com"],
    apply(pageType) {
      document.documentElement.dataset.focusMode = `reddit-${pageType}`;
      injectSiteStyle("focus-reddit-style", redditCss());
      if (pageType === "blocked-surface") {
        mountSearchOverlay({
          siteKey: this.key,
          siteName: "Reddit",
          brandSelectors: [
            "a#reddit-logo",
            "[data-testid='reddit-logo']",
            "header a[href='/'] svg",
            "header a[href='/'] img[alt*='Reddit']"
          ],
          fallbackBrandMarkup: `
            <div class="focus-search-overlay__brand-mark focus-search-overlay__brand-mark--reddit"></div>
            <span class="focus-search-overlay__brand-label focus-search-overlay__brand-label--reddit">reddit</span>
          `,
          placeholder: "Search Reddit posts",
          actionUrl: "https://www.reddit.com/search/",
          queryFieldName: "q",
          extraFields: [{ name: "type", value: "posts" }],
          theme: "reddit"
        });
        return;
      }
      removeSearchOverlay();
      removeSurfaceNote();
    },
    refresh(pageType) {
      pruneRedditChrome(pageType);
    }
  }
];

let activeSiteKey = "";
let lastStateKey = "";
let enforceQueued = false;
let overlayInputFocusedOnce = false;
let overlayDraft = { siteKey: "", query: "" };
let observedUrl = window.location.href;
let navigationHooksInstalled = false;
let overlayDelegatesInstalled = false;
let pageBridgeInstalled = false;
let hardBlockExpiryTimer = 0;
let dailyBreakExpiryTimer = 0;

const YOUTUBE_FOCUS_TUTORIAL_TERMS = Object.freeze([
  "course",
  "debug",
  "debugging",
  "docs",
  "documentation",
  "explained",
  "guide",
  "lesson",
  "lecture",
  "learn",
  "programming",
  "project",
  "tutorial",
  "walkthrough"
]);

const YOUTUBE_FOCUS_DRIFT_TERMS = Object.freeze([
  "drama",
  "highlights",
  "interview",
  "meme",
  "music",
  "news",
  "podcast",
  "prank",
  "ranking",
  "reaction",
  "shorts",
  "trailer",
  "vlog"
]);

const YOUTUBE_FOCUS_STOP_WORDS = Object.freeze([
  "about",
  "after",
  "again",
  "and",
  "are",
  "basics",
  "beginner",
  "best",
  "build",
  "for",
  "from",
  "how",
  "into",
  "learn",
  "learning",
  "the",
  "this",
  "to",
  "using",
  "with",
  "your"
]);

const FALLBACK_HARD_BLOCK_QUOTE = Object.freeze({
  text: "Dreams do not work unless you do.",
  author: "John C. Maxwell"
});

const REDDIT_ADULT_COMMUNITY_KEYWORDS = Object.freeze([
  "gonewild",
  "hentai",
  "nsfw",
  "onlyfans",
  "rule34"
]);

const REDDIT_NSFW_CACHE_KEY = "redditNsfwCommunityCache";
const REDDIT_NSFW_CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const REDDIT_NSFW_CACHE_MAX_ENTRIES = 500;
const redditOver18Lookups = new Map();
const confirmedNsfwRedditCommunities = new Set();

const REDDIT_NSFW_BADGE_LABELS = Object.freeze(["18+", "mature", "nsfl", "nsfw"]);

const REDDIT_NSFW_FLAG_SELECTOR = [
  "[aria-label*='NSFW' i]",
  "[aria-label*='NSFL' i]",
  "[title*='NSFW' i]",
  "[title*='NSFL' i]",
  "[data-testid*='nsfw' i]",
  "[data-testid*='mature' i]",
  "[data-testid*='nsfl' i]",
  "[class*='nsfw' i]",
  "[id*='nsfw' i]"
].join(", ");

const REDDIT_BADGE_SELECTOR = [
  "faceplate-badge",
  "[data-testid*='badge' i]",
  "[class*='badge' i]",
  "[id*='badge' i]"
].join(", ");

init();

async function init() {
  installNavigationHooks();
  installOverlayDelegates();
  installPageNavigationBridge();
  await enforceCurrentState();

  const schedule = () => {
    scheduleEnforce();
  };

  window.addEventListener("yt-navigate-finish", schedule);
  window.addEventListener("focusmode-locationchange", schedule);
  window.addEventListener("popstate", schedule);
  window.addEventListener("hashchange", schedule);
  window.addEventListener("pageshow", schedule);
  extensionApi.storage.onChanged.addListener(() => {
    scheduleEnforce();
  });

  const observer = new MutationObserver(() => {
    if (window.location.href !== observedUrl) {
      observedUrl = window.location.href;
      scheduleEnforce();
      return;
    }

    if (shouldRefreshSiteOnMutation(activeSiteKey)) {
      scheduleEnforce();
    }
  });

  observer.observe(document.documentElement, {
    childList: true,
    subtree: true
  });
}

function shouldRefreshSiteOnMutation(siteKey) {
  return siteKey === "youtube" || siteKey === "reddit" || siteKey === "amazon";
}

async function enforceCurrentState() {
  const settings = await loadSettings();
  const site = getSiteRule();
  const hostname = window.location.hostname;
  const hardBlockMatch = await getHardBlockMatch(hostname, settings.hardBlock);
  const dailyBreakState = await loadDailyBreakState();
  const dailyBreakActive = dailyBreakState.active;
  const hardBlocked =
    hardBlockMatch.type === "adult" ||
    (hardBlockMatch.type === "manual" && !dailyBreakActive);
  const youtubeFocusRequired =
    hardBlockMatch.type === "manual" &&
    !dailyBreakActive &&
    isYouTubeHost(window.location.hostname);
  const youtubeFocusSession = youtubeFocusRequired
    ? await loadYouTubeFocusSession()
    : null;
  const activeBypass =
    hardBlocked &&
    !youtubeFocusRequired &&
    hardBlockMatch.type === "manual" &&
    hardBlockMatch.key
      ? await getActiveBypass(hardBlockMatch.key)
      : null;
  const bypassActive = Boolean(activeBypass);
  const authConfigured = Boolean(settings.hardBlock.totpSecret);
  const siteModeEnabled = Boolean(site && isSearchOnlyEnabled(site, settings));
  const pageType = siteModeEnabled
    ? getPageType(
        site.key,
        window.location.pathname,
        window.location.search,
        window.location.hostname
      )
    : "none";
  const stateKey = [
    hostname,
    window.location.pathname,
    window.location.search,
    hardBlocked ? "hard-blocked" : "not-blocked",
    bypassActive ? "bypass-on" : "bypass-off",
    dailyBreakActive ? "break-on" : "break-off",
    hardBlockMatch.type,
    youtubeFocusRequired ? "yt-focus-on" : "yt-focus-off",
    youtubeFocusSession?.goal || "no-yt-goal",
    youtubeFocusSession?.expiresAt || 0,
    authConfigured ? "auth-on" : "auth-off",
    `max-${settings.hardBlock.bypassMinutes}`,
    site?.key || "no-site",
    pageType,
    siteModeEnabled ? "site-on" : "site-off"
  ].join("|");

  document.documentElement.classList.add("focus-mode-active");

  if (stateKey === lastStateKey) {
    if (youtubeFocusRequired) {
      await applyYouTubeFocusUnlock(settings.hardBlock, youtubeFocusSession);
      return;
    }
    if (!hardBlocked && siteModeEnabled) {
      site?.refresh?.(pageType);
    }
    return;
  }

  lastStateKey = stateKey;

  if (youtubeFocusRequired) {
    clearHardBlockExpiryTimer();
    clearDailyBreakExpiryTimer();
    removeSearchOverlay();
    removeHardBlockOverlay();
    await applyYouTubeFocusUnlock(settings.hardBlock, youtubeFocusSession);
    return;
  }

  if (hardBlocked && !activeBypass) {
    clearHardBlockExpiryTimer();
    clearDailyBreakExpiryTimer();
    removeSearchOverlay();
    removeSurfaceNote();
    removeYouTubeFocusOverlay();
    const quote = await requestHardBlockQuote();
    applyHardBlockOverlay(settings.hardBlock, quote, {
      blockType: hardBlockMatch.type
    });
    return;
  }

  if (activeBypass?.expiresAt) {
    scheduleHardBlockExpiry(activeBypass.expiresAt);
  } else {
    clearHardBlockExpiryTimer();
  }

  if (dailyBreakActive) {
    scheduleDailyBreakExpiry(dailyBreakState.expiresAt);
  } else {
    clearDailyBreakExpiryTimer();
  }

  removeHardBlockOverlay();
  removeYouTubeFocusOverlay();

  if (!site || !isSearchOnlyEnabled(site, settings)) {
    clearSiteMode();
    return;
  }

  activeSiteKey = site.key;
  site.apply(pageType);
  site.refresh?.(pageType);
}

function scheduleEnforce() {
  if (enforceQueued) {
    return;
  }

  enforceQueued = true;
  requestAnimationFrame(() => {
    enforceQueued = false;
    void enforceCurrentState();
  });
}

function scheduleHardBlockExpiry(expiresAt) {
  clearHardBlockExpiryTimer();
  const delay = Math.max(0, Number(expiresAt) - Date.now());
  hardBlockExpiryTimer = window.setTimeout(() => {
    hardBlockExpiryTimer = 0;
    lastStateKey = "";
    void enforceCurrentState();
  }, delay + 50);
}

function clearHardBlockExpiryTimer() {
  if (!hardBlockExpiryTimer) {
    return;
  }

  window.clearTimeout(hardBlockExpiryTimer);
  hardBlockExpiryTimer = 0;
}

function scheduleDailyBreakExpiry(expiresAt) {
  clearDailyBreakExpiryTimer();
  const delay = Math.max(0, Number(expiresAt) - Date.now());
  dailyBreakExpiryTimer = window.setTimeout(() => {
    dailyBreakExpiryTimer = 0;
    lastStateKey = "";
    void enforceCurrentState();
  }, delay + 50);
}

function clearDailyBreakExpiryTimer() {
  if (!dailyBreakExpiryTimer) {
    return;
  }

  window.clearTimeout(dailyBreakExpiryTimer);
  dailyBreakExpiryTimer = 0;
}

function installNavigationHooks() {
  if (navigationHooksInstalled) {
    return;
  }

  navigationHooksInstalled = true;

  const dispatchLocationChange = () => {
    window.dispatchEvent(new Event("focusmode-locationchange"));
  };

  const originalPushState = history.pushState.bind(history);
  history.pushState = function pushState(...args) {
    const result = originalPushState(...args);
    dispatchLocationChange();
    return result;
  };

  const originalReplaceState = history.replaceState.bind(history);
  history.replaceState = function replaceState(...args) {
    const result = originalReplaceState(...args);
    dispatchLocationChange();
    return result;
  };
}

function installOverlayDelegates() {
  if (overlayDelegatesInstalled) {
    return;
  }

  overlayDelegatesInstalled = true;

  document.addEventListener(
    "click",
    (event) => {
      if (!(event.target instanceof Element)) {
        return;
      }

      const toggle = event.target.closest("#focus-hard-block-toggle");
      if (toggle) {
        event.preventDefault();
        const overlay = document.getElementById("focus-hard-block-overlay");
        if (overlay) {
          toggleHardBlockDrawer(overlay);
        }
        return;
      }

      const button = event.target.closest("#focus-search-overlay .focus-search-overlay__submit");
      if (!button) {
        return;
      }

      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation?.();
      const overlay = document.getElementById("focus-search-overlay");
      if (overlay) {
        void submitSearchOverlay(overlay);
      }
    },
    true
  );

  document.addEventListener(
    "keydown",
    (event) => {
      if (!(event.target instanceof HTMLInputElement)) {
        return;
      }

      if (event.target.matches(".focus-otp__digit")) {
        handleOtpDigitKeydown(event);
        return;
      }

      if (event.key !== "Enter" || !event.target.matches("#focus-search-overlay .focus-search-overlay__input")) {
        return;
      }

      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation?.();
      const overlay = document.getElementById("focus-search-overlay");
      if (overlay) {
        void submitSearchOverlay(overlay);
      }
    },
    true
  );

  document.addEventListener(
    "submit",
    (event) => {
      if (!(event.target instanceof HTMLFormElement)) {
        return;
      }

      if (!event.target.matches("#focus-search-overlay .focus-search-overlay__form")) {
        return;
      }

      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation?.();
      const overlay = document.getElementById("focus-search-overlay");
      if (overlay) {
        void submitSearchOverlay(overlay);
      }
    },
    true
  );

  document.addEventListener(
    "input",
    (event) => {
      if (!(event.target instanceof HTMLInputElement)) {
        return;
      }

      if (event.target.matches(".focus-otp__digit")) {
        handleOtpDigitInput(event.target);
        return;
      }

      if (!event.target.matches("#focus-search-overlay .focus-search-overlay__input")) {
        return;
      }

      const overlay = document.getElementById("focus-search-overlay");
      const currentSiteKey = overlay?.dataset.siteKey || "";
      overlayDraft = {
        siteKey: currentSiteKey,
        query: event.target.value
      };
    },
    true
  );

  document.addEventListener(
    "paste",
    (event) => {
      if (!(event.target instanceof HTMLInputElement)) {
        return;
      }

      if (!event.target.matches(".focus-otp__digit")) {
        return;
      }

      handleOtpDigitPaste(event);
    },
    true
  );
}

function installPageNavigationBridge() {
  if (pageBridgeInstalled) {
    return;
  }

  pageBridgeInstalled = true;

  const mount = () => {
    if (document.getElementById("focus-mode-page-bridge")) {
      return;
    }

    const script = document.createElement("script");
    script.id = "focus-mode-page-bridge";
    script.src = extensionApi.runtime.getURL("src/page-bridge.js");
    script.async = false;
    script.onload = () => {
      script.remove();
    };

    (document.head || document.documentElement).appendChild(script);
  };

  if (document.documentElement) {
    mount();
    return;
  }

  const observer = new MutationObserver(() => {
    if (!document.documentElement) {
      return;
    }

    observer.disconnect();
    mount();
  });

  observer.observe(document, { childList: true, subtree: true });
}

function getSiteRule() {
  return SITE_RULES.find((rule) => hostMatches(rule.hosts, window.location.hostname));
}

function isSearchOnlyEnabled(site, settings) {
  return Boolean(settings.searchOnlyRules?.[site.key]?.enabled);
}

async function getHardBlockMatch(hostname, hardBlock) {
  if (!hardBlock?.enabled) {
    return { key: "", type: "none" };
  }

  const adultMatch = await requestAdultBlockMatch(hostname);
  if (adultMatch) {
    return { key: adultMatch, type: "adult" };
  }

  const manualMatch = findMatchingHost(hardBlock.hosts || [], hostname);
  if (manualMatch) {
    return { key: manualMatch, type: "manual" };
  }

  return { key: "", type: "none" };
}

function hostMatches(hosts, hostname) {
  return Boolean(findMatchingHost(hosts, hostname));
}

function findMatchingHost(hosts, hostname) {
  const normalizedHostname = normalizeHostForMatch(hostname);
  if (!normalizedHostname) {
    return "";
  }

  let bestMatch = "";
  for (const host of hosts) {
    const normalizedHost = normalizeHostForMatch(host);
    if (
      normalizedHost &&
      (normalizedHostname === normalizedHost ||
        normalizedHostname.endsWith(`.${normalizedHost}`))
    ) {
      if (normalizedHost.length > bestMatch.length) {
        bestMatch = normalizedHost;
      }
    }
  }

  return bestMatch;
}

function normalizeHostForMatch(value) {
  const trimmed = String(value || "").trim().toLowerCase();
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

function clearSiteMode() {
  delete document.documentElement.dataset.focusMode;
  removeSearchOverlay();
  removeSurfaceNote();
  activeSiteKey = "";
}

function mountSurfaceNote(message) {
  let note = document.getElementById("focus-surface-note");
  if (!note) {
    note = document.createElement("div");
    note.id = "focus-surface-note";
    note.className = "focus-surface-note";
    getOverlayMountPoint().appendChild(note);
  }
  note.textContent = message;
}

function removeSurfaceNote() {
  document.getElementById("focus-surface-note")?.remove();
}

function mountSearchOverlay({
  siteKey,
  siteName,
  brandSelectors = [],
  fallbackBrandMarkup = "",
  placeholder,
  actionUrl,
  queryFieldName = "q",
  extraFields = [],
  theme = "plain",
  submitLabel = ""
}) {
  removeSurfaceNote();
  document.documentElement.classList.add("focus-surface-blocked");

  let overlay = document.getElementById("focus-search-overlay");
  let isNew = false;
  if (!overlay) {
    isNew = true;
    overlay = document.createElement("div");
    overlay.id = "focus-search-overlay";
    overlay.className = "focus-search-overlay";
    overlay.innerHTML = `
      <div class="focus-search-overlay__panel">
        <div class="focus-search-overlay__brand"></div>
        <form class="focus-search-overlay__form">
          <div class="focus-search-overlay__hidden-fields"></div>
          <div class="focus-search-overlay__field">
            <input class="focus-search-overlay__input" type="search" autocomplete="off" autocapitalize="off" spellcheck="false" />
            <button class="focus-search-overlay__submit" type="button" hidden></button>
          </div>
        </form>
      </div>
    `;
    getOverlayMountPoint().appendChild(overlay);
    overlay.querySelector("form")?.addEventListener("submit", (event) => {
      event.preventDefault();
      void submitSearchOverlay(overlay);
    });
    overlay.querySelector(".focus-search-overlay__submit")?.addEventListener("click", (event) => {
      event.preventDefault();
      void submitSearchOverlay(overlay);
    });
    overlay.querySelector(".focus-search-overlay__input")?.addEventListener("keydown", (event) => {
      if (event.key !== "Enter") {
        return;
      }
      event.preventDefault();
      void submitSearchOverlay(overlay);
    });
    overlay.querySelector(".focus-search-overlay__input")?.addEventListener("input", (event) => {
      const currentSiteKey = overlay.dataset.siteKey || "";
      overlayDraft = {
        siteKey: currentSiteKey,
        query: event.target instanceof HTMLInputElement ? event.target.value : ""
      };
    });
  }

  overlay.dataset.siteKey = siteKey;
  overlay.dataset.theme = theme;
  renderOverlayBrand(
    overlay.querySelector(".focus-search-overlay__brand"),
    brandSelectors,
    fallbackBrandMarkup
  );
  const form = overlay.querySelector(".focus-search-overlay__form");
  const input = overlay.querySelector(".focus-search-overlay__input");
  const submitButton = overlay.querySelector(".focus-search-overlay__submit");
  const hiddenFields = overlay.querySelector(".focus-search-overlay__hidden-fields");
  const previousSiteKey = overlay.dataset.previousSiteKey || "";
  const siteChanged = previousSiteKey !== siteKey;

  form.setAttribute("action", actionUrl);
  form.setAttribute("method", "GET");
  input.setAttribute("placeholder", placeholder);
  input.setAttribute("name", queryFieldName);
  if (submitButton) {
    submitButton.hidden = !submitLabel;
    submitButton.textContent = submitLabel;
    submitButton.setAttribute("aria-label", `${submitLabel || "Search"} ${siteName}`);
  }
  if (hiddenFields) {
    hiddenFields.replaceChildren();
    for (const field of extraFields) {
      const hiddenInput = document.createElement("input");
      hiddenInput.type = "hidden";
      hiddenInput.name = field.name;
      hiddenInput.value = field.value;
      hiddenFields.appendChild(hiddenInput);
    }
  }
  overlay.dataset.previousSiteKey = siteKey;
  const storedQuery = overlayDraft.siteKey === siteKey ? overlayDraft.query : "";

  if (input && (isNew || siteChanged)) {
    input.value = storedQuery;
    overlayInputFocusedOnce = false;
  } else if (input && !input.value && storedQuery) {
    input.value = storedQuery;
  }

  if (input && !overlayInputFocusedOnce) {
    input.focus();
    overlayInputFocusedOnce = true;
  }
}

function renderOverlayBrand(container, selectors, fallbackMarkup) {
  if (!container) {
    return;
  }

  container.replaceChildren();
  const nativeBrand = cloneNativeBrand(selectors);
  if (nativeBrand) {
    container.appendChild(nativeBrand);
    return;
  }

  container.innerHTML = fallbackMarkup;
}

function cloneNativeBrand(selectors) {
  for (const selector of selectors) {
    const node = document.querySelector(selector);
    if (!(node instanceof Element)) {
      continue;
    }

    const clone = node.cloneNode(true);
    sanitizeBrandClone(clone);
    return clone;
  }

  return null;
}

function sanitizeBrandClone(root) {
  if (!(root instanceof Element)) {
    return;
  }

  const nodes = [root, ...root.querySelectorAll("*")];
  for (const node of nodes) {
    node.removeAttribute("id");
    node.removeAttribute("href");
    node.removeAttribute("target");
    node.removeAttribute("rel");
    node.removeAttribute("tabindex");
    node.removeAttribute("aria-label");

    if (node instanceof HTMLElement) {
      node.style.pointerEvents = "none";
      node.setAttribute("aria-hidden", "true");
    }
  }

  root.classList.add("focus-search-overlay__brand-native");
}

function removeSearchOverlay() {
  document.documentElement.classList.remove("focus-surface-blocked");
  document.getElementById("focus-search-overlay")?.remove();
  overlayInputFocusedOnce = false;
  overlayDraft = { siteKey: "", query: "" };
}

async function submitSearchOverlay(overlay) {
  const input = overlay.querySelector(".focus-search-overlay__input");
  const form = overlay.querySelector(".focus-search-overlay__form");
  const hiddenFields = overlay.querySelector(".focus-search-overlay__hidden-fields");
  const currentSiteKey = overlay.dataset.siteKey || "";
  const fallbackQuery =
    overlayDraft.siteKey === currentSiteKey ? overlayDraft.query.trim() : "";
  const query = input?.value?.trim() || fallbackQuery;
  if (!query) {
    input?.focus();
    return;
  }

  input.value = query;
  overlayDraft = { siteKey: currentSiteKey, query };

  const action = form?.getAttribute("action") || window.location.href;
  const queryFieldName = input?.getAttribute("name") || "q";
  const targetUrl = new URL(action, window.location.href);
  const searchParams = new URLSearchParams(targetUrl.search);
  for (const hiddenInput of hiddenFields?.querySelectorAll("input[type='hidden']") || []) {
    if (hiddenInput instanceof HTMLInputElement && hiddenInput.name) {
      searchParams.set(hiddenInput.name, hiddenInput.value);
    }
  }
  searchParams.set(queryFieldName, query);
  targetUrl.search = searchParams.toString();
  const currentUrl = window.location.href;
  const bridgeReady = await waitForPageBridgeReady();
  if (bridgeReady) {
    requestPageWorldNavigation(targetUrl.toString());
    await new Promise((resolve) => setTimeout(resolve, 150));
    if (window.location.href !== currentUrl) {
      return;
    }
  }

  const navigated = await requestTabNavigation(targetUrl.toString());
  if (!navigated && window.location.href === currentUrl) {
    window.location.assign(targetUrl.toString());
  }
}

function requestPageWorldNavigation(url) {
  window.dispatchEvent(
    new CustomEvent("__FOCUS_MODE_NAVIGATE__", {
      detail: { url }
    })
  );
}

async function waitForPageBridgeReady(timeoutMs = 1000) {
  if (document.documentElement?.dataset.focusModePageBridge === "ready") {
    return true;
  }

  await new Promise((resolve) => setTimeout(resolve, 0));
  if (document.documentElement?.dataset.focusModePageBridge === "ready") {
    return true;
  }

  return await new Promise((resolve) => {
    let settled = false;
    const finish = (value) => {
      if (settled) {
        return;
      }
      settled = true;
      window.removeEventListener("__FOCUS_MODE_BRIDGE_READY__", onReady, true);
      clearTimeout(timer);
      resolve(value);
    };
    const onReady = () => {
      finish(true);
    };
    const timer = setTimeout(() => {
      finish(document.documentElement?.dataset.focusModePageBridge === "ready");
    }, timeoutMs);

    window.addEventListener("__FOCUS_MODE_BRIDGE_READY__", onReady, true);
  });
}

async function requestTabNavigation(url) {
  try {
    const response = await extensionApi.runtime.sendMessage({
      type: "focus-mode:navigate",
      url
    });
    return Boolean(response?.ok);
  } catch {
    return false;
  }
}

function getOverlayMountPoint() {
  return document.body || document.documentElement;
}

function applyHardBlockOverlay(
  hardBlock,
  quote = FALLBACK_HARD_BLOCK_QUOTE,
  lockContext = { blockType: "manual" }
) {
  document.documentElement.classList.add("focus-hard-blocked");

  let overlay = document.getElementById("focus-hard-block-overlay");
  if (!overlay) {
    overlay = document.createElement("div");
    overlay.id = "focus-hard-block-overlay";
    overlay.className = "focus-hard-block-overlay";
    overlay.innerHTML = `
      <div class="focus-hard-block-panel">
        <section class="focus-hard-block-stage">
          <blockquote class="focus-hard-block-quote">
            <p class="focus-hard-block-quote__text"></p>
            <footer class="focus-hard-block-quote__author"></footer>
          </blockquote>
          <button id="focus-hard-block-toggle" class="focus-hard-block-toggle" type="button" aria-expanded="false" aria-controls="focus-hard-block-drawer">
            <span class="focus-hard-block-toggle__chevron" aria-hidden="true"></span>
          </button>
        </section>
        <div class="focus-hard-block-unlock" id="focus-hard-block-drawer" hidden>
          <!-- novalidate: minutes over the cap must reach the JS handler so it can clamp to 3 hours -->
          <form class="focus-hard-block-form" novalidate>
            <div class="focus-hard-block-field" id="focus-hard-block-reason-field">
              <label class="focus-hard-block-label" for="focus-hard-block-reason">Reason</label>
              <textarea id="focus-hard-block-reason" name="reason" rows="4" class="focus-hard-block-textarea" placeholder="What exactly are you here to do?"></textarea>
            </div>
            <div class="focus-hard-block-field" id="focus-hard-block-minutes-field">
              <label class="focus-hard-block-label" for="focus-hard-block-minutes">Minutes</label>
              <input id="focus-hard-block-minutes" name="minutes" type="number" min="1" class="focus-hard-block-input" />
            </div>
            <div class="focus-hard-block-field focus-hard-block-totp-row" hidden>
              <label class="focus-hard-block-label" for="focus-hard-block-totp-0">Code</label>
              <div class="focus-otp" data-otp-group="hard-block">
                <input id="focus-hard-block-totp-0" class="focus-otp__digit" type="text" inputmode="numeric" maxlength="1" data-otp-index="0" aria-label="Digit 1" />
                <input class="focus-otp__digit" type="text" inputmode="numeric" maxlength="1" data-otp-index="1" aria-label="Digit 2" />
                <input class="focus-otp__digit" type="text" inputmode="numeric" maxlength="1" data-otp-index="2" aria-label="Digit 3" />
                <input class="focus-otp__digit" type="text" inputmode="numeric" maxlength="1" data-otp-index="3" aria-label="Digit 4" />
                <input class="focus-otp__digit" type="text" inputmode="numeric" maxlength="1" data-otp-index="4" aria-label="Digit 5" />
                <input class="focus-otp__digit" type="text" inputmode="numeric" maxlength="1" data-otp-index="5" aria-label="Digit 6" />
              </div>
              <input id="focus-hard-block-totp" name="totp" type="hidden" />
            </div>
            <div class="focus-hard-block-actions">
              <button class="focus-hard-block-button" type="submit">Unlock</button>
            </div>
            <div class="focus-hard-block-notice" hidden>
              <p class="focus-hard-block-notice__title">Authentication not configured</p>
              <p class="focus-hard-block-notice__copy">
                Open Velos and finish authentication setup before unlocking this site.
              </p>
            </div>
            <p class="focus-hard-block-error" hidden></p>
          </form>
        </div>
      </div>
    `;
    getOverlayMountPoint().appendChild(overlay);
    overlay.querySelector("form")?.addEventListener("submit", onHardBlockSubmit);
  }

  overlay.dataset.maxMinutes = String(hardBlock.bypassMinutes);
  overlay.dataset.drawerOpen = "false";
  overlay.querySelector(".focus-hard-block-quote__text").textContent = quote.text;
  overlay.querySelector(".focus-hard-block-quote__author").textContent = quote.author;
  const adultBlocked = lockContext.blockType === "adult";
  const authConfigured = Boolean(hardBlock.totpSecret);
  const unlockAllowed = !adultBlocked && authConfigured;
  const reasonField = overlay.querySelector("#focus-hard-block-reason-field");
  const minutesField = overlay.querySelector("#focus-hard-block-minutes-field");
  const totpRow = overlay.querySelector(".focus-hard-block-totp-row");
  const actions = overlay.querySelector(".focus-hard-block-actions");
  const notice = overlay.querySelector(".focus-hard-block-notice");
  if (reasonField instanceof HTMLElement) {
    reasonField.hidden = !unlockAllowed;
  }
  if (minutesField instanceof HTMLElement) {
    minutesField.hidden = !unlockAllowed;
  }
  if (totpRow) {
    totpRow.hidden = !unlockAllowed;
  }
  if (actions instanceof HTMLElement) {
    actions.hidden = !unlockAllowed;
  }
  if (notice instanceof HTMLElement) {
    notice.hidden = unlockAllowed;
    const title = notice.querySelector(".focus-hard-block-notice__title");
    const copy = notice.querySelector(".focus-hard-block-notice__copy");
    if (title instanceof HTMLElement) {
      title.textContent = adultBlocked
        ? "Permanently blocked"
        : "Authentication not configured";
    }
    if (copy instanceof HTMLElement) {
      copy.textContent = adultBlocked
        ? "Adult sites are permanently blocked and cannot be unlocked."
        : "Open Velos and finish authentication setup before unlocking this site.";
    }
  }

  const minutesInput = overlay.querySelector("#focus-hard-block-minutes");
  if (minutesInput) {
    minutesInput.setAttribute("max", String(hardBlock.bypassMinutes));
    if (!minutesInput.value) {
      minutesInput.value = String(Math.min(30, hardBlock.bypassMinutes));
    }
  }

  const hiddenTotpInput = overlay.querySelector("#focus-hard-block-totp");
  if (hiddenTotpInput instanceof HTMLInputElement) {
    hiddenTotpInput.value = "";
  }
  clearOtpGroup(
    overlay.querySelectorAll(".focus-otp[data-otp-group='hard-block'] .focus-otp__digit")
  );
  syncHardBlockDrawer(overlay);
}

function removeHardBlockOverlay() {
  document.documentElement.classList.remove("focus-hard-blocked");
  document.getElementById("focus-hard-block-overlay")?.remove();
}

async function applyYouTubeFocusUnlock(hardBlock, session) {
  document.documentElement.classList.add("focus-hard-blocked");

  const authConfigured = Boolean(hardBlock.totpSecret);
  const validSession = isYouTubeFocusSessionActive(session);
  if (validSession && window.location.pathname === "/watch") {
    const videoId = getYouTubeVideoId(window.location.href);
    const cachedDecision = getCachedYouTubeFocusDecision(session, videoId);
    const decision = cachedDecision || classifyYouTubeFocusVideo(session.goal);

    if (!decision.ready) {
      renderYouTubeFocusOverlay({
        mode: "loading",
        goal: session.goal,
        message: "Reading video details before opening it."
      });
      window.setTimeout(scheduleEnforce, 700);
      return;
    }

    await cacheYouTubeFocusDecision(session, videoId, decision);
    if (decision.allowed) {
      await touchYouTubeFocusSession(session);
      removeYouTubeFocusOverlay();
      document.documentElement.classList.remove("focus-hard-blocked");
      activeSiteKey = "youtube";
      SITE_RULES.find((site) => site.key === "youtube")?.apply("watch");
      SITE_RULES.find((site) => site.key === "youtube")?.refresh?.("watch");
      return;
    }

    renderYouTubeFocusOverlay({
      mode: "blocked",
      goal: session.goal,
      message: decision.reason
    });
    return;
  }

  if (validSession) {
    await touchYouTubeFocusSession(session);
    if (window.location.pathname === "/results") {
      removeYouTubeFocusOverlay();
      document.documentElement.classList.remove("focus-hard-blocked");
      activeSiteKey = "youtube";
      SITE_RULES.find((site) => site.key === "youtube")?.apply("results");
      SITE_RULES.find((site) => site.key === "youtube")?.refresh?.("results");
      return;
    }

    renderYouTubeFocusOverlay({
      mode: "search",
      goal: session.goal,
      message: "Search for a video that directly matches this focus goal."
    });
    return;
  }

  renderYouTubeFocusOverlay({
    mode: authConfigured ? "start" : "notice",
    goal: "",
    message: authConfigured
      ? "Start a focused YouTube session."
      : "Open Velos and finish authentication setup before starting YouTube focus mode."
  });
}

function renderYouTubeFocusOverlay({ mode, goal = "", message = "" }) {
  let overlay = document.getElementById("focus-youtube-focus-overlay");
  if (!overlay) {
    overlay = document.createElement("div");
    overlay.id = "focus-youtube-focus-overlay";
    overlay.className = "focus-youtube-focus-overlay";
    overlay.innerHTML = `
      <div class="focus-youtube-focus-panel">
        <div class="focus-youtube-focus-brand">
          <div class="focus-search-overlay__brand-mark focus-search-overlay__brand-mark--youtube">
            <span class="focus-search-overlay__play"></span>
          </div>
          <span class="focus-search-overlay__brand-label">YouTube Focus</span>
        </div>
        <p class="focus-youtube-focus-copy"></p>
        <form class="focus-youtube-focus-form" data-mode="start" novalidate>
          <div class="focus-hard-block-field">
            <label class="focus-hard-block-label" for="focus-youtube-focus-goal">Work goal</label>
            <input id="focus-youtube-focus-goal" class="focus-hard-block-input" name="goal" type="text" autocomplete="off" spellcheck="false" placeholder="Rust async tutorial" />
          </div>
          <div class="focus-hard-block-field focus-hard-block-totp-row">
            <label class="focus-hard-block-label" for="focus-youtube-focus-totp-0">Code</label>
            <div class="focus-otp" data-otp-group="youtube-focus">
              <input id="focus-youtube-focus-totp-0" class="focus-otp__digit" type="text" inputmode="numeric" maxlength="1" data-otp-index="0" aria-label="Digit 1" />
              <input class="focus-otp__digit" type="text" inputmode="numeric" maxlength="1" data-otp-index="1" aria-label="Digit 2" />
              <input class="focus-otp__digit" type="text" inputmode="numeric" maxlength="1" data-otp-index="2" aria-label="Digit 3" />
              <input class="focus-otp__digit" type="text" inputmode="numeric" maxlength="1" data-otp-index="3" aria-label="Digit 4" />
              <input class="focus-otp__digit" type="text" inputmode="numeric" maxlength="1" data-otp-index="4" aria-label="Digit 5" />
              <input class="focus-otp__digit" type="text" inputmode="numeric" maxlength="1" data-otp-index="5" aria-label="Digit 6" />
            </div>
            <input id="focus-youtube-focus-totp" name="totp" type="hidden" />
          </div>
          <button class="focus-hard-block-button" type="submit">Start focus session</button>
          <p class="focus-hard-block-error" hidden></p>
        </form>
        <form class="focus-youtube-focus-search" data-mode="search" novalidate>
          <div class="focus-search-overlay__field">
            <input class="focus-search-overlay__input" name="query" type="search" autocomplete="off" spellcheck="false" />
            <button class="focus-search-overlay__submit" type="submit">Search</button>
          </div>
        </form>
        <div class="focus-youtube-focus-actions">
          <button class="focus-youtube-focus-secondary" type="button" data-action="back">Back</button>
          <button class="focus-youtube-focus-secondary" type="button" data-action="search">Search goal</button>
        </div>
      </div>
    `;
    getOverlayMountPoint().appendChild(overlay);
    overlay.querySelector(".focus-youtube-focus-form")?.addEventListener("submit", onYouTubeFocusStartSubmit);
    overlay.querySelector(".focus-youtube-focus-search")?.addEventListener("submit", onYouTubeFocusSearchSubmit);
    overlay.querySelector("[data-action='back']")?.addEventListener("click", () => {
      history.back();
    });
    overlay.querySelector("[data-action='search']")?.addEventListener("click", () => {
      submitYouTubeFocusSearch(overlay);
    });
  }

  overlay.dataset.mode = mode;
  const copy = overlay.querySelector(".focus-youtube-focus-copy");
  if (copy instanceof HTMLElement) {
    copy.textContent = message;
  }

  const goalInput = overlay.querySelector("#focus-youtube-focus-goal");
  if (goalInput instanceof HTMLInputElement && !goalInput.value) {
    goalInput.value = goal;
  }

  const searchInput = overlay.querySelector(".focus-youtube-focus-search .focus-search-overlay__input");
  if (searchInput instanceof HTMLInputElement) {
    searchInput.value = goal;
    searchInput.placeholder = goal || "Search focused YouTube";
  }

  const hiddenTotpInput = overlay.querySelector("#focus-youtube-focus-totp");
  if (hiddenTotpInput instanceof HTMLInputElement) {
    hiddenTotpInput.value = "";
  }
  clearOtpGroup(
    overlay.querySelectorAll(".focus-otp[data-otp-group='youtube-focus'] .focus-otp__digit")
  );

  if (mode === "start") {
    window.setTimeout(() => goalInput?.focus(), 60);
  }
}

function removeYouTubeFocusOverlay() {
  document.getElementById("focus-youtube-focus-overlay")?.remove();
}

async function onYouTubeFocusStartSubmit(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const overlay = document.getElementById("focus-youtube-focus-overlay");
  const error = overlay?.querySelector(".focus-hard-block-error");
  clearHardBlockError(error);
  const settings = await loadSettings();
  const formData = new FormData(form);
  const goal = normalizeYouTubeFocusGoal(formData.get("goal"));
  const totp = String(formData.get("totp") || "").trim();

  if (tokenizeFocusText(goal).length === 0) {
    showHardBlockError(error, "Enter a specific work goal.");
    return;
  }

  const totpValid = await verifyUnlockCode(settings.hardBlock.totpSecret, totp);
  if (!totpValid) {
    showHardBlockError(error, "That code did not match.");
    return;
  }

  await saveYouTubeFocusSession(createYouTubeFocusSession(goal));
  void enforceCurrentState();
}

function onYouTubeFocusSearchSubmit(event) {
  event.preventDefault();
  submitYouTubeFocusSearch(event.currentTarget.closest("#focus-youtube-focus-overlay"));
}

function submitYouTubeFocusSearch(overlay) {
  const input = overlay?.querySelector(".focus-youtube-focus-search .focus-search-overlay__input");
  const query = input instanceof HTMLInputElement ? input.value.trim() : "";
  if (!query) {
    return;
  }
  void navigateToYouTubeFocusSearch(query);
}

async function navigateToYouTubeFocusSearch(query) {
  const targetUrl = `https://www.youtube.com/results?search_query=${encodeURIComponent(query)}`;
  const currentUrl = window.location.href;
  const navigated = await requestTabNavigation(targetUrl);
  if (!navigated && window.location.href === currentUrl) {
    window.location.assign(targetUrl);
  }
}

async function onHardBlockSubmit(event) {
  event.preventDefault();

  const form = event.currentTarget;
  const overlay = document.getElementById("focus-hard-block-overlay");
  const error = overlay?.querySelector(".focus-hard-block-error");
  clearHardBlockError(error);
  const settings = await loadSettings();
  const formData = new FormData(form);
  const reason = String(formData.get("reason") || "").trim();
  const totp = String(formData.get("totp") || "").trim();
  const requestedMinutes = clampMinutes(
    Number(formData.get("minutes")),
    settings.hardBlock.bypassMinutes
  );

  if (reason.length < 8) {
    showHardBlockError(error, "Add a specific reason before unlocking.");
    return;
  }

  if (!requestedMinutes) {
    showHardBlockError(error, "Enter how many minutes you want this site available.");
    return;
  }

  const totpValid = await verifyUnlockCode(settings.hardBlock.totpSecret, totp);
  if (!totpValid) {
    showHardBlockError(error, "That code did not match.");
    return;
  }

  const now = Date.now();
  const bypassHost =
    (await getHardBlockMatch(window.location.hostname, settings.hardBlock)).key ||
    normalizeHostForMatch(window.location.hostname);
  await setBypass(bypassHost, {
    createdAt: new Date(now).toISOString(),
    expiresAt: now + requestedMinutes * 60 * 1000,
    reason,
    minutes: requestedMinutes
  });

  await appendBypassLog({
    host: window.location.hostname,
    reason,
    minutes: requestedMinutes,
    createdAt: new Date(now).toISOString(),
    expiresAt: new Date(now + requestedMinutes * 60 * 1000).toISOString()
  });

  removeHardBlockOverlay();
  void enforceCurrentState();
}

function showHardBlockError(node, message) {
  if (!node) {
    return;
  }
  node.textContent = message;
  node.hidden = false;
}

function clearHardBlockError(node) {
  if (!node) {
    return;
  }

  node.textContent = "";
  node.hidden = true;
}

async function verifyUnlockCode(secret, code) {
  const normalizedCode = String(code || "").replace(/\s+/g, "");
  if (!secret) {
    return false;
  }

  return await verifyTotpCode(secret, normalizedCode);
}

async function requestHardBlockQuote() {
  try {
    const response = await extensionApi.runtime.sendMessage({
      type: "focus-mode:quote"
    });
    if (response?.ok && response.quote?.text && response.quote?.author) {
      return response.quote;
    }
  } catch {
    return FALLBACK_HARD_BLOCK_QUOTE;
  }

  return FALLBACK_HARD_BLOCK_QUOTE;
}

async function requestAdultBlockMatch(hostname) {
  try {
    const response = await extensionApi.runtime.sendMessage({
      type: "focus-mode:adult-check",
      hostname
    });
    if (response?.ok && typeof response.match === "string") {
      return response.match;
    }
  } catch {
    return "";
  }

  return "";
}

async function loadDailyBreakState() {
  const { [DAILY_BREAK_KEY]: stored = null } = await extensionApi.storage.local.get({
    [DAILY_BREAK_KEY]: null
  });
  if (!stored || typeof stored !== "object") {
    return {
      active: false,
      expiresAt: 0
    };
  }

  if ((Number(stored.remainingMs) || 0) > 0) {
    return {
      active: false,
      expiresAt: 0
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
      expiresAt: 0
    };
  }

  const now = Date.now();
  if (now < stored.expiresAt) {
    return {
      active: true,
      expiresAt: stored.expiresAt
    };
  }

  if (now >= stored.cooldownUntil) {
    await extensionApi.storage.local.remove(DAILY_BREAK_KEY);
  }

  return {
    active: false,
    expiresAt: 0
  };
}

function handleOtpDigitInput(input) {
  const sanitized = input.value.replace(/\D/g, "").slice(-1);
  input.value = sanitized;
  syncOtpHiddenValue(input);
  if (!sanitized) {
    return;
  }

  const groupInputs = getOtpGroupInputs(input);
  const index = Number(input.dataset.otpIndex);
  groupInputs[index + 1]?.focus();
  groupInputs[index + 1]?.select();
}

function handleOtpDigitKeydown(event) {
  const input = event.target;
  const groupInputs = getOtpGroupInputs(input);
  const index = Number(input.dataset.otpIndex);

  if (event.key === "Backspace" && !input.value && index > 0) {
    groupInputs[index - 1]?.focus();
  }

  if (event.key === "ArrowLeft" && index > 0) {
    event.preventDefault();
    groupInputs[index - 1]?.focus();
  }

  if (event.key === "ArrowRight" && index < groupInputs.length - 1) {
    event.preventDefault();
    groupInputs[index + 1]?.focus();
  }
}

function handleOtpDigitPaste(event) {
  const input = event.target;
  const pasted = event.clipboardData?.getData("text")?.replace(/\D/g, "").slice(0, 6) || "";
  if (!pasted) {
    return;
  }

  event.preventDefault();
  fillOtpGroup(getOtpGroupInputs(input), pasted);
  syncOtpHiddenValue(input);
}

function getOtpGroupInputs(input) {
  const group = input.closest("[data-otp-group]");
  return Array.from(group?.querySelectorAll(".focus-otp__digit") || []);
}

function fillOtpGroup(inputs, value) {
  const digits = value.split("");
  for (const [index, node] of inputs.entries()) {
    node.value = digits[index] || "";
  }

  const focusIndex = Math.min(digits.length, inputs.length - 1);
  inputs[focusIndex]?.focus();
}

function clearOtpGroup(nodes) {
  for (const node of nodes) {
    if (node instanceof HTMLInputElement) {
      node.value = "";
    }
  }
}

function syncOtpHiddenValue(input) {
  const group = input.closest("[data-otp-group]");
  const digits = Array.from(group?.querySelectorAll(".focus-otp__digit") || [])
    .map((node) => (node instanceof HTMLInputElement ? node.value.replace(/\D/g, "") : ""))
    .join("");
  const hiddenInput = group?.parentElement?.querySelector("input[type='hidden'][name='totp']");
  if (hiddenInput instanceof HTMLInputElement) {
    hiddenInput.value = digits;
  }
}

function toggleHardBlockDrawer(overlay) {
  const nextState = overlay.dataset.drawerOpen === "true" ? "false" : "true";
  overlay.dataset.drawerOpen = nextState;
  syncHardBlockDrawer(overlay);

  if (nextState === "true") {
    window.setTimeout(() => {
      overlay.querySelector("#focus-hard-block-reason")?.focus();
    }, 60);
  }
}

function syncHardBlockDrawer(overlay) {
  const drawer = overlay.querySelector("#focus-hard-block-drawer");
  const toggle = overlay.querySelector("#focus-hard-block-toggle");
  const isOpen = overlay.dataset.drawerOpen === "true";

  if (drawer instanceof HTMLElement) {
    drawer.hidden = !isOpen;
  }

  if (toggle instanceof HTMLButtonElement) {
    toggle.setAttribute("aria-expanded", isOpen ? "true" : "false");
  }
}

function getYouTubePageType(pathname, hostname = "") {
  if (normalizeHostForMatch(hostname) === "m.youtube.com") {
    return "blocked-surface";
  }

  if (pathname === "/results") {
    return "results";
  }
  if (pathname === "/watch") {
    return "watch";
  }
  return "blocked-surface";
}

function getAmazonPageType(pathname) {
  if (pathname === "/" || pathname === "") {
    return "blocked-surface";
  }

  for (const prefix of [
    "/gp/goldbox",
    "/deals",
    "/stores",
    "/live",
    "/discover",
    "/b",
    "/Best-Sellers",
    "/best-sellers"
  ]) {
    if (pathname === prefix || pathname.startsWith(`${prefix}/`)) {
      return "blocked-surface";
    }
  }

  if (pathname === "/s" || pathname.startsWith("/s/")) {
    return "results";
  }

  if (
    /\/dp\/[A-Z0-9]{6,}/i.test(pathname) ||
    pathname.includes("/gp/product/") ||
    pathname.includes("/gp/aw/d/")
  ) {
    return "product";
  }

  if (pathname.startsWith("/gp/cart") || pathname.startsWith("/cart")) {
    return "cart";
  }

  if (pathname.startsWith("/checkout") || pathname.startsWith("/gp/buy")) {
    return "checkout";
  }

  return "utility";
}

function getPageType(siteKey, pathname, search = "", hostname = "") {
  if (siteKey === "youtube") {
    return getYouTubePageType(pathname, hostname);
  }
  if (siteKey === "amazon") {
    return getAmazonPageType(pathname);
  }
  if (siteKey === "reddit") {
    return getRedditPageType(pathname, search, hostname);
  }
  return "none";
}

function getRedditPageType(pathname, search = "", hostname = "") {
  if (normalizeHostForMatch(hostname) === "old.reddit.com") {
    return "blocked-surface";
  }

  const normalizedPath = pathname.replace(/\/+$/, "") || "/";
  if (normalizedPath === "/search") {
    try {
      const params = new URLSearchParams(search);
      const type = (params.get("type") || "posts").toLowerCase();
      return type === "posts" ? "results" : "blocked-surface";
    } catch {
      return "results";
    }
  }

  if (
    normalizedPath === "/r/all" ||
    normalizedPath.startsWith("/r/all/") ||
    normalizedPath === "/r/popular" ||
    normalizedPath.startsWith("/r/popular/") ||
    normalizedPath === "/r/random" ||
    normalizedPath.startsWith("/r/random/")
  ) {
    return "blocked-surface";
  }

  if (pathname === "/search" || pathname === "/search/") {
    return "results";
  }
  if (pathname.startsWith("/r/") && pathname.includes("/comments/")) {
    return "thread";
  }
  if (pathname.startsWith("/r/")) {
    return "subreddit";
  }
  return "blocked-surface";
}

function youtubeCss() {
  return `
    html[data-focus-mode^="youtube-"] ytd-mini-guide-renderer,
    html[data-focus-mode^="youtube-"] ytd-guide-renderer,
    html[data-focus-mode^="youtube-"] ytd-reel-shelf-renderer,
    html[data-focus-mode^="youtube-"] ytd-rich-shelf-renderer,
    html[data-focus-mode^="youtube-"] ytd-merch-shelf-renderer,
    html[data-focus-mode^="youtube-"] tp-yt-app-drawer#guide,
    html[data-focus-mode^="youtube-"] #guide-wrapper,
    html[data-focus-mode^="youtube-"] #guide-content,
    html[data-focus-mode^="youtube-"] #guide-inner-content,
    html[data-focus-mode^="youtube-"] #contentContainer,
    html[data-focus-mode^="youtube-"] #scrim,
    html[data-focus-mode^="youtube-"] #guide-button,
    html[data-focus-mode^="youtube-"] #voice-search-button,
    html[data-focus-mode^="youtube-"] #chips-wrapper,
    html[data-focus-mode^="youtube-"] a[href^="/shorts"],
    html[data-focus-mode^="youtube-"] a[href^="/feed/"],
    html[data-focus-mode^="youtube-"] a#logo,
    html[data-focus-mode^="youtube-"] ytd-notification-topbar-button-renderer,
    html[data-focus-mode^="youtube-"] ytd-rich-item-renderer:has(ytd-reel-shelf-renderer) {
      display: none !important;
    }

    html[data-focus-mode^="youtube-"] ytd-app {
      --ytd-persistent-guide-width: 0px !important;
      --ytd-mini-guide-width: 0px !important;
    }

    html[data-focus-mode^="youtube-"] ytd-app[guide-persistent-and-visible] #content.ytd-app,
    html[data-focus-mode^="youtube-"] ytd-app[guide-persistent-and-visible] #page-manager.ytd-app {
      margin-left: 0 !important;
    }

    html[data-focus-mode="youtube-watch"] #secondary,
    html[data-focus-mode="youtube-watch"] #related,
    html[data-focus-mode="youtube-watch"] ytd-watch-next-secondary-results-renderer,
    html[data-focus-mode="youtube-watch"] .ytp-ce-element,
    html[data-focus-mode="youtube-watch"] .ytp-show-tiles .ytp-videowall-still,
    html[data-focus-mode="youtube-watch"] .ytp-endscreen-content,
    html[data-focus-mode="youtube-watch"] .ytp-pause-overlay,
    html[data-focus-mode="youtube-watch"] #chat,
    html[data-focus-mode="youtube-watch"] ytd-guide-entry-renderer,
    html[data-focus-mode="youtube-watch"] ytd-mini-guide-entry-renderer,
    html[data-focus-mode="youtube-watch"] ytd-masthead #start,
    html[data-focus-mode="youtube-watch"] ytd-masthead #end,
    html[data-focus-mode="youtube-watch"] a[href="/"],
    html[data-focus-mode="youtube-watch"] a[href^="/feed/"] {
      display: none !important;
    }

    html[data-focus-mode="youtube-watch"] ytd-comments {
      display: block !important;
    }

    html[data-focus-mode="youtube-watch"] ytd-masthead #center {
      margin: 0 auto !important;
      max-width: 720px !important;
    }

    html[data-focus-mode="youtube-watch"] ytd-watch-flexy[flexy] #columns.ytd-watch-flexy {
      display: block !important;
      justify-content: center !important;
      width: 100% !important;
      max-width: 1280px !important;
      padding-inline: 24px !important;
      box-sizing: border-box !important;
      margin-left: auto !important;
      margin-right: auto !important;
    }

    html[data-focus-mode="youtube-watch"] ytd-watch-flexy #primary {
      width: 100% !important;
      max-width: none !important;
      margin: 0 auto !important;
    }

    html[data-focus-mode="youtube-results"] ytd-two-column-search-results-renderer {
      display: block !important;
    }

    html[data-focus-mode="youtube-results"] ytd-search,
    html[data-focus-mode="youtube-results"] ytd-two-column-search-results-renderer #primary {
      width: 100% !important;
      max-width: 1200px !important;
      padding-inline: 24px !important;
      box-sizing: border-box !important;
      margin: 0 auto !important;
    }

    html[data-focus-mode="youtube-results"] ytd-item-section-renderer ytd-shelf-renderer,
    html[data-focus-mode="youtube-results"] ytd-item-section-renderer ytd-reel-shelf-renderer,
    html[data-focus-mode="youtube-results"] ytd-item-section-renderer ytd-horizontal-card-list-renderer,
    html[data-focus-mode="youtube-results"] ytd-two-column-search-results-renderer #secondary {
      display: none !important;
    }

    html[data-focus-mode="youtube-blocked-surface"] ytd-page-manager,
    html[data-focus-mode="youtube-blocked-surface"] ytd-app > tp-yt-app-drawer {
      visibility: hidden !important;
    }

    html[data-focus-mode="youtube-blocked-surface"] ytd-masthead {
      visibility: hidden !important;
    }
  `;
}

function amazonCss() {
  return `
    html[data-focus-mode^="amazon-"] #nav-xshop,
    html[data-focus-mode^="amazon-"] #nav-swmslot,
    html[data-focus-mode^="amazon-"] #desktop-banner,
    html[data-focus-mode^="amazon-"] #sims-fbt,
    html[data-focus-mode^="amazon-"] #sims-fbt_feature_div,
    html[data-focus-mode^="amazon-"] #sims-consolidated-1_feature_div,
    html[data-focus-mode^="amazon-"] #sims-consolidated-2_feature_div,
    html[data-focus-mode^="amazon-"] #sp_detail,
    html[data-focus-mode^="amazon-"] #sp_detail_feature_div,
    html[data-focus-mode^="amazon-"] #sp-cc,
    html[data-focus-mode^="amazon-"] #sp-cc_feature_div,
    html[data-focus-mode^="amazon-"] #purchase-sims-feature,
    html[data-focus-mode^="amazon-"] #purchase-sims-feature_feature_div,
    html[data-focus-mode^="amazon-"] #desktop-dp-sims_session-similarities-sims-feature,
    html[data-focus-mode^="amazon-"] #desktop-dp-sims_session-similarities-sims-feature_feature_div,
    html[data-focus-mode^="amazon-"] #desktop-dp-sims_session-similarities-dp_feature_div,
    html[data-focus-mode^="amazon-"] #quickPromoBucketContent,
    html[data-focus-mode^="amazon-"] [data-component-type="sp-sponsored-result"],
    html[data-focus-mode^="amazon-"] [data-component-type="sp-sponsored-result-grid"],
    html[data-focus-mode^="amazon-"] [cel_widget_id*="sp-sponsored"],
    html[data-focus-mode^="amazon-"] [cel_widget_id*="sp_detail"],
    html[data-focus-mode^="amazon-"] [cel_widget_id*="sims"] {
      display: none !important;
    }

    html[data-focus-mode="amazon-results"] #search,
    html[data-focus-mode="amazon-product"] #dp,
    html[data-focus-mode="amazon-product"] #dp-container,
    html[data-focus-mode="amazon-utility"] main,
    html[data-focus-mode="amazon-cart"] main,
    html[data-focus-mode="amazon-checkout"] main {
      max-width: 1280px !important;
      margin-left: auto !important;
      margin-right: auto !important;
    }

    html[data-focus-mode="amazon-blocked-surface"] #nav-main,
    html[data-focus-mode="amazon-blocked-surface"] #pageContent,
    html[data-focus-mode="amazon-blocked-surface"] #navFooter {
      visibility: hidden !important;
    }
  `;
}

function redditCss() {
  return `
    html[data-focus-mode^="reddit-"] shreddit-post-recommendations,
    html[data-focus-mode^="reddit-"] shreddit-ad-post,
    html[data-focus-mode^="reddit-"] reddit-sidebar-nav,
    html[data-focus-mode^="reddit-"] faceplate-tracker[noun="recommendation_unit"],
    html[data-focus-mode^="reddit-"] [data-testid="frontpage-sidebar"],
    html[data-focus-mode^="reddit-"] [data-testid="left-sidebar"],
    html[data-focus-mode^="reddit-"] #left-sidebar-container,
    html[data-focus-mode^="reddit-"] #flex-left-nav-container,
    html[data-focus-mode^="reddit-"] flex-left-nav-container,
    html[data-focus-mode^="reddit-"] [data-testid="right-sidebar-container"],
    html[data-focus-mode^="reddit-"] [data-testid="search-results-sticky-sidebar"],
    html[data-focus-mode^="reddit-"] [data-testid="search-results-sidebar"],
    html[data-focus-mode^="reddit-"] [data-testid="popular-posts-carousel"],
    html[data-focus-mode^="reddit-"] [data-testid="comment-tree-ad"],
    html[data-focus-mode^="reddit-"] [slot="page-rail-left-content"],
    html[data-focus-mode^="reddit-"] [slot="page-rail-right-content"],
    html[data-focus-mode^="reddit-"] #right-sidebar-container,
    html[data-focus-mode^="reddit-"] #right-sidebar-contents,
    html[data-focus-mode^="reddit-"] #flex-nav-collapse-button,
    html[data-focus-mode^="reddit-"] a[href^="/explore"],
    html[data-focus-mode^="reddit-"] a[href^="/r/popular"],
    html[data-focus-mode^="reddit-"] a[href^="/best"],
    html[data-focus-mode^="reddit-"] a[href^="/r/all"],
    html[data-focus-mode^="reddit-"] a[href^="/r/random"],
    html[data-focus-mode^="reddit-"] button[aria-label="Open notifications"] {
      display: none !important;
    }

    html[data-focus-mode="reddit-results"] faceplate-tablist,
    html[data-focus-mode="reddit-results"] [role="tablist"] {
      display: none !important;
    }

    html[data-focus-mode="reddit-results"] main,
    html[data-focus-mode="reddit-thread"] main,
    html[data-focus-mode="reddit-subreddit"] main {
      display: block !important;
      width: 100% !important;
      max-width: 1080px !important;
      padding-inline: 24px !important;
      box-sizing: border-box !important;
      margin: 0 auto !important;
    }

    html[data-focus-mode="reddit-results"] shreddit-app,
    html[data-focus-mode="reddit-thread"] shreddit-app,
    html[data-focus-mode="reddit-subreddit"] shreddit-app,
    html[data-focus-mode="reddit-results"] #AppRouter-main-content,
    html[data-focus-mode="reddit-thread"] #AppRouter-main-content,
    html[data-focus-mode="reddit-subreddit"] #AppRouter-main-content {
      width: 100% !important;
    }

    html[data-focus-mode="reddit-results"] #subgrid-container,
    html[data-focus-mode="reddit-thread"] #subgrid-container,
    html[data-focus-mode="reddit-subreddit"] #subgrid-container {
      display: block !important;
      width: 100% !important;
      max-width: 1080px !important;
      margin-left: auto !important;
      margin-right: auto !important;
    }

    html[data-focus-mode="reddit-results"] .main-container,
    html[data-focus-mode="reddit-thread"] .main-container,
    html[data-focus-mode="reddit-subreddit"] .main-container {
      display: block !important;
      max-width: 1080px !important;
      margin-left: auto !important;
      margin-right: auto !important;
      grid-template-columns: minmax(0, 1fr) !important;
    }

    html[data-focus-mode="reddit-results"] .grid-container,
    html[data-focus-mode="reddit-thread"] .grid-container,
    html[data-focus-mode="reddit-subreddit"] .grid-container {
      display: block !important;
      grid-template-columns: minmax(0, 1fr) !important;
    }
  `;
}

function pruneYouTubeChrome(pageType) {
  for (const node of document.querySelectorAll(
    "tp-yt-app-drawer#guide, #guide-wrapper, #guide-content, #guide-inner-content, #contentContainer, #scrim"
  )) {
    hideNode(node);
  }

  const app = document.querySelector("ytd-app");
  if (app instanceof HTMLElement) {
    app.style.setProperty("--ytd-persistent-guide-width", "0px");
    app.style.setProperty("--ytd-mini-guide-width", "0px");
  }

  for (const selector of ["ytd-app #content.ytd-app", "ytd-app #page-manager.ytd-app"]) {
    const node = document.querySelector(selector);
    if (node instanceof HTMLElement) {
      node.style.marginLeft = "0";
    }
  }

  if (pageType === "watch") {
    for (const node of document.querySelectorAll("#secondary, #related, ytd-watch-next-secondary-results-renderer")) {
      hideNode(node);
    }

    const columns = document.querySelector("ytd-watch-flexy[flexy] #columns.ytd-watch-flexy");
    if (columns instanceof HTMLElement) {
      columns.style.display = "block";
      columns.style.width = "100%";
      columns.style.maxWidth = "1280px";
      columns.style.paddingInline = "24px";
      columns.style.boxSizing = "border-box";
      columns.style.marginLeft = "auto";
      columns.style.marginRight = "auto";
    }

    const primary = document.querySelector("ytd-watch-flexy #primary");
    if (primary instanceof HTMLElement) {
      primary.style.width = "100%";
      primary.style.maxWidth = "none";
      primary.style.marginLeft = "auto";
      primary.style.marginRight = "auto";
    }
  }

  if (pageType === "results") {
    const layout = document.querySelector("ytd-two-column-search-results-renderer");
    if (layout instanceof HTMLElement) {
      layout.style.display = "block";
    }

    const primary = document.querySelector("ytd-two-column-search-results-renderer #primary");
    if (primary instanceof HTMLElement) {
      primary.style.width = "100%";
      primary.style.maxWidth = "1200px";
      primary.style.paddingInline = "24px";
      primary.style.boxSizing = "border-box";
      primary.style.marginLeft = "auto";
      primary.style.marginRight = "auto";
    }
  }
}

function pruneAmazonChrome(pageType) {
  const hideSelectors = (selectors) => {
    for (const selector of selectors) {
      for (const node of document.querySelectorAll(selector)) {
        hideNode(node);
      }
    }
  };

  const hideSearchResultsIfSponsored = () => {
    for (const node of document.querySelectorAll("[data-component-type='s-search-result']")) {
      const hasSponsoredLabel =
        Boolean(node.querySelector(".puis-sponsored-label-text")) ||
        Boolean(node.querySelector(".s-sponsored-label-text")) ||
        Boolean(node.querySelector("[aria-label='Sponsored']"));

      if (hasSponsoredLabel) {
        hideNode(node);
      }
    }
  };

  const hideAmazonSectionsByHeading = (patterns) => {
    for (const node of document.querySelectorAll("h1, h2, h3, h4, span, p, div")) {
      const text = normalizeNodeText(node.textContent || "");
      if (!text || text.length > 120) {
        continue;
      }

      if (!patterns.some((pattern) => pattern.test(text))) {
        continue;
      }

      const container = findAmazonFeatureSectionContainer(node);
      hideNode(container || node);
    }
  };

  const recommendationPatterns = [
    /^sponsored$/i,
    /related searches/i,
    /keep shopping for/i,
    /inspired by your browsing history/i,
    /your browsing history/i,
    /recently viewed/i,
    /deal of the day/i,
    /top picks for you/i,
    /brands related to your search/i,
    /customers who bought/i,
    /customers who viewed/i,
    /customers also bought/i,
    /products related to this item/i,
    /frequently bought together/i,
    /similar items/i,
    /more items to consider/i,
    /more items to explore/i,
    /videos for this product/i,
    /what other items do customers buy after viewing this item/i
  ];

  if (pageType === "results" || pageType === "product" || pageType === "utility") {
    hideSelectors([
      "#nav-xshop",
      "#nav-swmslot",
      "#desktop-banner",
      "#rhf",
      "[data-component-type='sp-sponsored-result']",
      "[data-component-type='sp-sponsored-result-grid']",
      "[cel_widget_id*='sp-sponsored']",
      "[cel_widget_id*='sp_detail']",
      "[cel_widget_id*='sims']"
    ]);
  }

  if (pageType === "results") {
    hideSearchResultsIfSponsored();
    hideAmazonSectionsByHeading([
      /^related searches$/i,
      /^brands related to your search$/i,
      /^results from shopping guides$/i,
      /^seen on social media/i,
      /^shop .* by feature/i,
      /^picks from amazon influencers$/i
    ]);
  }

  if (pageType === "product") {
    hideSelectors([
      "#sp-cc",
      "#sp-cc_feature_div",
      "#sp_detail",
      "#sp_detail_feature_div",
      "#purchase-sims-feature",
      "#purchase-sims-feature_feature_div",
      "#desktop-dp-sims_session-similarities-sims-feature",
      "#desktop-dp-sims_session-similarities-sims-feature_feature_div",
      "#desktop-dp-sims_session-similarities-dp_feature_div",
      "#sims-fbt",
      "#sims-fbt_feature_div",
      "#sims-consolidated-1_feature_div",
      "#sims-consolidated-2_feature_div"
    ]);
    hideAmazonSectionsByHeading(recommendationPatterns);
  }
}

function pruneRedditChrome(pageType) {
  const hideByText = (selectors, blockedLabels) => {
    for (const selector of selectors) {
      for (const node of document.querySelectorAll(selector)) {
        const label = node.textContent?.trim();
        if (label && blockedLabels.has(label)) {
          hideNode(node);
        }
      }
    }
  };

  const hideByHref = (selector, predicate) => {
    for (const node of document.querySelectorAll(selector)) {
      const href = node.getAttribute("href");
      if (href && predicate(href)) {
        hideNode(node);
      }
    }
  };

  const hideSelectors = (selectors) => {
    for (const selector of selectors) {
      for (const node of document.querySelectorAll(selector)) {
        hideNode(node);
      }
    }
  };

  if (pageType === "results") {
    hideByText(
      ["a", "button", "span"],
      new Set(["Communities", "Comments", "Media", "People", "Profiles"])
    );
    hideByHref("a[href*='/search/']", (href) => {
      try {
        const url = new URL(href, window.location.origin);
        if (!url.pathname.startsWith("/search")) {
          return false;
        }

        const type = (url.searchParams.get("type") || "posts").toLowerCase();
        return type !== "posts";
      } catch {
        return false;
      }
    });
    hideSelectors([
      "faceplate-tablist",
      "[role='tablist']",
      "[data-testid='search-subreddit-carousel']",
      "[data-testid='search-results-subreddits']",
      "[data-testid='search-results-comments']",
      "[data-testid='search-results-media']",
      "#flex-nav-collapse-button"
    ]);
    hideSectionByHeading("People also search for");
  }

  if (pageType === "thread" || pageType === "results" || pageType === "subreddit") {
    hideSelectors([
      "aside",
      "reddit-sidebar-nav",
      "#left-sidebar-container",
      "#flex-left-nav-container",
      "flex-left-nav-container",
      "#right-sidebar-container",
      "#right-sidebar-contents",
      "[data-testid='frontpage-sidebar']",
      "[data-testid='left-sidebar']",
      "[data-testid='right-sidebar-container']",
      "[data-testid='search-results-sticky-sidebar']",
      "[data-testid='search-results-sidebar']",
      "[slot='page-rail-left-content']",
      "[slot='page-rail-right-content']",
      "shreddit-post-recommendations",
      "shreddit-ad-post",
      "faceplate-tracker[noun='recommendation_unit']"
    ]);

    for (const node of document.querySelectorAll(".grid-container")) {
      if (!(node instanceof HTMLElement)) {
        continue;
      }

      node.style.display = "block";
      node.style.gridTemplateColumns = "minmax(0, 1fr)";
    }
  }

  hideRedditNsfwContent(pageType);
}

function hideNode(node) {
  if (!(node instanceof HTMLElement)) {
    return;
  }

  node.style.display = "none";
  node.style.visibility = "hidden";
}

function hideRedditNsfwContent(pageType) {
  let hiddenAnything = false;
  let communityBlocked = false;

  if (pageType === "subreddit" || pageType === "thread") {
    const subredditName = getCurrentRedditSubredditName();
    if (
      subredditName &&
      !matchesRedditAdultCommunityName(subredditName) &&
      !confirmedNsfwRedditCommunities.has(subredditName)
    ) {
      queueRedditCommunityOver18Check(subredditName);
    }

    if (shouldHideCurrentRedditCommunity()) {
      const main = document.querySelector("main");
      if (main instanceof HTMLElement) {
        hideNode(main);
        hiddenAnything = true;
        communityBlocked = true;
      }
    }
  }

  const seenContainers = new Set();
  for (const node of document.querySelectorAll(
    "shreddit-post, [data-testid='post-container'], [data-testid='search-post-unit'], article"
  )) {
    const container = getRedditContentContainer(node);
    if (!(container instanceof HTMLElement) || seenContainers.has(container)) {
      continue;
    }

    seenContainers.add(container);
    if (!nodeHasRedditNsfwFlag(container)) {
      continue;
    }

    hideNode(container);
    hiddenAnything = true;
  }

  const seenLinkContainers = new Set();
  for (const link of document.querySelectorAll("a[href^='/r/'], a[href*='reddit.com/r/']")) {
    if (!(link instanceof HTMLAnchorElement) || !isRedditAdultCommunityLink(link)) {
      continue;
    }

    const container =
      link.closest("li, article, [data-testid='search-subreddit-result'], div, section") || link;
    if (!(container instanceof HTMLElement) || seenLinkContainers.has(container)) {
      continue;
    }

    seenLinkContainers.add(container);
    hideNode(container);
    hiddenAnything = true;
  }

  if (hiddenAnything) {
    mountSurfaceNote(
      communityBlocked
        ? "Velos blocked this NSFW community."
        : "Velos hid Reddit NSFW content."
    );
    return;
  }

  removeSurfaceNote();
}

function queueRedditCommunityOver18Check(name) {
  if (redditOver18Lookups.has(name)) {
    return;
  }

  redditOver18Lookups.set(
    name,
    lookupRedditCommunityOver18(name)
      .then((over18) => {
        if (over18) {
          confirmedNsfwRedditCommunities.add(name);
          scheduleEnforce();
        }
      })
      .catch(() => {})
  );
}

async function lookupRedditCommunityOver18(name) {
  const cached = await readRedditNsfwCommunityCache(name);
  if (cached !== null) {
    return cached;
  }

  let over18 = false;
  try {
    const response = await fetch(
      `https://www.reddit.com/r/${encodeURIComponent(name)}/about.json?raw_json=1`,
      { credentials: "omit", cache: "no-store" }
    );
    if (!response.ok) {
      return false;
    }
    const payload = await response.json();
    over18 = Boolean(payload?.data?.over18 ?? payload?.data?.over_18);
  } catch {
    return false;
  }

  await writeRedditNsfwCommunityCache(name, over18);
  return over18;
}

async function readRedditNsfwCommunityCache(name) {
  try {
    const { [REDDIT_NSFW_CACHE_KEY]: cache = {} } = await extensionApi.storage.local.get({
      [REDDIT_NSFW_CACHE_KEY]: {}
    });
    const entry = cache?.[name];
    if (!entry || typeof entry.checkedAt !== "number") {
      return null;
    }
    if (Date.now() - entry.checkedAt > REDDIT_NSFW_CACHE_TTL_MS) {
      return null;
    }
    return Boolean(entry.over18);
  } catch {
    return null;
  }
}

async function writeRedditNsfwCommunityCache(name, over18) {
  try {
    const { [REDDIT_NSFW_CACHE_KEY]: cache = {} } = await extensionApi.storage.local.get({
      [REDDIT_NSFW_CACHE_KEY]: {}
    });
    cache[name] = { over18, checkedAt: Date.now() };
    const names = Object.keys(cache);
    if (names.length > REDDIT_NSFW_CACHE_MAX_ENTRIES) {
      names.sort((a, b) => cache[a].checkedAt - cache[b].checkedAt);
      for (const stale of names.slice(0, names.length - REDDIT_NSFW_CACHE_MAX_ENTRIES)) {
        delete cache[stale];
      }
    }
    await extensionApi.storage.local.set({ [REDDIT_NSFW_CACHE_KEY]: cache });
  } catch {
    return;
  }
}

function getRedditContentContainer(node) {
  if (!(node instanceof Element)) {
    return null;
  }

  return (
    node.closest(
      "shreddit-post, [data-testid='post-container'], [data-testid='search-post-unit'], article, li, faceplate-tracker"
    ) || node
  );
}

function shouldHideCurrentRedditCommunity() {
  const subredditName = getCurrentRedditSubredditName();
  if (
    subredditName &&
    (matchesRedditAdultCommunityName(subredditName) ||
      confirmedNsfwRedditCommunities.has(subredditName))
  ) {
    return true;
  }

  for (const node of document.querySelectorAll("shreddit-subreddit-header, [data-testid='subreddit-header'], main h1")) {
    if (nodeHasRedditNsfwFlag(node)) {
      return true;
    }
  }

  return false;
}

function getCurrentRedditSubredditName(pathname = window.location.pathname) {
  const match = pathname.match(/^\/r\/([^/]+)/i);
  return match ? decodeURIComponent(match[1]).toLowerCase() : "";
}

function isRedditAdultCommunityLink(link) {
  const href = link.getAttribute("href");
  if (!href) {
    return false;
  }

  try {
    const url = new URL(href, window.location.origin);
    const match = url.pathname.match(/^\/r\/([^/]+)/i);
    if (!match) {
      return false;
    }

    const name = decodeURIComponent(match[1]).toLowerCase();
    return Boolean(
      matchesRedditAdultCommunityName(name) || confirmedNsfwRedditCommunities.has(name)
    );
  } catch {
    return false;
  }
}

function matchesRedditAdultCommunityName(name) {
  return REDDIT_ADULT_COMMUNITY_KEYWORDS.some((keyword) => name.includes(keyword));
}

function nodeHasRedditNsfwFlag(node) {
  if (!(node instanceof Element)) {
    return false;
  }

  const ownTextLabel = normalizeNodeText(node.textContent || "").toLowerCase();
  if (ownTextLabel.length <= 16 && REDDIT_NSFW_BADGE_LABELS.includes(ownTextLabel)) {
    return true;
  }

  if (node.matches(REDDIT_NSFW_FLAG_SELECTOR) || node.querySelector(REDDIT_NSFW_FLAG_SELECTOR)) {
    return true;
  }

  const badgeNodes = node.matches(REDDIT_BADGE_SELECTOR)
    ? [node, ...node.querySelectorAll(REDDIT_BADGE_SELECTOR)]
    : Array.from(node.querySelectorAll(REDDIT_BADGE_SELECTOR));

  for (const badge of badgeNodes) {
    if (!(badge instanceof Element)) {
      continue;
    }

    const label = normalizeNodeText(
      badge.getAttribute("aria-label") || badge.getAttribute("title") || badge.textContent || ""
    ).toLowerCase();
    if (REDDIT_NSFW_BADGE_LABELS.includes(label)) {
      return true;
    }
  }

  return false;
}

function normalizeNodeText(value) {
  return value.replace(/\s+/g, " ").trim();
}

function findAmazonFeatureSectionContainer(node) {
  const candidates = [
    node.closest("[id$='_feature_div']"),
    node.closest("[data-cel-widget]"),
    node.closest("[cel_widget_id]"),
    node.closest("[data-component-type]"),
    node.closest(".s-widget-container"),
    node.closest(".a-section"),
    node.closest(".sg-col-inner"),
    node.closest("section"),
    node.parentElement
  ];

  for (const candidate of candidates) {
    if (!(candidate instanceof HTMLElement)) {
      continue;
    }

    const tagName = candidate.tagName.toLowerCase();
    if (tagName === "html" || tagName === "body" || tagName === "main") {
      continue;
    }

    if (candidate.id === "search" || candidate.id === "dp-container" || candidate.id === "dp") {
      continue;
    }

    return candidate;
  }

  return null;
}

function hideSectionByHeading(label) {
  for (const node of document.querySelectorAll("div, section, h2, h3")) {
    const text = node.textContent?.trim();
    if (text !== label) {
      continue;
    }

    hideNode(node);
    let sibling = node.nextElementSibling;
    while (sibling) {
      hideNode(sibling);
      sibling = sibling.nextElementSibling;
    }
  }
}

function injectSiteStyle(id, cssText) {
  let style = document.getElementById(id);
  if (!style) {
    style = document.createElement("style");
    style.id = id;
    document.documentElement.appendChild(style);
  }
  style.textContent = cssText;
}

async function loadSettings() {
  const [stored, local] = await Promise.all([
    extensionApi.storage.sync.get(DEFAULT_SETTINGS),
    extensionApi.storage.local.get({ hardBlockTotpSecret: "" })
  ]);
  return {
    searchOnlyRules: normalizeSearchOnlyRules(stored.searchOnlyRules),
    hardBlock: {
      ...DEFAULT_SETTINGS.hardBlock,
      ...(stored.hardBlock || {}),
      enabled: true,
      bypassMinutes: MAX_BYPASS_MINUTES,
      requireTotp: true,
      totpSecret: local.hardBlockTotpSecret || ""
    },
    bypassLog: stored.bypassLog || []
  };
}

async function getActiveBypass(hostname) {
  const { activeBypasses = {} } = await extensionApi.storage.local.get({ activeBypasses: {} });
  const candidate = activeBypasses[hostname];

  if (!candidate) {
    return null;
  }

  if (candidate.expiresAt <= Date.now()) {
    delete activeBypasses[hostname];
    await extensionApi.storage.local.set({ activeBypasses });
    return null;
  }

  return candidate;
}

async function setBypass(hostname, entry) {
  const { activeBypasses = {} } = await extensionApi.storage.local.get({ activeBypasses: {} });
  activeBypasses[hostname] = entry;
  await extensionApi.storage.local.set({ activeBypasses });
}

async function appendBypassLog(entry) {
  const { bypassLog = [] } = await extensionApi.storage.sync.get({ bypassLog: [] });
  const nextLog = [entry, ...bypassLog].slice(0, 20);
  await extensionApi.storage.sync.set({ bypassLog: nextLog });
}

function isYouTubeHost(hostname) {
  const normalized = normalizeHostForMatch(hostname);
  return (
    normalized === "youtube.com" ||
    normalized === "m.youtube.com" ||
    normalized.endsWith(".youtube.com")
  );
}

async function loadYouTubeFocusSession() {
  const { [YOUTUBE_FOCUS_SESSION_KEY]: session = null } = await extensionApi.storage.local.get({
    [YOUTUBE_FOCUS_SESSION_KEY]: null
  });
  if (!isYouTubeFocusSessionActive(session)) {
    if (session) {
      await extensionApi.storage.local.remove(YOUTUBE_FOCUS_SESSION_KEY);
    }
    return null;
  }
  return session;
}

function isYouTubeFocusSessionActive(session) {
  return Boolean(
    session &&
      typeof session.goal === "string" &&
      session.goal.trim() &&
      typeof session.expiresAt === "number" &&
      session.expiresAt > Date.now()
  );
}

function createYouTubeFocusSession(goal) {
  const now = Date.now();
  return {
    goal,
    verifiedAt: now,
    lastActiveAt: now,
    expiresAt: now + YOUTUBE_FOCUS_IDLE_MS,
    allowedVideoIds: {},
    blockedVideoIds: {}
  };
}

async function saveYouTubeFocusSession(session) {
  await extensionApi.storage.local.set({ [YOUTUBE_FOCUS_SESSION_KEY]: session });
}

async function touchYouTubeFocusSession(session) {
  const now = Date.now();
  if (typeof session.lastActiveAt === "number" && now - session.lastActiveAt < 30 * 1000) {
    return;
  }

  await saveYouTubeFocusSession({
    ...session,
    lastActiveAt: now,
    expiresAt: now + YOUTUBE_FOCUS_IDLE_MS
  });
}

function getCachedYouTubeFocusDecision(session, videoId) {
  if (!videoId) {
    return null;
  }
  if (session.allowedVideoIds?.[videoId]) {
    return { allowed: true, ready: true, reason: "This video already matched the focus goal." };
  }
  const blockedReason = session.blockedVideoIds?.[videoId];
  if (blockedReason) {
    return { allowed: false, ready: true, reason: blockedReason };
  }
  return null;
}

async function cacheYouTubeFocusDecision(session, videoId, decision) {
  if (!videoId || !decision.ready) {
    return;
  }
  const nextSession = {
    ...session,
    allowedVideoIds: { ...(session.allowedVideoIds || {}) },
    blockedVideoIds: { ...(session.blockedVideoIds || {}) }
  };
  if (decision.allowed) {
    nextSession.allowedVideoIds[videoId] = true;
    delete nextSession.blockedVideoIds[videoId];
  } else {
    nextSession.blockedVideoIds[videoId] = decision.reason;
    delete nextSession.allowedVideoIds[videoId];
  }
  await saveYouTubeFocusSession(nextSession);
}

function getYouTubeVideoId(href) {
  try {
    const url = new URL(href);
    return url.searchParams.get("v") || "";
  } catch {
    return "";
  }
}

function classifyYouTubeFocusVideo(goal) {
  const metadata = getCurrentYouTubeVideoMetadata();
  if (!metadata.ready) {
    return {
      allowed: false,
      ready: false,
      reason: "Waiting for YouTube video details."
    };
  }

  return classifyYouTubeFocusMetadata(goal, metadata);
}

function classifyYouTubeFocusMetadata(goal, metadata) {
  const goalTokens = tokenizeFocusText(goal);
  const haystack = [
    metadata.title,
    metadata.channel,
    metadata.description,
    metadata.playlist
  ].join(" ");
  const haystackTokens = new Set(tokenizeFocusText(haystack, { keepCommonLearningWords: true }));
  const overlap = goalTokens.filter((token) => haystackTokens.has(token));
  const overlapRatio = goalTokens.length ? overlap.length / goalTokens.length : 0;
  const lowerText = haystack.toLowerCase();
  const tutorialSignals = YOUTUBE_FOCUS_TUTORIAL_TERMS.filter((term) =>
    lowerText.includes(term)
  );
  const driftSignals = YOUTUBE_FOCUS_DRIFT_TERMS.filter((term) =>
    lowerText.includes(term)
  );
  const looksLikeShort =
    window.location.pathname.startsWith("/shorts") ||
    (metadata.durationSeconds > 0 && metadata.durationSeconds <= 90);
  const strongGoalMatch =
    overlap.length >= Math.min(2, goalTokens.length) || overlapRatio >= 0.55;
  const enoughGoalMatch = overlap.length >= 1 && overlapRatio >= 0.34;

  if (!goalTokens.length) {
    return {
      allowed: false,
      ready: true,
      reason: "The focus goal is too broad."
    };
  }

  if (looksLikeShort) {
    return {
      allowed: false,
      ready: true,
      reason: "Short-form YouTube does not match focus mode."
    };
  }

  if (driftSignals.length > 0 && !strongGoalMatch) {
    return {
      allowed: false,
      ready: true,
      reason: `Looks like ${driftSignals[0]} content rather than the current focus goal.`
    };
  }

  if (strongGoalMatch) {
    return {
      allowed: true,
      ready: true,
      reason: "Video matches the current focus goal."
    };
  }

  if (enoughGoalMatch && tutorialSignals.length > 0) {
    return {
      allowed: true,
      ready: true,
      reason: "Video appears educational and matches the focus goal."
    };
  }

  return {
    allowed: false,
    ready: true,
    reason:
      tutorialSignals.length > 0
        ? "This looks educational, but it does not match the current focus goal closely enough."
        : "Title and channel do not match the current focus goal."
  };
}

function getCurrentYouTubeVideoMetadata() {
  const title =
    getTextFromFirstSelector([
      "ytd-watch-metadata h1 yt-formatted-string",
      "h1.ytd-watch-metadata",
      "h1.title",
      "meta[name='title']"
    ]) || cleanYouTubeDocumentTitle(document.title);
  const channel = getTextFromFirstSelector([
    "ytd-watch-metadata ytd-channel-name yt-formatted-string",
    "#owner ytd-channel-name yt-formatted-string",
    "ytd-video-owner-renderer ytd-channel-name yt-formatted-string"
  ]);
  const description = getTextFromFirstSelector([
    "ytd-watch-metadata #description-inline-expander",
    "#description yt-formatted-string",
    "meta[name='description']"
  ]);
  const playlist = getTextFromFirstSelector([
    "ytd-playlist-panel-renderer #title",
    "ytd-playlist-panel-renderer yt-formatted-string"
  ]);
  const durationSeconds = readYouTubeDurationSeconds();

  return {
    ready: Boolean(title && cleanYouTubeDocumentTitle(title) !== "YouTube"),
    title,
    channel,
    description,
    playlist,
    durationSeconds
  };
}

function getTextFromFirstSelector(selectors) {
  for (const selector of selectors) {
    const node = document.querySelector(selector);
    if (!node) {
      continue;
    }
    const content =
      String(node.tagName || "").toLowerCase() === "meta"
        ? node.getAttribute("content")
        : node.textContent;
    const text = String(content || "").trim();
    if (text) {
      return text;
    }
  }
  return "";
}

function cleanYouTubeDocumentTitle(title) {
  return String(title || "")
    .replace(/\s+-\s+YouTube$/i, "")
    .trim();
}

function readYouTubeDurationSeconds() {
  const text = getTextFromFirstSelector([
    ".ytp-time-duration",
    "span.ytd-thumbnail-overlay-time-status-renderer"
  ]);
  const parts = text
    .trim()
    .split(":")
    .map((part) => Number(part));
  if (!parts.length || parts.some((part) => Number.isNaN(part))) {
    return 0;
  }
  return parts.reduce((total, part) => total * 60 + part, 0);
}

function normalizeYouTubeFocusGoal(value) {
  return String(value || "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 120);
}

function tokenizeFocusText(value, options = {}) {
  const keepCommonLearningWords = Boolean(options.keepCommonLearningWords);
  const stopWords = new Set(
    keepCommonLearningWords
      ? YOUTUBE_FOCUS_STOP_WORDS.filter((word) => !YOUTUBE_FOCUS_TUTORIAL_TERMS.includes(word))
      : YOUTUBE_FOCUS_STOP_WORDS
  );
  return Array.from(
    new Set(
      String(value || "")
        .toLowerCase()
        .replace(/[^a-z0-9+#.]+/g, " ")
        .split(/\s+/)
        .map((token) => token.trim())
        .filter((token) => token.length >= 2 && !stopWords.has(token))
    )
  );
}

function normalizeSearchOnlyRules(storedRules = {}) {
  return {
    youtube: { enabled: true },
    reddit: { enabled: true },
    amazon: { enabled: true }
  };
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

function clampMinutes(value, maximum) {
  if (Number.isNaN(value) || value < 1) {
    return 0;
  }
  return Math.min(Math.max(1, Math.round(value)), Math.max(1, maximum));
}
