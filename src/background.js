const MAX_BYPASS_MINUTES = 180;
const QUOTE_CACHE_KEY = "hardBlockQuoteCache";
const QUOTE_CACHE_TTL_MS = 60 * 60 * 1000;
const ZEN_QUOTES_BATCH_URL = "https://zenquotes.io/api/quotes";
const ADULT_BLOCKLIST_CACHE_KEY = "adultDomainBlocklistCache";
const ADULT_BLOCKLIST_TTL_MS = 24 * 60 * 60 * 1000;
const STEVENBLACK_PORN_ONLY_URL =
  "https://raw.githubusercontent.com/StevenBlack/hosts/master/alternates/porn-only/hosts";
const extensionApi = globalThis.browser ?? globalThis.chrome;

const FALLBACK_QUOTES = Object.freeze([
  {
    text: "Discipline is choosing between what you want now and what you want most.",
    author: "Abraham Lincoln"
  },
  {
    text: "Success is the sum of small efforts, repeated day in and day out.",
    author: "Robert Collier"
  },
  {
    text: "Dreams do not work unless you do.",
    author: "John C. Maxwell"
  }
]);

const ADULT_STRICT_HOST_KEYWORDS = Object.freeze(["sex"]);

const ADULT_LOOSE_HOST_KEYWORDS = Object.freeze([
  "porn",
  "xxx",
  "hentai",
  "nsfw"
]);

const ADULT_BRAND_HOST_KEYWORDS = Object.freeze([
  "redtube",
  "youporn",
  "xvideos",
  "xhamster",
  "xnxx",
  "pornhub",
  "brazzers",
  "onlyfans",
  "spankbang"
]);

const PINNED_ADULT_HOSTS = Object.freeze([
  "toonily.com",
  "toongod.org",
  "webtoon.org"
]);

const ADULT_WEBTOON_CONTEXT_KEYWORDS = Object.freeze([
  "toon",
  "toons",
  "webtoon",
  "manhwa",
  "manhwas"
]);

const ADULT_WEBTOON_MATURE_KEYWORDS = Object.freeze([
  "18",
  "adult",
  "ecchi",
  "hentai",
  "nsfw",
  "porn",
  "sex",
  "smut",
  "xxx",
  "yaoi",
  "yuri"
]);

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

extensionApi.runtime.onInstalled.addListener(async () => {
  const current = await extensionApi.storage.sync.get(DEFAULT_SETTINGS);
  await extensionApi.storage.sync.set({
    searchOnlyRules: normalizeSearchOnlyRules(current.searchOnlyRules),
    hardBlock: {
      ...DEFAULT_SETTINGS.hardBlock,
      ...(current.hardBlock || {}),
      enabled: true,
      bypassMinutes: MAX_BYPASS_MINUTES,
      requireTotp: true
    },
    bypassLog: current.bypassLog || []
  });

  void warmAdultBlocklistCache();
});

extensionApi.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type === "focus-mode:navigate" && typeof message.url === "string") {
    if (!sender.tab?.id) {
      sendResponse({ ok: false, error: "No sender tab was available for navigation." });
      return undefined;
    }

    extensionApi.tabs
      .update(sender.tab.id, { url: message.url })
      .then(() => {
        sendResponse({ ok: true });
      })
      .catch((error) => {
        sendResponse({ ok: false, error: String(error) });
      });

    return true;
  }

  if (message?.type === "focus-mode:quote") {
    void getHardBlockQuote()
      .then((quote) => {
        sendResponse({ ok: true, quote });
      })
      .catch((error) => {
        sendResponse({ ok: false, error: String(error), quote: getFallbackQuote() });
      });

    return true;
  }

  if (message?.type === "focus-mode:adult-check" && typeof message.hostname === "string") {
    void getAdultBlockMatch(message.hostname)
      .then((match) => {
        sendResponse({ ok: true, match });
      })
      .catch((error) => {
        sendResponse({ ok: false, error: String(error), match: "" });
      });

    return true;
  }

  return undefined;
});

function normalizeSearchOnlyRules(storedRules = {}) {
  return {
    youtube: { enabled: true },
    reddit: { enabled: true },
    amazon: { enabled: true }
  };
}

async function getHardBlockQuote() {
  const cachedQuotes = await loadCachedQuotes();
  if (cachedQuotes.length > 0) {
    return pickRandomQuote(cachedQuotes);
  }

  const liveQuotes = await fetchQuotesFromZenQuotes();
  if (liveQuotes.length > 0) {
    await extensionApi.storage.local.set({
      [QUOTE_CACHE_KEY]: {
        fetchedAt: Date.now(),
        quotes: liveQuotes
      }
    });
    return pickRandomQuote(liveQuotes);
  }

  return getFallbackQuote();
}

async function loadCachedQuotes() {
  const { [QUOTE_CACHE_KEY]: cache = null } = await extensionApi.storage.local.get({
    [QUOTE_CACHE_KEY]: null
  });
  if (!cache || !Array.isArray(cache.quotes) || typeof cache.fetchedAt !== "number") {
    return [];
  }

  if (Date.now() - cache.fetchedAt > QUOTE_CACHE_TTL_MS) {
    return [];
  }

  return sanitizeQuoteList(cache.quotes);
}

async function fetchQuotesFromZenQuotes() {
  const response = await fetch(ZEN_QUOTES_BATCH_URL, {
    method: "GET",
    cache: "no-store"
  });

  if (!response.ok) {
    throw new Error(`Quote API request failed with ${response.status}`);
  }

  const payload = await response.json();
  return sanitizeQuoteList(payload);
}

function sanitizeQuoteList(payload) {
  if (!Array.isArray(payload)) {
    return [];
  }

  return payload
    .map((entry) => ({
      text: String(entry?.q || "").trim(),
      author: String(entry?.a || "").trim()
    }))
    .filter((entry) => entry.text && entry.author);
}

function pickRandomQuote(quotes) {
  if (!Array.isArray(quotes) || quotes.length === 0) {
    return getFallbackQuote();
  }

  return quotes[Math.floor(Math.random() * quotes.length)];
}

function getFallbackQuote() {
  return FALLBACK_QUOTES[Math.floor(Math.random() * FALLBACK_QUOTES.length)];
}

let adultBlocklistSetPromise = null;
let adultBlocklistSetLoadedAt = 0;

async function warmAdultBlocklistCache() {
  try {
    await ensureAdultBlocklistSet();
  } catch {
    return;
  }
}

async function getAdultBlockMatch(hostname) {
  const normalizedHostname = normalizeHostForMatch(hostname);
  if (!normalizedHostname) {
    return "";
  }

  const keywordMatch = matchAdultKeywordHost(normalizedHostname);
  if (keywordMatch) {
    return keywordMatch;
  }

  const adultWebtoonMatch = matchAdultWebtoonHost(normalizedHostname);
  if (adultWebtoonMatch) {
    return adultWebtoonMatch;
  }

  const blocklistSet = await ensureAdultBlocklistSet();
  return matchHostnameAgainstSet(normalizedHostname, blocklistSet);
}

async function ensureAdultBlocklistSet() {
  const cacheExpired =
    adultBlocklistSetLoadedAt > 0 &&
    Date.now() - adultBlocklistSetLoadedAt > ADULT_BLOCKLIST_TTL_MS;

  if (!adultBlocklistSetPromise || cacheExpired) {
    adultBlocklistSetPromise = loadAdultBlocklistSet()
      .then((blocklistSet) => {
        adultBlocklistSetLoadedAt = Date.now();
        return blocklistSet;
      })
      .catch((error) => {
        adultBlocklistSetPromise = null;
        adultBlocklistSetLoadedAt = 0;
        throw error;
      });
  }

  return await adultBlocklistSetPromise;
}

async function loadAdultBlocklistSet() {
  const cachedDomains = await loadCachedAdultDomains();
  if (cachedDomains.length > 0) {
    return new Set(mergePinnedAdultDomains(cachedDomains));
  }

  try {
    const liveDomains = await fetchAdultDomains();
    if (liveDomains.length > 0) {
      await extensionApi.storage.local.set({
        [ADULT_BLOCKLIST_CACHE_KEY]: {
          fetchedAt: Date.now(),
          domains: liveDomains
        }
      });
      return new Set(mergePinnedAdultDomains(liveDomains));
    }

    const staleDomains = await loadCachedAdultDomains({ allowExpired: true });
    if (staleDomains.length > 0) {
      return new Set(mergePinnedAdultDomains(staleDomains));
    }
  } catch {
    const staleDomains = await loadCachedAdultDomains({ allowExpired: true });
    return new Set(mergePinnedAdultDomains(staleDomains));
  }

  return new Set(mergePinnedAdultDomains([]));
}

async function loadCachedAdultDomains(options = {}) {
  const { [ADULT_BLOCKLIST_CACHE_KEY]: cache = null } = await extensionApi.storage.local.get({
    [ADULT_BLOCKLIST_CACHE_KEY]: null
  });
  if (!cache || !Array.isArray(cache.domains) || typeof cache.fetchedAt !== "number") {
    return [];
  }

  if (!options.allowExpired && Date.now() - cache.fetchedAt > ADULT_BLOCKLIST_TTL_MS) {
    return [];
  }

  return sanitizeAdultDomains(cache.domains);
}

async function fetchAdultDomains() {
  const response = await fetch(STEVENBLACK_PORN_ONLY_URL, {
    method: "GET",
    cache: "no-store"
  });

  if (!response.ok) {
    throw new Error(`Adult blocklist request failed with ${response.status}`);
  }

  const text = await response.text();
  return parseAdultDomainsFromHosts(text);
}

function parseAdultDomainsFromHosts(text) {
  return sanitizeAdultDomains(
    text
      .split(/\r?\n/)
      .map((line) => {
        const cleaned = line.trim();
        if (!cleaned || cleaned.startsWith("#")) {
          return "";
        }

        const parts = cleaned.split(/\s+/);
        return parts.length >= 2 ? parts[1] : "";
      })
  );
}

function sanitizeAdultDomains(domains) {
  return Array.from(
    new Set(
      domains
        .map((domain) => normalizeHostForMatch(domain))
        .filter(Boolean)
    )
  );
}

function mergePinnedAdultDomains(domains) {
  return sanitizeAdultDomains([...(Array.isArray(domains) ? domains : []), ...PINNED_ADULT_HOSTS]);
}

function matchAdultKeywordHost(hostname) {
  const alphaTokens = splitAlphabeticTokens(hostname);
  for (const keyword of ADULT_STRICT_HOST_KEYWORDS) {
    if (alphaTokens.includes(keyword)) {
      return hostname;
    }
  }

  for (const keyword of ADULT_LOOSE_HOST_KEYWORDS) {
    if (hostname.includes(keyword)) {
      return hostname;
    }
  }

  for (const keyword of ADULT_BRAND_HOST_KEYWORDS) {
    if (hostname.includes(keyword)) {
      return hostname;
    }
  }

  return "";
}

function splitAlphabeticTokens(hostname) {
  return String(hostname || "")
    .toLowerCase()
    .split(/[^a-z]+/)
    .filter(Boolean);
}

function matchAdultWebtoonHost(hostname) {
  const hasWebtoonContext = ADULT_WEBTOON_CONTEXT_KEYWORDS.some((keyword) =>
    hostname.includes(keyword)
  );
  if (!hasWebtoonContext) {
    return "";
  }

  const hasAdultSignal = ADULT_WEBTOON_MATURE_KEYWORDS.some((keyword) =>
    hostname.includes(keyword)
  );
  return hasAdultSignal ? hostname : "";
}

function matchHostnameAgainstSet(hostname, domainSet) {
  if (!(domainSet instanceof Set) || domainSet.size === 0) {
    return "";
  }

  const parts = hostname.split(".");
  for (let index = 0; index < parts.length - 1; index += 1) {
    const candidate = parts.slice(index).join(".");
    if (domainSet.has(candidate)) {
      return candidate;
    }
  }

  return "";
}

function normalizeHostForMatch(value) {
  const trimmed = String(value || "").trim().toLowerCase();
  if (!trimmed) {
    return "";
  }

  try {
    const candidate = trimmed.includes("://") ? trimmed : `https://${trimmed}`;
    const url = new URL(candidate);
    return url.hostname.replace(/^www\./, "");
  } catch {
    return trimmed.replace(/^www\./, "").replace(/\/.*$/, "");
  }
}
