const puppeteer = require("/tmp/focus-harness/node_modules/puppeteer-core");

const EXTENSION_DIR = "/Users/anikaitkadamb/CHub/focus-web-extension";
const BROWSER_EXECUTABLE = process.env.FOCUS_BROWSER_EXECUTABLE || "";
const PROFILE_DIR =
  process.env.FOCUS_PROFILE_DIR || "/tmp/focus-mode-web-cft-popup-profile";
const SCREENSHOT_PATH = "/tmp/focus-mode-web-screens/popup-ui.png";
const TEST_TOTP_SECRET = "JBSWY3DPEHPK3PXP";

async function main() {
  const browser = await puppeteer.launch({
    executablePath: BROWSER_EXECUTABLE,
    headless: false,
    defaultViewport: { width: 1440, height: 1024 },
    args: [
      `--user-data-dir=${PROFILE_DIR}`,
      `--disable-extensions-except=${EXTENSION_DIR}`,
      `--load-extension=${EXTENSION_DIR}`,
      "--mute-audio",
      "--no-first-run",
      "--no-default-browser-check"
    ]
  });

  try {
    await delay(4000);
    const extensionId = await getExtensionId(browser);
    const page = await browser.newPage();
    await page.goto(`chrome-extension://${extensionId}/popup.html`, {
      waitUntil: "domcontentloaded"
    });

    await page.waitForSelector("#settings-form", { timeout: 15000 });
    await page.screenshot({
      path: SCREENSHOT_PATH,
      fullPage: true
    });

    const initial = await page.evaluate(() => ({
      title: document.querySelector(".popup-title")?.textContent?.trim() || "",
      saveButton: document.querySelector(".popup-button")?.textContent?.trim() || "",
      modeToggles: [
        "#youtube-enabled",
        "#reddit-enabled",
        "#hard-block-enabled"
      ].every((selector) => Boolean(document.querySelector(selector))),
      setupControls: [
        "#toggle-authenticator-setup",
        "#totp-secret",
        "#blocked-hosts-text",
        "#use-current-site"
      ].every((selector) => Boolean(document.querySelector(selector))),
      removedMainFields: {
        passphrase: !document.getElementById("passphrase"),
        confirmPassphrase: !document.getElementById("confirm-passphrase"),
        blockedHostInput: !document.getElementById("blocked-host-input"),
        blockedHostList: !document.getElementById("blocked-host-list")
      },
      removedExtraPanels: {
        resetButton: !document.getElementById("reset-defaults"),
        bypassLog: !document.getElementById("bypass-log"),
        amazonToggle: !document.getElementById("amazon-enabled")
      }
    }));

    await page.click("#toggle-authenticator-setup");
    await page.click("#generate-totp-secret");

    const generated = await page.evaluate(() => ({
      totpSecret: document.getElementById("totp-secret")?.value || "",
      authenticatorPanelVisible:
        !document.getElementById("authenticator-setup-panel")?.hidden
    }));

    await setCheckbox(page, "#youtube-enabled", true);
    await setCheckbox(page, "#reddit-enabled", true);
    await setCheckbox(page, "#hard-block-enabled", true);
    await replaceInputValue(page, "#totp-secret", TEST_TOTP_SECRET);
    await replaceInputValue(
      page,
      "#blocked-hosts-text",
      "example.com\nfacebook\ninstagram"
    );
    await page.click(".popup-button");

    await waitForCondition(
      page,
      () => (document.getElementById("settings-status")?.textContent || "").includes("Saved."),
      8000
    );

    const afterSave = await page.evaluate(() => ({
      status: document.getElementById("settings-status")?.textContent?.trim() || "",
      blockedHosts: (document.getElementById("blocked-hosts-text")?.value || "")
        .split(/\n+/)
        .map((value) => value.trim())
        .filter(Boolean),
      hardBlockEnabled: Boolean(document.getElementById("hard-block-enabled")?.checked),
      maxUnlockLength: document.getElementById("bypass-minutes")?.value || "",
      authenticatorStatus:
        document.getElementById("authenticator-status")?.textContent?.trim() || ""
    }));

    process.stdout.write(
      JSON.stringify(
        {
          extensionId,
          initial,
          generated: {
            totpSecretLength: generated.totpSecret.length,
            totpSecretLooksBase32: /^[A-Z2-7]+$/.test(generated.totpSecret),
            authenticatorPanelVisible: generated.authenticatorPanelVisible
          },
          afterSave,
          screenshotPath: SCREENSHOT_PATH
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
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const targets = browser.targets();
    const target = targets.find(
      (item) =>
        item.url().startsWith("chrome-extension://") ||
        item.type() === "service_worker"
    );
    if (target) {
      const match = target.url().match(/^chrome-extension:\/\/([^/]+)/);
      if (match) {
        return match[1];
      }
    }
    await delay(500);
  }

  throw new Error("Could not find extension target");
}

async function setCheckbox(page, selector, checked) {
  const isChecked = await page.$eval(selector, (node) => node.checked);
  if (Boolean(isChecked) !== checked) {
    await page.click(selector);
  }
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

async function waitForCondition(page, predicate, timeoutMs) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const passed = await page.evaluate(predicate);
    if (passed) {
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
  process.exit(1);
});
