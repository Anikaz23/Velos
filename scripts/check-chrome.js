const fs = require("fs/promises");
const puppeteer = require("/tmp/focus-harness/node_modules/puppeteer-core");
const { webcrypto } = require("node:crypto");

const EXTENSION_DIR = "/Users/anikaitkadamb/CHub/focus-web-extension";
const PROFILE_DIR =
  process.env.FOCUS_PROFILE_DIR || "/tmp/focus-mode-web-audit-profile";
const BROWSER_EXECUTABLE =
  process.env.FOCUS_BROWSER_EXECUTABLE ||
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const TEST_BLOCKED_HOST = "example.com";
const REMOVE_TEST_HOST = "remove-me.example.com";

async function main() {
  await fs.rm(PROFILE_DIR, { recursive: true, force: true });

  const browser = await puppeteer.launch({
    executablePath: BROWSER_EXECUTABLE,
    headless: false,
    pipe: true,
    userDataDir: PROFILE_DIR,
    enableExtensions: [EXTENSION_DIR],
    defaultViewport: { width: 1440, height: 1024 },
    args: [
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-search-engine-choice-screen",
      "--mute-audio"
    ]
  });

  try {
    const extensionId = await getExtensionId(browser);
    const popupWorkflow = await capture("popupWorkflow", () =>
      checkPopupWorkflow(browser, extensionId)
    );
    const youtubeWorkflow = await capture("youtubeWorkflow", () =>
      checkYouTubeWorkflow(browser)
    );
    const redditWorkflow = await capture("redditWorkflow", () =>
      checkRedditWorkflow(browser)
    );
    const amazonWorkflow = await capture("amazonWorkflow", () =>
      checkAmazonWorkflow(browser)
    );
    const hardBlockWorkflow =
      popupWorkflow.ok && popupWorkflow.value?.persistedSecret
        ? await capture("hardBlockWorkflow", () =>
            checkHardBlockWorkflow(
              browser,
              extensionId,
              popupWorkflow.value.persistedSecret
            )
          )
        : {
            ok: false,
            error: "Popup workflow did not finish with a configured TOTP secret."
          };
    const dailyBreakWorkflow = await capture("dailyBreakWorkflow", () =>
      checkDailyBreakWorkflow(browser, extensionId)
    );

    process.stdout.write(
      JSON.stringify(
        {
          extensionId,
          popupWorkflow,
          youtubeWorkflow,
          redditWorkflow,
          amazonWorkflow,
          hardBlockWorkflow,
          dailyBreakWorkflow
        },
        null,
        2
      )
    );
  } finally {
    await browser.close();
  }
}

async function getExtensionId(browser) {
  for (let attempt = 0; attempt < 40; attempt += 1) {
    const target = browser
      .targets()
      .find(
        (item) =>
          item.type() === "service_worker" &&
          item.url().startsWith("chrome-extension://")
      );
    const match = target?.url().match(/^chrome-extension:\/\/([^/]+)/);
    if (match) {
      return match[1];
    }
    await delay(250);
  }

  throw new Error("Could not find the extension service worker.");
}

async function checkPopupWorkflow(browser, extensionId) {
  const page = await openPopup(browser, extensionId);

  try {
    await clearExtensionStorage(page);
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector("#blocked-sites-form", { timeout: 15000 });

    await replaceInputValue(page, "#blocked-host-input", TEST_BLOCKED_HOST);
    await page.click("#blocked-sites-form button[type='submit']");
    await waitForText(page, "#blocked-sites-status", `${TEST_BLOCKED_HOST} added.`);

    const savedHosts = (
      await getStorage(page, "sync", {
        hardBlock: { hosts: [] }
      })
    ).hardBlock.hosts;
    ensure(
      savedHosts.length === 1 && savedHosts[0] === TEST_BLOCKED_HOST,
      "Blocked host list did not save the expected host.",
      { savedHosts }
    );

    const breakReady = await page.$eval(
      "#take-daily-break",
      (node) => !node.disabled && node.textContent.trim() === "Take a break"
    );
    ensure(breakReady, "Daily break button was not ready after saving a blocked host.");

    await page.click("#toggle-authenticator-setup");
    await page.waitForSelector("#totp-qr-display svg", { timeout: 15000 });

    const pendingState = await page.evaluate(async () => {
      const local = await new Promise((resolve) => {
        chrome.storage.local.get(
          ["hardBlockPendingTotpSecret", "hardBlockTotpSecret"],
          resolve
        );
      });
      return {
        qrVisible: Boolean(document.querySelector("#totp-qr-display svg")),
        pendingSecret: local.hardBlockPendingTotpSecret || "",
        persistedSecret: local.hardBlockTotpSecret || "",
        verifyVisible: !document.getElementById("auth-stage-secret")?.hidden
      };
    });
    ensure(
      pendingState.qrVisible &&
        pendingState.verifyVisible &&
        /^[A-Z2-7]{20}$/.test(pendingState.pendingSecret) &&
        !pendingState.persistedSecret,
      "Pending authentication setup did not produce a reusable QR state.",
      pendingState
    );

    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector("#totp-qr-display svg", { timeout: 15000 });
    const reopenedPendingState = await page.evaluate(async () => {
      const local = await new Promise((resolve) => {
        chrome.storage.local.get(["hardBlockPendingTotpSecret"], resolve);
      });
      return {
        qrVisible: Boolean(document.querySelector("#totp-qr-display svg")),
        pendingSecret: local.hardBlockPendingTotpSecret || "",
        verifyVisible: !document.getElementById("auth-stage-secret")?.hidden
      };
    });
    ensure(
      reopenedPendingState.qrVisible &&
        reopenedPendingState.verifyVisible &&
        reopenedPendingState.pendingSecret === pendingState.pendingSecret,
      "Pending authentication setup did not persist across popup reopen.",
      { pendingState, reopenedPendingState }
    );

    await page.click("#start-auth-check");
    await page.waitForSelector("#auth-otp-inputs", { timeout: 15000 });
    const totpCode = await generateTotpCode(pendingState.pendingSecret);
    await page.click("#auth-otp-inputs .popup-otp__digit[data-otp-index='0']");
    await page.keyboard.type(totpCode);
    await page.click("#verify-authenticator");
    await page.waitForFunction(
      () =>
        (document.getElementById("toggle-authenticator-setup")?.textContent || "")
          .trim() === "Configured" && document.getElementById("totp-qr-shell")?.hidden,
      { timeout: 15000 }
    );

    const configuredState = await page.evaluate(async () => {
      const local = await new Promise((resolve) => {
        chrome.storage.local.get(
          ["hardBlockPendingTotpSecret", "hardBlockTotpSecret"],
          resolve
        );
      });
      return {
        qrVisible: Boolean(document.querySelector("#totp-qr-display svg")),
        configureLabel:
          document.getElementById("toggle-authenticator-setup")?.textContent?.trim() || "",
        pendingSecret: local.hardBlockPendingTotpSecret || "",
        persistedSecret: local.hardBlockTotpSecret || ""
      };
    });
    ensure(
      !configuredState.qrVisible &&
        configuredState.configureLabel === "Configured" &&
        !configuredState.pendingSecret &&
        configuredState.persistedSecret === pendingState.pendingSecret,
      "Configured authentication state did not collapse correctly.",
      configuredState
    );

    await replaceInputValue(page, "#blocked-host-input", REMOVE_TEST_HOST);
    await page.click("#blocked-sites-form button[type='submit']");
    await waitForText(page, "#blocked-sites-status", `${REMOVE_TEST_HOST} added.`);

    await page.click("#toggle-remove-site");
    await page.waitForSelector("#remove-site-flow", { timeout: 15000 });
    const removalState = await page.evaluate(() => ({
      removePanelVisible: !document.getElementById("remove-site-flow")?.hidden,
      authVisible: !document.getElementById("remove-stage-auth")?.hidden,
      searchVisible: !document.getElementById("remove-stage-search")?.hidden
    }));
    ensure(
      removalState.removePanelVisible &&
        removalState.authVisible &&
        !removalState.searchVisible,
      "Remove flow did not switch into authenticated confirmation mode.",
      removalState
    );

    const removeTotpCode = await generateTotpCode(pendingState.pendingSecret);
    await page.click("#remove-otp-inputs .popup-otp__digit[data-otp-index='0']");
    await page.keyboard.type(removeTotpCode);
    await page.click("#unlock-remove-site");
    await page.waitForFunction(
      () =>
        !document.getElementById("remove-stage-search")?.hidden &&
        document.getElementById("remove-stage-auth")?.hidden,
      { timeout: 15000 }
    );

    await replaceInputValue(page, "#remove-host-input", REMOVE_TEST_HOST);
    await page.click("#confirm-remove-host");
    await waitForText(page, "#blocked-sites-status", `${REMOVE_TEST_HOST} removed.`);

    const remainingHosts = (
      await getStorage(page, "sync", {
        hardBlock: { hosts: [] }
      })
    ).hardBlock.hosts;
    ensure(
      remainingHosts.length === 1 && remainingHosts[0] === TEST_BLOCKED_HOST,
      "Authenticated remove flow did not remove the expected host.",
      { remainingHosts }
    );
  } finally {
    await page.close();
  }

  const reopenedPage = await openPopup(browser, extensionId);
  try {
    const persistedState = await reopenedPage.evaluate(() => ({
      label:
        document.querySelector(".popup-auth-card .popup-label")?.textContent?.trim() ||
        "",
      qrVisible: Boolean(document.querySelector("#totp-qr-display svg")),
      configureLabel:
        document.getElementById("toggle-authenticator-setup")?.textContent?.trim() || "",
      idleVisible: !document.getElementById("auth-stage-idle")?.hidden,
      verifyVisible: !document.getElementById("auth-stage-secret")?.hidden
    }));
    ensure(
      persistedState.label === "Authentication" &&
        !persistedState.qrVisible &&
        persistedState.configureLabel === "Configured" &&
        persistedState.idleVisible &&
        !persistedState.verifyVisible,
      "Configured popup state did not persist after closing and reopening.",
      persistedState
    );

    return {
      blockedHost: TEST_BLOCKED_HOST,
      pendingSecret: null,
      persistedSecret: (
        await getStorage(reopenedPage, "local", { hardBlockTotpSecret: "" })
      ).hardBlockTotpSecret,
      persistedState
    };
  } finally {
    await reopenedPage.close();
  }
}

async function checkYouTubeWorkflow(browser) {
  const homePage = await browser.newPage();

  try {
    await homePage.goto("https://www.youtube.com/", {
      waitUntil: "domcontentloaded",
      timeout: 60000
    });
    await homePage.waitForSelector("#focus-search-overlay", { timeout: 30000 });
    await homePage.waitForSelector(".focus-search-overlay__input", { timeout: 10000 });

    const homeState = await homePage.evaluate(() => ({
      overlayPresent: Boolean(document.getElementById("focus-search-overlay")),
      focusMode: document.documentElement.dataset.focusMode || "",
      overlayTheme: document.getElementById("focus-search-overlay")?.dataset.theme || ""
    }));
    ensure(
      homeState.overlayPresent &&
        homeState.focusMode === "youtube-blocked-surface" &&
        homeState.overlayTheme === "youtube",
      "YouTube home did not render the blocked-surface overlay.",
      homeState
    );

    await fillAndSubmit(homePage, ".focus-search-overlay__input", "lofi hip hop");
    await waitForUrl(homePage, /youtube\.com\/results/, 30000);
    await waitForCondition(
      homePage,
      () =>
        document.documentElement.dataset.focusMode === "youtube-results" &&
        !document.getElementById("focus-search-overlay"),
      15000
    );
    await waitForCondition(
      homePage,
      () =>
        Boolean(document.querySelector("ytd-search")) ||
        Boolean(document.querySelector("ytd-video-renderer")),
      10000
    );

    const resultsState = await homePage.evaluate(() => {
      const isVisible = (selector) => {
        const node = document.querySelector(selector);
        if (!node) {
          return false;
        }
        const style = window.getComputedStyle(node);
        return style.display !== "none" && style.visibility !== "hidden";
      };

      return {
        url: window.location.href,
        resultsVisible:
          Boolean(document.querySelector("ytd-search")) ||
          isVisible("ytd-two-column-search-results-renderer #primary") ||
          document.querySelectorAll("ytd-video-renderer").length > 0,
        secondaryVisible: isVisible(
          "ytd-two-column-search-results-renderer #secondary"
        ),
        shortsShelfVisible: isVisible("ytd-reel-shelf-renderer"),
        shelfVisible: isVisible("ytd-shelf-renderer")
      };
    });
    ensure(
      resultsState.resultsVisible &&
        !resultsState.secondaryVisible &&
        !resultsState.shortsShelfVisible &&
        !resultsState.shelfVisible,
      "YouTube search results still showed recommendation-heavy surfaces.",
      resultsState
    );
  } finally {
    await homePage.close();
  }

  const watchPage = await browser.newPage();
  try {
    await watchPage.goto("https://www.youtube.com/watch?v=dQw4w9WgXcQ", {
      waitUntil: "domcontentloaded",
      timeout: 60000
    });
    await waitForCondition(
      watchPage,
      () => document.documentElement.dataset.focusMode === "youtube-watch",
      15000
    );
    await watchPage.evaluate(() => {
      window.scrollTo(0, Math.max(1200, window.innerHeight * 1.5));
    });
    await delay(3000);

    const watchState = await watchPage.evaluate(() => {
      const isVisible = (selector) => {
        const node = document.querySelector(selector);
        if (!node) {
          return false;
        }
        const style = window.getComputedStyle(node);
        return style.display !== "none" && style.visibility !== "hidden";
      };

      return {
        focusMode: document.documentElement.dataset.focusMode || "",
        secondaryVisible: isVisible("#secondary"),
        relatedVisible: isVisible("#related"),
        commentsPresent: Boolean(document.querySelector("ytd-comments")),
        homeLogoVisible: isVisible("a#logo")
      };
    });
    ensure(
      watchState.focusMode === "youtube-watch" &&
        !watchState.secondaryVisible &&
        !watchState.relatedVisible &&
        watchState.commentsPresent &&
        !watchState.homeLogoVisible,
      "YouTube watch pages were not minimized as expected.",
      watchState
    );

    return { watchState };
  } finally {
    await watchPage.close();
  }
}

async function checkRedditWorkflow(browser) {
  const homePage = await browser.newPage();
  let firstThreadUrl = "";

  try {
    await homePage.goto("https://www.reddit.com/", {
      waitUntil: "domcontentloaded",
      timeout: 60000
    });
    await homePage.waitForSelector("#focus-search-overlay", { timeout: 30000 });
    await homePage.waitForSelector(".focus-search-overlay__input", { timeout: 10000 });

    const homeState = await homePage.evaluate(() => ({
      overlayPresent: Boolean(document.getElementById("focus-search-overlay")),
      focusMode: document.documentElement.dataset.focusMode || "",
      overlayTheme: document.getElementById("focus-search-overlay")?.dataset.theme || ""
    }));
    ensure(
      homeState.overlayPresent &&
        homeState.focusMode === "reddit-blocked-surface" &&
        homeState.overlayTheme === "reddit",
      "Reddit home did not render the blocked-surface overlay.",
      homeState
    );

    await fillAndSubmit(homePage, ".focus-search-overlay__input", "productivity");
    await waitForUrl(homePage, /reddit\.com\/search/, 30000);
    await waitForCondition(
      homePage,
      () =>
        document.documentElement.dataset.focusMode === "reddit-results" &&
        !document.getElementById("focus-search-overlay"),
      20000
    );
    await delay(3000);

    const resultsState = await homePage.evaluate(() => {
      const isVisible = (selector) => {
        const node = document.querySelector(selector);
        if (!node) {
          return false;
        }
        const style = window.getComputedStyle(node);
        return style.display !== "none" && style.visibility !== "hidden";
      };

      const blockedLabels = new Set(["Communities", "Comments", "Media", "People", "Profiles"]);
      const visibleTabs = Array.from(document.querySelectorAll("a, button, span"))
        .map((node) => {
          const text = node.textContent?.trim() || "";
          const rect = node.getBoundingClientRect();
          const style = window.getComputedStyle(node);
          if (
            !text ||
            !blockedLabels.has(text) ||
            rect.width <= 0 ||
            rect.height <= 0 ||
            style.display === "none" ||
            style.visibility === "hidden"
          ) {
            return "";
          }
          return text;
        })
        .filter(Boolean);

      const postLinks = Array.from(document.querySelectorAll("a[href*='/comments/']"))
        .map((node) => node.href)
        .filter((href) => /^https:\/\/www\.reddit\.com\/r\/.+\/comments\//.test(href));

      return {
        focusMode: document.documentElement.dataset.focusMode || "",
        mainVisible: isVisible("main"),
        sidebarVisible: [
          "aside",
          "reddit-sidebar-nav",
          "#right-sidebar-container",
          "#right-sidebar-contents",
          "[data-testid='frontpage-sidebar']",
          "[data-testid='right-sidebar-container']",
          "[data-testid='search-results-sticky-sidebar']",
          "[data-testid='search-results-sidebar']",
          "[slot='page-rail-left-content']",
          "[slot='page-rail-right-content']"
        ].some((selector) => isVisible(selector)),
        recommendationVisible: [
          "shreddit-post-recommendations",
          "shreddit-ad-post",
          "faceplate-tracker[noun='recommendation_unit']"
        ].some((selector) => isVisible(selector)),
        visibleTabs: Array.from(new Set(visibleTabs)),
        firstThreadUrl: Array.from(new Set(postLinks))[0] || ""
      };
    });
    ensure(
      resultsState.focusMode === "reddit-results" &&
        resultsState.mainVisible &&
        !resultsState.sidebarVisible &&
        !resultsState.recommendationVisible &&
        resultsState.visibleTabs.length === 0 &&
        resultsState.firstThreadUrl,
      "Reddit search results still exposed recommendation-heavy UI.",
      resultsState
    );
    firstThreadUrl = resultsState.firstThreadUrl;
  } finally {
    await homePage.close();
  }

  const threadPage = await browser.newPage();
  try {
    await threadPage.goto(firstThreadUrl, {
      waitUntil: "domcontentloaded",
      timeout: 60000
    });
    await waitForCondition(
      threadPage,
      () => document.documentElement.dataset.focusMode === "reddit-thread",
      15000
    );
    await delay(3000);

    const threadState = await threadPage.evaluate(() => {
      const isVisible = (selector) => {
        const node = document.querySelector(selector);
        if (!node) {
          return false;
        }
        const style = window.getComputedStyle(node);
        return style.display !== "none" && style.visibility !== "hidden";
      };

      return {
        focusMode: document.documentElement.dataset.focusMode || "",
        mainVisible: isVisible("main"),
        sidebarVisible: [
          "aside",
          "reddit-sidebar-nav",
          "#right-sidebar-container",
          "#right-sidebar-contents",
          "[data-testid='frontpage-sidebar']",
          "[data-testid='right-sidebar-container']",
          "[data-testid='search-results-sticky-sidebar']",
          "[data-testid='search-results-sidebar']",
          "[slot='page-rail-left-content']",
          "[slot='page-rail-right-content']"
        ].some((selector) => isVisible(selector)),
        recommendationVisible: [
          "shreddit-post-recommendations",
          "shreddit-ad-post",
          "faceplate-tracker[noun='recommendation_unit']"
        ].some((selector) => isVisible(selector)),
        commentsVisible: [
          "shreddit-comment-tree",
          "[data-testid='comment-tree']",
          "faceplate-comment-tree"
        ].some((selector) => isVisible(selector))
      };
    });
    ensure(
      threadState.focusMode === "reddit-thread" &&
        threadState.mainVisible &&
        !threadState.sidebarVisible &&
        !threadState.recommendationVisible &&
        threadState.commentsVisible,
      "Reddit thread pages were not minimized as expected.",
      threadState
    );
  } finally {
    await threadPage.close();
  }

  const subredditPage = await browser.newPage();
  try {
    await subredditPage.goto("https://www.reddit.com/r/productivity/", {
      waitUntil: "domcontentloaded",
      timeout: 60000
    });
    await waitForCondition(
      subredditPage,
      () => document.documentElement.dataset.focusMode === "reddit-subreddit",
      15000
    );
    await delay(3000);

    const subredditState = await subredditPage.evaluate(() => {
      const isVisible = (selector) => {
        const node = document.querySelector(selector);
        if (!node) {
          return false;
        }
        const style = window.getComputedStyle(node);
        return style.display !== "none" && style.visibility !== "hidden";
      };

      return {
        focusMode: document.documentElement.dataset.focusMode || "",
        overlayPresent: Boolean(document.getElementById("focus-search-overlay")),
        mainVisible: isVisible("main"),
        sidebarVisible: [
          "aside",
          "reddit-sidebar-nav",
          "#right-sidebar-container",
          "#right-sidebar-contents",
          "[data-testid='frontpage-sidebar']",
          "[data-testid='right-sidebar-container']",
          "[slot='page-rail-left-content']",
          "[slot='page-rail-right-content']"
        ].some((selector) => isVisible(selector)),
        recommendationVisible: [
          "shreddit-post-recommendations",
          "shreddit-ad-post",
          "faceplate-tracker[noun='recommendation_unit']"
        ].some((selector) => isVisible(selector))
      };
    });
    ensure(
      subredditState.focusMode === "reddit-subreddit" &&
        !subredditState.overlayPresent &&
        subredditState.mainVisible &&
        !subredditState.sidebarVisible &&
        !subredditState.recommendationVisible,
      "Reddit subreddit pages were not minimized as expected.",
      subredditState
    );

    return { subredditState };
  } finally {
    await subredditPage.close();
  }
}

async function checkAmazonWorkflow(browser) {
  const homePage = await browser.newPage();
  let step = "open-home";

  try {
    await homePage.goto("https://www.amazon.com/", {
      waitUntil: "domcontentloaded",
      timeout: 60000
    });
    step = "wait-overlay";
    await homePage.waitForSelector("#focus-search-overlay", { timeout: 30000 });
    await homePage.waitForSelector(".focus-search-overlay__input", { timeout: 10000 });
    // Amazon home occasionally fires a late self-navigation; let it settle.
    await delay(2000);

    step = "read-home-state";
    const homeState = await evaluateWithRetry(homePage, () => ({
      overlayPresent: Boolean(document.getElementById("focus-search-overlay")),
      focusMode: document.documentElement.dataset.focusMode || "",
      overlayTheme: document.getElementById("focus-search-overlay")?.dataset.theme || ""
    }));
    ensure(
      homeState.overlayPresent &&
        homeState.focusMode === "amazon-blocked-surface" &&
        homeState.overlayTheme === "amazon",
      "Amazon home did not render the blocked-surface overlay.",
      homeState
    );

    step = "submit-search";
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        await homePage.waitForSelector(".focus-search-overlay__input", { timeout: 10000 });
        await fillAndSubmit(homePage, ".focus-search-overlay__input", "usb c cable");
        break;
      } catch (error) {
        const message = String(error);
        const retryable =
          message.includes("Execution context was destroyed") ||
          message.includes("Cannot find context with specified id") ||
          message.includes("detached");
        if (attempt === 1 || !retryable) {
          throw error;
        }
        await delay(2000);
      }
    }
    step = "wait-results-url";
    await waitForUrl(homePage, /amazon\.com\/s/, 30000);
    step = "wait-results-mode";
    await waitForCondition(
      homePage,
      () =>
        document.documentElement.dataset.focusMode === "amazon-results" &&
        !document.getElementById("focus-search-overlay"),
      20000
    );
    await delay(2000);

    step = "read-results";
    // Amazon can fire a follow-up navigation right after results load.
    const resultsState = await evaluateWithRetry(homePage, () => {
      const isVisible = (selector) => {
        const node = document.querySelector(selector);
        if (!node) {
          return false;
        }
        const style = window.getComputedStyle(node);
        return style.display !== "none" && style.visibility !== "hidden";
      };

      return {
        url: window.location.href,
        focusMode: document.documentElement.dataset.focusMode || "",
        resultsPresent: Boolean(
          document.querySelector("[data-component-type='s-search-result']")
        ),
        sponsoredVisible: isVisible("[data-component-type='sp-sponsored-result']")
      };
    });
    ensure(
      resultsState.focusMode === "amazon-results" &&
        resultsState.resultsPresent &&
        !resultsState.sponsoredVisible,
      "Amazon search results did not load in stripped mode.",
      resultsState
    );

    return { homeState, resultsState };
  } catch (error) {
    throw new Error(`[amazon:${step}] ${error instanceof Error ? error.message : error}`);
  } finally {
    await homePage.close();
  }
}

async function checkHardBlockWorkflow(browser, extensionId, totpSecret) {
  const page = await browser.newPage();

  try {
    await page.goto(`https://${TEST_BLOCKED_HOST}/`, {
      waitUntil: "domcontentloaded",
      timeout: 60000
    });
    await page.waitForSelector("#focus-hard-block-overlay", { timeout: 30000 });
    await clickNode(page, "#focus-hard-block-toggle");
    await waitForCondition(
      page,
      () => !document.getElementById("focus-hard-block-drawer")?.hidden,
      8000
    );
    await delay(300);

    const initialState = await page.evaluate(() => ({
      minutesMax:
        document.getElementById("focus-hard-block-minutes")?.getAttribute("max") || "",
      totpRowVisible: !document.querySelector(".focus-hard-block-totp-row")?.hidden,
      noticeVisible: !document.querySelector(".focus-hard-block-notice")?.hidden
    }));
    ensure(
      initialState.minutesMax === "180" &&
        initialState.totpRowVisible &&
        !initialState.noticeVisible,
      "Hard-block drawer did not expose the expected authenticated unlock controls.",
      initialState
    );

    await replaceInputValue(page, "#focus-hard-block-reason", "short");
    await replaceInputValue(page, "#focus-hard-block-minutes", "1");
    await clickNode(page, ".focus-hard-block-form .focus-hard-block-button");
    await waitForHardBlockError(page, "Add a specific reason before unlocking.");

    await replaceInputValue(
      page,
      "#focus-hard-block-reason",
      "Need to review pricing docs for a client call."
    );
    await replaceInputValue(page, "#focus-hard-block-minutes", "500");
    await fillOtpGroup(page, ".focus-otp[data-otp-group='hard-block']", "000000");
    await clickNode(page, ".focus-hard-block-form .focus-hard-block-button");
    await waitForHardBlockError(page, "That code did not match.");

    await fillOtpGroup(
      page,
      ".focus-otp[data-otp-group='hard-block']",
      await generateTotpCode(totpSecret)
    );
    await clickNode(page, ".focus-hard-block-form .focus-hard-block-button");
    const unlocked = await waitForCondition(
      page,
      () => !document.getElementById("focus-hard-block-overlay"),
      15000,
      { returnBoolean: true }
    );
    if (!unlocked) {
      throw new Error(
        `Unlock overlay did not close ${JSON.stringify(await getHardBlockState(page))}`
      );
    }

    const storagePage = await openPopup(browser, extensionId);
    try {
      const localState = await getStorage(storagePage, "local", { activeBypasses: {} });
      const bypass = localState.activeBypasses[TEST_BLOCKED_HOST];
      ensure(
        bypass &&
          bypass.minutes === 180 &&
          typeof bypass.expiresAt === "number" &&
          bypass.expiresAt > Date.now(),
        "Unlock bypass did not clamp to the 3-hour maximum.",
        { bypass }
      );

      await setStorage(storagePage, "local", {
        activeBypasses: {
          [TEST_BLOCKED_HOST]: {
            ...bypass,
            expiresAt: Date.now() - 1000
          }
        }
      });
    } finally {
      await storagePage.close();
    }

    await page.reload({ waitUntil: "domcontentloaded" });
    const relocked = await waitForCondition(
      page,
      () => Boolean(document.getElementById("focus-hard-block-overlay")),
      30000,
      { returnBoolean: true }
    );
    if (!relocked) {
      throw new Error(
        `Hard-block overlay did not return after expiring bypass ${JSON.stringify(
          await getHardBlockState(page)
        )}`
      );
    }

    return { initialState };
  } finally {
    await page.close();
  }
}

async function checkDailyBreakWorkflow(browser, extensionId) {
  const popupPage = await openPopup(browser, extensionId);

  try {
    await setStorage(popupPage, "local", { activeBypasses: {} });
    await popupPage.reload({ waitUntil: "domcontentloaded" });
    await popupPage.waitForSelector("#take-daily-break", { timeout: 15000 });
    await popupPage.click("#take-daily-break");
    await waitForText(
      popupPage,
      "#daily-break-status",
      "Break started. Manual blocked sites are open for 2 hours."
    );

    const breakState = await popupPage.evaluate(async () => {
      const local = await new Promise((resolve) => {
        chrome.storage.local.get(["dailyBreak"], resolve);
      });
      return {
        buttonLabel:
          document.getElementById("take-daily-break")?.textContent?.trim() || "",
        buttonDisabled: Boolean(document.getElementById("take-daily-break")?.disabled),
        hasBreakRecord:
          typeof local.dailyBreak?.startsAt === "number" &&
          typeof local.dailyBreak?.expiresAt === "number" &&
          typeof local.dailyBreak?.cooldownUntil === "number"
      };
    });
    ensure(
      !breakState.buttonDisabled &&
        /^End break \(.+ left\)$/.test(breakState.buttonLabel) &&
        breakState.hasBreakRecord,
      "Daily break did not enter the active state.",
      breakState
    );
  } finally {
    await popupPage.close();
  }

  const page = await browser.newPage();
  try {
    await page.goto(`https://${TEST_BLOCKED_HOST}/`, {
      waitUntil: "domcontentloaded",
      timeout: 60000
    });
    await waitForCondition(
      page,
      () =>
        document.documentElement.classList.contains("focus-mode-active") &&
        !document.getElementById("focus-hard-block-overlay"),
      15000
    );

    const state = await page.evaluate(() => ({
      overlayPresent: Boolean(document.getElementById("focus-hard-block-overlay")),
      bodyText: document.body.innerText.slice(0, 80)
    }));
    ensure(
      !state.overlayPresent,
      "Daily break did not temporarily open the manually blocked site.",
      state
    );

    return state;
  } finally {
    await page.close();
  }
}

async function openPopup(browser, extensionId) {
  const page = await browser.newPage();
  await page.goto(`chrome-extension://${extensionId}/popup.html`, {
    waitUntil: "domcontentloaded"
  });
  await page.waitForSelector("#blocked-sites-form", { timeout: 15000 });
  return page;
}

async function clearExtensionStorage(page) {
  await page.evaluate(async () => {
    await new Promise((resolve) => chrome.storage.local.clear(resolve));
    await new Promise((resolve) => chrome.storage.sync.clear(resolve));
  });
}

async function getStorage(page, area, defaults) {
  return page.evaluate(
    (storageArea, requestedDefaults) =>
      new Promise((resolve) => {
        chrome.storage[storageArea].get(requestedDefaults, resolve);
      }),
    area,
    defaults
  );
}

async function setStorage(page, area, value) {
  return page.evaluate(
    (storageArea, nextValue) =>
      new Promise((resolve) => {
        chrome.storage[storageArea].set(nextValue, resolve);
      }),
    area,
    value
  );
}

function ensure(condition, message, details = null) {
  if (condition) {
    return;
  }

  if (details) {
    throw new Error(`${message} ${JSON.stringify(details)}`);
  }
  throw new Error(message);
}

async function capture(name, fn) {
  try {
    const value = await fn();
    return { ok: true, value };
  } catch (error) {
    return {
      ok: false,
      error: String(error),
      name
    };
  }
}

async function fillAndSubmit(page, selector, value) {
  await page.click(selector, { clickCount: 3 });
  await page.type(selector, value);
  await delay(200);
  // Some sites (Amazon) steal focus after load; re-click so Enter hits the overlay input.
  await page.click(selector);
  await page.keyboard.press("Enter");
}

async function replaceInputValue(page, selector, value) {
  await page.$eval(
    selector,
    (node, nextValue) => {
      node.focus();
      node.value = "";
      node.dispatchEvent(new Event("input", { bubbles: true }));
      node.value = nextValue;
      node.dispatchEvent(new Event("input", { bubbles: true }));
      node.dispatchEvent(new Event("change", { bubbles: true }));
    },
    value
  );
}

async function fillOtpGroup(page, groupSelector, value) {
  await page.evaluate((selector) => {
    for (const input of document.querySelectorAll(`${selector} .focus-otp__digit`)) {
      input.value = "";
    }
    const hiddenInput = document.querySelector(
      `${selector} ~ input[type='hidden'][name='totp']`
    );
    if (hiddenInput) {
      hiddenInput.value = "";
    }
    document
      .querySelector(`${selector} .focus-otp__digit[data-otp-index='0']`)
      ?.focus();
  }, groupSelector);
  await page.keyboard.type(value);
}

async function clickNode(page, selector) {
  await page.$eval(selector, (node) => node.click());
}

async function waitForHardBlockError(page, expectedText) {
  try {
    await waitForText(page, ".focus-hard-block-error", expectedText);
  } catch (error) {
    throw new Error(
      `${error.message} :: expected "${expectedText}" :: ${JSON.stringify(
        await getHardBlockState(page)
      )}`
    );
  }
}

async function evaluateWithRetry(page, fn, attempts = 8) {
  let lastError;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      return await page.evaluate(fn);
    } catch (error) {
      lastError = error;
      const message = String(error);
      if (
        !message.includes("Execution context was destroyed") &&
        !message.includes("Cannot find context with specified id")
      ) {
        throw error;
      }
      await delay(500);
    }
  }
  throw lastError;
}

async function waitForUrl(page, pattern, timeoutMs) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (pattern.test(page.url())) {
      return;
    }
    await delay(250);
  }
  throw new Error(`Timed out waiting for URL matching ${pattern}. Current URL: ${page.url()}`);
}

async function waitForText(page, selector, expectedText, timeoutMs = 10000) {
  await waitForCondition(
    page,
    (targetSelector, targetText) => {
      const node = document.querySelector(targetSelector);
      return Boolean(node && node.textContent && node.textContent.includes(targetText));
    },
    timeoutMs,
    selector,
    expectedText
  );
}

async function waitForCondition(page, predicate, timeoutMs, ...args) {
  const options =
    args.length && typeof args[args.length - 1] === "object" && args[args.length - 1]?.returnBoolean
      ? args.pop()
      : null;
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    let passed = false;
    try {
      passed = await page.evaluate(predicate, ...args);
    } catch (error) {
      const message = String(error);
      if (
        message.includes("Execution context was destroyed") ||
        message.includes("Cannot find context with specified id")
      ) {
        await delay(250);
        continue;
      }
      throw error;
    }
    if (passed) {
      return options?.returnBoolean ? true : undefined;
    }
    await delay(250);
  }
  if (options?.returnBoolean) {
    return false;
  }
  throw new Error(
    `Timed out waiting for page condition: ${String(predicate).replace(/\s+/g, " ").slice(0, 160)}`
  );
}

async function getHardBlockState(page) {
  return page.evaluate(() => ({
    overlayPresent: Boolean(document.getElementById("focus-hard-block-overlay")),
    drawerHidden: document.getElementById("focus-hard-block-drawer")?.hidden ?? null,
    errorText:
      document.querySelector(".focus-hard-block-error")?.textContent?.trim() || "",
    hiddenTotp: document.getElementById("focus-hard-block-totp")?.value || "",
    visibleOtp: Array.from(
      document.querySelectorAll(".focus-otp[data-otp-group='hard-block'] .focus-otp__digit")
    ).map((node) => node.value),
    reason: document.getElementById("focus-hard-block-reason")?.value || "",
    minutes: document.getElementById("focus-hard-block-minutes")?.value || ""
  }));
}

async function generateTotpCode(secret) {
  const secretBytes = decodeBase32(secret);
  const counter = Math.floor(Date.now() / 1000 / 30);
  const counterBytes = new ArrayBuffer(8);
  const view = new DataView(counterBytes);
  view.setUint32(4, counter, false);

  const cryptoKey = await webcrypto.subtle.importKey(
    "raw",
    secretBytes,
    { name: "HMAC", hash: "SHA-1" },
    false,
    ["sign"]
  );
  const signature = new Uint8Array(
    await webcrypto.subtle.sign("HMAC", cryptoKey, counterBytes)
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
    bits += index.toString(2).padStart(5, "0");
  }

  const bytes = [];
  for (let index = 0; index + 8 <= bits.length; index += 8) {
    bytes.push(Number.parseInt(bits.slice(index, index + 8), 2));
  }
  return new Uint8Array(bytes);
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
