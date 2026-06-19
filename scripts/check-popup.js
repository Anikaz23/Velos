// Visual + structural sanity pass for the current popup UI.
// Launches real Chrome with the extension, screenshots the popup, and checks
// the blocked-sites form, auth stages, and the recent-unlocks log render.
const fs = require("fs/promises");
const path = require("node:path");
const puppeteer = require("/tmp/focus-harness/node_modules/puppeteer-core");

const EXTENSION_DIR = path.resolve(__dirname, "..");
const PROFILE_DIR =
  process.env.FOCUS_PROFILE_DIR || "/tmp/focus-mode-web-cft-popup-profile";
const BROWSER_EXECUTABLE =
  process.env.FOCUS_BROWSER_EXECUTABLE ||
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const SCREENSHOT_PATH = "/tmp/focus-mode-web-screens/popup-ui.png";

async function main() {
  await fs.rm(PROFILE_DIR, { recursive: true, force: true });
  await fs.mkdir(path.dirname(SCREENSHOT_PATH), { recursive: true });

  const browser = await puppeteer.launch({
    executablePath: BROWSER_EXECUTABLE,
    headless: false,
    pipe: true,
    userDataDir: PROFILE_DIR,
    enableExtensions: [EXTENSION_DIR],
    defaultViewport: { width: 1440, height: 1024 },
    args: ["--no-first-run", "--no-default-browser-check", "--mute-audio"]
  });

  try {
    const extensionId = await getExtensionId(browser);
    const page = await browser.newPage();
    await page.goto(`chrome-extension://${extensionId}/popup.html`, {
      waitUntil: "domcontentloaded"
    });
    await page.waitForSelector("#blocked-sites-form", { timeout: 15000 });

    const initial = await page.evaluate(() => ({
      brand: document.querySelector(".popup-brandbar__name")?.textContent?.trim() || "",
      blockedSitesControls: [
        "#blocked-host-input",
        "#use-current-site",
        "#toggle-remove-site",
        "#take-daily-break",
        "#blocked-sites-form button[type='submit']"
      ].every((selector) => Boolean(document.querySelector(selector))),
      removalControls: [
        "#remove-site-flow",
        "#remove-stage-auth",
        "#remove-stage-search",
        "#remove-otp-inputs",
        "#unlock-remove-site",
        "#remove-host-input",
        "#confirm-remove-host",
        "#cancel-remove-site",
        "#close-remove-site"
      ].every((selector) => Boolean(document.querySelector(selector))),
      authControls: [
        "#toggle-authenticator-setup",
        "#start-auth-check",
        "#verify-authenticator",
        "#auth-otp-inputs"
      ].every((selector) => Boolean(document.querySelector(selector))),
      unlockLogPresent:
        Boolean(document.getElementById("bypass-log-list")) &&
        Boolean(document.getElementById("bypass-log-empty")),
      unlockLogEmptyVisible: !document.getElementById("bypass-log-empty")?.hidden
    }));

    // Seed a fake unlock entry (one active, one stale) and confirm it renders.
    await page.evaluate(async () => {
      const now = Date.now();
      await new Promise((resolve) =>
        chrome.storage.sync.set(
          {
            bypassLog: [
              {
                host: "x.com",
                reason: "Reply to a customer support thread.",
                minutes: 15,
                createdAt: new Date(now).toISOString(),
                expiresAt: new Date(now + 15 * 60 * 1000).toISOString()
              },
              {
                host: "instagram.com",
                reason: "Download a tagged photo.",
                minutes: 5,
                createdAt: new Date(now - 26 * 60 * 60 * 1000).toISOString(),
                expiresAt: new Date(now - 26 * 60 * 60 * 1000 + 300000).toISOString()
              }
            ]
          },
          resolve
        )
      );
      await new Promise((resolve) =>
        chrome.storage.local.set(
          { activeBypasses: { "x.com": { expiresAt: now + 15 * 60 * 1000 } } },
          resolve
        )
      );
    });
    await waitForCondition(
      page,
      () => document.querySelectorAll("#bypass-log-list .popup-log__item").length === 2,
      8000
    );

    const logState = await page.evaluate(() => {
      const items = Array.from(
        document.querySelectorAll("#bypass-log-list .popup-log__item")
      );
      return {
        count: items.length,
        emptyHidden: Boolean(document.getElementById("bypass-log-empty")?.hidden),
        firstHost: items[0]?.querySelector(".popup-log__host")?.textContent || "",
        firstMeta: items[0]?.querySelector(".popup-log__meta")?.textContent || "",
        firstActive: Boolean(items[0]?.querySelector(".popup-log__meta--active")),
        secondMeta: items[1]?.querySelector(".popup-log__meta")?.textContent || ""
      };
    });

    await page.screenshot({ path: SCREENSHOT_PATH, fullPage: true });

    const failures = [];
    if (initial.brand !== "Velos") failures.push("brand label missing");
    if (!initial.blockedSitesControls) failures.push("blocked-sites controls missing");
    if (!initial.removalControls) failures.push("remove-guard controls missing");
    if (!initial.authControls) failures.push("auth controls missing");
    if (!initial.unlockLogPresent) failures.push("unlock log markup missing");
    if (!initial.unlockLogEmptyVisible) failures.push("empty log state not shown initially");
    if (logState.count !== 2) failures.push("unlock log did not render seeded entries");
    if (logState.firstHost !== "x.com") failures.push("unlock log host wrong");
    if (!logState.firstActive || !/left$/.test(logState.firstMeta)) {
      failures.push("active unlock did not show remaining time");
    }
    if (!/ago$/.test(logState.secondMeta)) {
      failures.push("stale unlock did not show relative timestamp");
    }

    process.stdout.write(
      JSON.stringify(
        {
          ok: failures.length === 0,
          failures,
          extensionId,
          initial,
          logState,
          screenshotPath: SCREENSHOT_PATH
        },
        null,
        2
      )
    );
    if (failures.length > 0) {
      process.exitCode = 1;
    }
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

async function waitForCondition(page, predicate, timeoutMs) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (await page.evaluate(predicate)) {
      return;
    }
    await delay(250);
  }
  throw new Error("Timed out waiting for page condition");
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
