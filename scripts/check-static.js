const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const crypto = require("node:crypto");

const ROOT = path.resolve(__dirname, "..");
const MAX_BYPASS_MINUTES = 180;

async function main() {
  const results = [];

  await runSection(results, "constants", checkConstants);
  await runSection(results, "popup markup", checkPopupMarkup);
  await runSection(results, "popup helpers", checkPopupHelpers);
  await runSection(results, "content helpers", checkContentHelpers);
  await runSection(results, "background helpers", checkBackgroundHelpers);

  const failures = results.filter((result) => result.status === "failed");
  const summary = {
    passed: results.length - failures.length,
    failed: failures.length,
    results
  };

  if (failures.length > 0) {
    process.stderr.write(`${JSON.stringify(summary, null, 2)}\n`);
    process.exitCode = 1;
    return;
  }

  process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
}

async function runSection(results, name, fn) {
  try {
    await Promise.resolve(fn());
    results.push({ name, status: "passed" });
  } catch (error) {
    results.push({
      name,
      status: "failed",
      error: error instanceof Error ? error.message : String(error)
    });
  }
}

function checkConstants() {
  const files = ["src/background.js", "src/content.js", "src/popup.js"];
  for (const file of files) {
    const source = read(file);
    assert.match(
      source,
      /const MAX_BYPASS_MINUTES = 180;/,
      `${file} should cap bypasses at 180 minutes`
    );
    assert.match(
      source,
      /amazon:\s*\{\s*enabled:\s*true\s*\}/,
      `${file} should enable the Amazon stripped mode`
    );
  }

  const popupHtml = read("popup.html");
  const contentSource = read("src/content.js");
  assert.match(
    popupHtml,
    /up to three hours/i,
    "popup copy should describe the three-hour maximum unlock"
  );
  assert.match(
    popupHtml,
    />\s*Authentication\s*</i,
    "popup should label the setup section as Authentication"
  );
  assert.match(
    contentSource,
    /hosts:\s*\["youtube\.com",\s*"www\.youtube\.com",\s*"m\.youtube\.com"\]/,
    "YouTube site rules should include the mobile host"
  );
  assert.match(
    contentSource,
    /hosts:\s*\["reddit\.com",\s*"www\.reddit\.com",\s*"new\.reddit\.com",\s*"old\.reddit\.com"\]/,
    "Reddit site rules should include the supported host variants"
  );
  assert.match(
    contentSource,
    /hosts:\s*\["amazon\.com",\s*"www\.amazon\.com",\s*"smile\.amazon\.com",\s*"m\.amazon\.com",\s*"amazon\.ca",\s*"www\.amazon\.ca"\]/,
    "Amazon site rules should include the .com and .ca host variants"
  );
  assert.match(
    contentSource,
    /actionUrl:\s*"\/s"/,
    "Amazon search overlay should use a relative action so searches stay on the current Amazon domain"
  );
  assert.match(
    contentSource,
    /focus-hard-block-form" novalidate/,
    "hard-block form must disable native validation so the JS handler can clamp minutes"
  );
  assert.match(
    contentSource,
    /const YOUTUBE_FOCUS_SESSION_KEY = "youtubeFocusSession";/,
    "YouTube focus unlock should persist a local focus session"
  );
  assert.match(
    contentSource,
    /const YOUTUBE_FOCUS_IDLE_MS = 20 \* 60 \* 1000;/,
    "YouTube focus sessions should expire after 20 minutes idle"
  );
}

function checkPopupMarkup() {
  const popupHtml = read("popup.html");
  const htmlIds = new Set(Array.from(popupHtml.matchAll(/\bid="([^"]+)"/g), (match) => match[1]));
  const popupSource = read("src/popup.js");
  const requiredIds = Array.from(
    popupSource.matchAll(/document\.getElementById\("([^"]+)"\)/g),
    (match) => match[1]
  );

  for (const id of requiredIds) {
    assert.ok(htmlIds.has(id), `popup.html is missing required id "${id}"`);
  }
}

function checkPopupHelpers() {
  const popup = createPopupContext();

  assert.equal(popup.normalizeHost("https://www.x.com/path"), "x.com");
  assert.deepEqual(
    Array.from(popup.parseBlockedHosts("x.com\nwww.x.com\ninstagram.com")),
    ["instagram.com", "x.com"]
  );
  assert.match(
    popup.buildTotpUri("ABCDEF"),
    /otpauth:\/\/totp\/Velos\?secret=ABCDEF/,
    "TOTP URI should be branded for Velos"
  );
  assert.equal(popup.formatDuration(MAX_BYPASS_MINUTES * 60 * 1000), "3h");

  const bypassStore = {
    activeBypasses: {
      "twitter.com": { expiresAt: Date.now() + 1000 },
      "sub.instagram.com": { expiresAt: Date.now() + 1000 },
      "reddit.com": { expiresAt: Date.now() + 1000 }
    }
  };
  let writtenBypasses = null;
  popup.browser.storage.local.get = async (defaults) => {
    if ("activeBypasses" in defaults) {
      return { activeBypasses: structuredClone(bypassStore.activeBypasses) };
    }
    if ("dailyBreak" in defaults) {
      return defaults;
    }
    return defaults;
  };
  popup.browser.storage.local.set = async (value) => {
    writtenBypasses = value.activeBypasses;
  };

  return popup
    .clearBypassesForHosts(["instagram.com", "x.com"])
    .then(async () => {
      assert.deepEqual(
        writtenBypasses,
        {
          "twitter.com": { expiresAt: bypassStore.activeBypasses["twitter.com"].expiresAt },
          "reddit.com": { expiresAt: bypassStore.activeBypasses["reddit.com"].expiresAt }
        },
        "clearing bypasses should remove both direct and aliased blocked hosts"
      );

      const now = Date.now();
      popup.browser.storage.local.get = async (defaults) => {
        if ("dailyBreak" in defaults) {
          return {
            dailyBreak: {
              startsAt: now - 10 * 60 * 1000,
              expiresAt: now + 50 * 60 * 1000,
              cooldownUntil: now + (24 * 60 + 50) * 60 * 1000
            }
          };
        }
        return defaults;
      };

      const activeBreak = await popup.loadDailyBreakState();
      assert.equal(activeBreak.active, true);
      assert.equal(activeBreak.available, false);
      assert.ok(activeBreak.activeRemainingMs > 0);

      popup.browser.storage.local.get = async (defaults) => {
        if ("dailyBreak" in defaults) {
          return {
            dailyBreak: {
              startsAt: now - 25 * 60 * 1000,
              expiresAt: 0,
              cooldownUntil: 0,
              pausedAt: now,
              remainingMs: 95 * 60 * 1000
            }
          };
        }
        return defaults;
      };

      const pausedBreak = await popup.loadDailyBreakState();
      assert.equal(pausedBreak.active, false);
      assert.equal(pausedBreak.paused, true);
      assert.equal(pausedBreak.available, true);
      assert.equal(pausedBreak.remainingMs, 95 * 60 * 1000);

      popup.browser.storage.local.get = async (defaults) => {
        if ("dailyBreak" in defaults) {
          return {
            dailyBreak: {
              startsAt: now - 2 * 60 * 60 * 1000,
              expiresAt: now - 70 * 60 * 1000,
              cooldownUntil: now + 10 * 60 * 1000
            }
          };
        }
        return defaults;
      };

      const cooldownBreak = await popup.loadDailyBreakState();
      assert.equal(cooldownBreak.active, false);
      assert.equal(cooldownBreak.available, false);
      assert.ok(cooldownBreak.availableInMs > 0);

      const secret = "JBSWY3DPEHPK3PXP";
      const timestampSeconds = 1718040000;
      const expectedCode = independentTotp(secret, timestampSeconds);
      const actualCode = await popup.generateTotp(secret, timestampSeconds);
      assert.equal(actualCode, expectedCode, "popup TOTP generation should match a reference implementation");

      const realNow = popup.Date.now;
      popup.Date.now = () => timestampSeconds * 1000;
      try {
        assert.equal(await popup.verifyTotpCode(secret, expectedCode), true);
      } finally {
        popup.Date.now = realNow;
      }
    });
}

async function checkContentHelpers() {
  const content = createContentContext();

  assert.equal(content.getYouTubePageType("/results"), "results");
  assert.equal(content.getYouTubePageType("/watch"), "watch");
  assert.equal(content.getYouTubePageType("/"), "blocked-surface");
  assert.equal(content.getYouTubePageType("/watch", "m.youtube.com"), "blocked-surface");

  assert.equal(content.getRedditPageType("/search", "?q=test&type=posts"), "results");
  assert.equal(
    content.getRedditPageType("/search", "?q=test&type=comments"),
    "blocked-surface"
  );
  assert.equal(content.getRedditPageType("/r/popular/", ""), "blocked-surface");
  assert.equal(content.getRedditPageType("/r/popular/top/", ""), "blocked-surface");
  assert.equal(content.getRedditPageType("/r/javascript/", "", "old.reddit.com"), "blocked-surface");
  assert.equal(content.getRedditPageType("/r/javascript/", ""), "subreddit");
  assert.equal(
    content.getRedditPageType("/r/javascript/comments/abc123/example/", ""),
    "thread"
  );

  assert.equal(content.getAmazonPageType("/"), "blocked-surface");
  assert.equal(content.getAmazonPageType("/deals"), "blocked-surface");
  assert.equal(content.getAmazonPageType("/s"), "results");
  assert.equal(content.getAmazonPageType("/dp/B01ABCDEF"), "product");
  assert.equal(content.getAmazonPageType("/gp/cart/view.html"), "cart");
  assert.equal(content.getPageType("amazon", "/gp/goldbox"), "blocked-surface");

  assert.equal(
    content.findMatchingHost(["reddit.com", "old.reddit.com"], "old.reddit.com"),
    "old.reddit.com"
  );
  assert.equal(
    content.findMatchingHost(["amazon.com", "amazon.ca"], "www.amazon.ca"),
    "amazon.ca"
  );
  assert.equal(
    content.findMatchingHost(["amazon.com", "amazon.ca"], "m.amazon.ca"),
    "amazon.ca"
  );

  content.fetch = async () => ({
    ok: true,
    json: async () => ({ data: { over18: true } })
  });
  assert.equal(
    await content.lookupRedditCommunityOver18("flaggedcommunity"),
    true,
    "over18 communities reported by Reddit should be detected"
  );
  content.fetch = async () => ({
    ok: true,
    json: async () => ({ data: { over18: false } })
  });
  assert.equal(await content.lookupRedditCommunityOver18("safecommunity"), false);
  content.fetch = async () => {
    throw new Error("network unavailable");
  };
  assert.equal(
    await content.lookupRedditCommunityOver18("unreachablecommunity"),
    false,
    "lookup failures should fail open instead of blocking"
  );
  assert.equal(content.matchesRedditAdultCommunityName("gonewildaudio"), true);
  assert.equal(content.matchesRedditAdultCommunityName("productivity"), false);
  assert.equal(content.shouldRefreshSiteOnMutation("youtube"), true);
  assert.equal(content.shouldRefreshSiteOnMutation("reddit"), true);
  assert.equal(content.shouldRefreshSiteOnMutation("amazon"), true);
  assert.equal(content.shouldRefreshSiteOnMutation(""), false);
  assert.equal(content.clampMinutes(999, MAX_BYPASS_MINUTES), MAX_BYPASS_MINUTES);
  assert.equal(content.isYouTubeHost("www.youtube.com"), true);
  assert.equal(content.isYouTubeHost("example.com"), false);

  content.window.location.pathname = "/watch";
  assert.equal(
    content.classifyYouTubeFocusMetadata("rust ownership", {
      ready: true,
      title: "Rust ownership and borrowing tutorial",
      channel: "Programming Academy",
      description: "A hands-on lesson about ownership in Rust",
      playlist: "Rust course",
      durationSeconds: 3600
    }).allowed,
    true,
    "matching tutorial videos should pass YouTube focus classification"
  );
  assert.equal(
    content.classifyYouTubeFocusMetadata("rust ownership", {
      ready: true,
      title: "AI news drama reaction",
      channel: "Daily Tech Talk",
      description: "Commentary and reactions",
      playlist: "",
      durationSeconds: 1800
    }).allowed,
    false,
    "off-goal commentary should fail YouTube focus classification"
  );
  assert.equal(
    content.classifyYouTubeFocusMetadata("rust ownership", {
      ready: true,
      title: "Rust ownership in 45 seconds",
      channel: "Programming Clips",
      description: "Quick short",
      playlist: "",
      durationSeconds: 45
    }).allowed,
    false,
    "short-form videos should fail YouTube focus classification"
  );
}

function checkBackgroundHelpers() {
  const background = createBackgroundContext();

  assert.equal(background.matchAdultKeywordHost("essex.gov.uk"), "");
  assert.equal(background.matchAdultKeywordHost("middlesex.mass.edu"), "");
  assert.equal(background.matchAdultKeywordHost("best-sex-videos.com"), "best-sex-videos.com");
  assert.equal(background.matchAdultKeywordHost("pornstories.example"), "pornstories.example");
  assert.equal(background.matchAdultKeywordHost("hentaihaven.example"), "hentaihaven.example");
  assert.equal(background.matchAdultKeywordHost("pornhub.com"), "pornhub.com");

  const now = Date.now();
  background.browser.storage.local.get = async (defaults) => {
    if (!("adultDomainBlocklistCache" in defaults)) {
      return defaults;
    }
    return {
      adultDomainBlocklistCache: {
        fetchedAt: now - 2 * 24 * 60 * 60 * 1000,
        domains: ["cached-adult.example"]
      }
    };
  };
  background.fetch = async () => {
    throw new Error("network unavailable");
  };

  return background.loadAdultBlocklistSet().then((blocklistSet) => {
    assert.equal(blocklistSet.has("cached-adult.example"), true);
    assert.equal(blocklistSet.has("toonily.com"), true);
  }).then(async () => {
    const refreshingBackground = createBackgroundContext();
    let loadCount = 0;
    refreshingBackground.loadAdultBlocklistSet = async () => {
      loadCount += 1;
      return new Set([`batch-${loadCount}`]);
    };

    refreshingBackground.Date.now = () => 1;
    let blocklistSet = await refreshingBackground.ensureAdultBlocklistSet();
    assert.equal(loadCount, 1);
    assert.equal(blocklistSet.has("batch-1"), true);

    refreshingBackground.Date.now = () => 1 + 60 * 1000;
    blocklistSet = await refreshingBackground.ensureAdultBlocklistSet();
    assert.equal(loadCount, 1);
    assert.equal(blocklistSet.has("batch-1"), true);

    refreshingBackground.Date.now = () => 1 + 24 * 60 * 60 * 1000 + 1;
    blocklistSet = await refreshingBackground.ensureAdultBlocklistSet();
    assert.equal(loadCount, 2);
    assert.equal(blocklistSet.has("batch-2"), true);
  });
}

function createPopupContext() {
  const source = read("src/popup.js");
  const elements = new Map();
  const getElement = (id) => {
    if (!elements.has(id)) {
      elements.set(id, makeFakeElement());
    }
    return elements.get(id);
  };

  const context = {
    console,
    URL,
    URLSearchParams,
    DataView,
    ArrayBuffer,
    Uint8Array,
    Math,
    Date,
    setTimeout,
    clearTimeout,
    structuredClone,
    crypto: globalThis.crypto,
    qrcode: undefined,
    browser: {
      tabs: {
        query: async () => [{ url: "https://www.youtube.com/" }]
      },
      storage: {
        sync: {
          get: async () => ({
            hardBlock: { hosts: [], bypassMinutes: MAX_BYPASS_MINUTES },
            bypassLog: []
          }),
          set: async () => {}
        },
        local: {
          get: async (defaults) => defaults,
          set: async () => {},
          remove: async () => {}
        },
        onChanged: {
          addListener() {}
        }
      }
    },
    chrome: undefined,
    window: {
      setInterval() {
        return 1;
      },
      setTimeout,
      clearTimeout
    },
    document: {
      getElementById: getElement,
      querySelectorAll: () => [],
      createElement: () => makeFakeElement()
    }
  };

  vm.createContext(context);
  vm.runInContext(source, context);
  return context;
}

function createContentContext() {
  const source = read("src/content.js");
  const documentElement = makeFakeElement();
  documentElement.dataset = {};

  const context = {
    console,
    URL,
    URLSearchParams,
    DataView,
    ArrayBuffer,
    Uint8Array,
    Math,
    Date,
    setTimeout,
    clearTimeout,
    crypto: globalThis.crypto,
    Event: class Event {
      constructor(type) {
        this.type = type;
      }
    },
    CustomEvent: class CustomEvent {
      constructor(type, init = {}) {
        this.type = type;
        this.detail = init.detail;
      }
    },
    MutationObserver: class MutationObserver {
      observe() {}
      disconnect() {}
    },
    FormData: class FormData {
      get() {
        return "";
      }
    },
    HTMLElement: class HTMLElement {},
    HTMLInputElement: class HTMLInputElement {},
    HTMLButtonElement: class HTMLButtonElement {},
    HTMLFormElement: class HTMLFormElement {},
    Element: class Element {},
    requestAnimationFrame(callback) {
      callback();
    },
    browser: {
      runtime: {
        sendMessage: async () => ({ ok: false }),
        getURL: (value) => value
      },
      storage: {
        sync: {
          get: async () => ({
            hardBlock: { hosts: [], bypassMinutes: MAX_BYPASS_MINUTES },
            bypassLog: []
          })
        },
        local: {
          get: async (defaults) => defaults,
          set: async () => {},
          remove: async () => {}
        },
        onChanged: {
          addListener() {}
        }
      }
    },
    chrome: undefined,
    history: {
      pushState() {},
      replaceState() {}
    },
    window: {
      location: {
        href: "https://www.reddit.com/",
        hostname: "www.reddit.com",
        pathname: "/",
        search: ""
      },
      addEventListener() {},
      dispatchEvent() {},
      setTimeout,
      clearTimeout
    },
    document: {
      body: makeFakeElement(),
      head: makeFakeElement(),
      documentElement,
      createElement: () => makeFakeElement(),
      getElementById: () => null,
      querySelector: () => null,
      querySelectorAll: () => [],
      addEventListener() {}
    }
  };

  vm.createContext(context);
  vm.runInContext(source, context);
  return context;
}

function createBackgroundContext() {
  const source = read("src/background.js");
  const context = {
    console,
    URL,
    Date,
    Math,
    Set,
    Array,
    Object,
    String,
    Promise,
    fetch: async () => {
      throw new Error("network unavailable");
    },
    browser: {
      runtime: {
        onInstalled: { addListener() {} },
        onMessage: { addListener() {} }
      },
      storage: {
        sync: {
          get: async () => ({}),
          set: async () => {}
        },
        local: {
          get: async (defaults) => defaults,
          set: async () => {}
        }
      },
      tabs: {
        update: async () => {}
      }
    },
    chrome: undefined
  };

  vm.createContext(context);
  vm.runInContext(source, context);
  return context;
}

function independentTotp(secret, timestampSeconds) {
  const counter = Math.floor(timestampSeconds / 30);
  const counterBytes = Buffer.alloc(8);
  counterBytes.writeUInt32BE(Math.floor(counter / 2 ** 32), 0);
  counterBytes.writeUInt32BE(counter >>> 0, 4);

  const signature = crypto
    .createHmac("sha1", decodeBase32(secret))
    .update(counterBytes)
    .digest();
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
  const normalized = String(value || "")
    .toUpperCase()
    .replace(/[^A-Z2-7]/g, "");
  let bits = "";
  for (const character of normalized) {
    const index = alphabet.indexOf(character);
    assert.notEqual(index, -1, `Invalid Base32 secret character "${character}"`);
    bits += index.toString(2).padStart(5, "0");
  }

  const bytes = [];
  for (let index = 0; index + 8 <= bits.length; index += 8) {
    bytes.push(Number.parseInt(bits.slice(index, index + 8), 2));
  }
  return Buffer.from(bytes);
}

function makeFakeElement() {
  return {
    hidden: false,
    disabled: false,
    value: "",
    textContent: "",
    innerHTML: "",
    dataset: {},
    style: {},
    classList: {
      add() {},
      remove() {},
      toggle() {}
    },
    appendChild() {},
    replaceChildren() {},
    remove() {},
    setAttribute() {},
    getAttribute() {
      return "";
    },
    addEventListener() {},
    querySelector() {
      return makeFakeElement();
    },
    querySelectorAll() {
      return [];
    },
    focus() {},
    select() {},
    closest() {
      return null;
    },
    matches() {
      return false;
    }
  };
}

function read(relativePath) {
  return fs.readFileSync(path.join(ROOT, relativePath), "utf8");
}

Promise.resolve()
  .then(main)
  .catch((error) => {
    process.stderr.write(`${error instanceof Error ? error.stack : String(error)}\n`);
    process.exitCode = 1;
  });
