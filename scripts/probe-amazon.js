const puppeteer = require("/tmp/focus-harness/node_modules/puppeteer-core");

const executablePath = process.env.FOCUS_BROWSER_EXECUTABLE;
const extensionDir = "/Users/anikaitkadamb/CHub/focus-web-extension";
const profileDir = process.env.FOCUS_PROFILE_DIR || "/tmp/focus-mode-web-cft-profile";
const TEST_PASSWORD = "codex-focus-pass";
const TEST_TOTP_SECRET = "JBSWY3DPEHPK3PXP";

async function main() {
  const browser = await puppeteer.launch({
    executablePath,
    headless: false,
    defaultViewport: { width: 1440, height: 1024 },
    args: [
      `--user-data-dir=${profileDir}`,
      `--disable-extensions-except=${extensionDir}`,
      `--load-extension=${extensionDir}`,
      "--no-first-run",
      "--no-default-browser-check"
    ]
  });

  const extensionId = await getExtensionId(browser);
  await configureSettings(browser, extensionId);

  const page = await browser.newPage();
  await page.bringToFront();
  page.on("console", (message) => {
    console.log("PAGELOG", message.type(), message.text());
  });
  page.on("pageerror", (error) => {
    console.log("PAGEERROR", String(error));
  });

  await page.goto("https://www.amazon.com/", {
    waitUntil: "domcontentloaded",
    timeout: 60000
  });

  await page.waitForSelector("#focus-search-overlay", { timeout: 30000 });
  await page.waitForSelector(".focus-search-overlay__input", { timeout: 10000 });
  await page.evaluate(() => {
    const overlay = document.getElementById("focus-search-overlay");
    const form = overlay?.querySelector("form");
    const input = overlay?.querySelector(".focus-search-overlay__input");
    if (!(form instanceof HTMLFormElement) || !(input instanceof HTMLInputElement)) {
      return;
    }

    form.addEventListener(
      "submit",
      (event) => {
        console.log(
          "SUBMIT_PROBE",
          JSON.stringify({
            value: input.value,
            action: form.action,
            method: form.method,
            name: input.name,
            defaultPrevented: event.defaultPrevented
          })
        );
        setTimeout(() => {
          console.log(
            "SUBMIT_TICK",
            JSON.stringify({
              value: input.value,
              url: window.location.href,
              overlay: Boolean(document.getElementById("focus-search-overlay"))
            })
          );
        }, 0);
      },
      true
    );
  });

  console.log(
    "before",
    await page.evaluate(() => ({
      url: window.location.href,
      searchUrl: document.getElementById("focus-search-overlay")?.dataset.searchUrl,
      overlayDataset: { ...(document.getElementById("focus-search-overlay")?.dataset || {}) },
      storage: {
        input: sessionStorage.getItem("__focus_mode_input_trace"),
        submit: sessionStorage.getItem("__focus_mode_submit_trace"),
        navigation: sessionStorage.getItem("__focus_mode_navigation_trace")
      },
      value: document.querySelector(".focus-search-overlay__input")?.value || ""
    }))
  );

  await page.click(".focus-search-overlay__input", { clickCount: 3 });
  await page.type(".focus-search-overlay__input", "wireless mouse");

  console.log(
    "typed",
    await page.evaluate(() => ({
      value: document.querySelector(".focus-search-overlay__input")?.value || "",
      active: document.activeElement === document.querySelector(".focus-search-overlay__input"),
      overlayDataset: { ...(document.getElementById("focus-search-overlay")?.dataset || {}) },
      storage: {
        input: sessionStorage.getItem("__focus_mode_input_trace"),
        submit: sessionStorage.getItem("__focus_mode_submit_trace"),
        navigation: sessionStorage.getItem("__focus_mode_navigation_trace")
      },
      layout: (() => {
        const input = document.querySelector(".focus-search-overlay__input");
        const button = document.querySelector(".focus-search-overlay__submit");
        if (!(input instanceof HTMLElement) || !(button instanceof HTMLElement)) {
          return null;
        }

        const inputRect = input.getBoundingClientRect();
        const buttonRect = button.getBoundingClientRect();
        const centerX = buttonRect.left + buttonRect.width / 2;
        const centerY = buttonRect.top + buttonRect.height / 2;
        const hit = document.elementFromPoint(centerX, centerY);

        return {
          input: { left: inputRect.left, right: inputRect.right, width: inputRect.width },
          button: { left: buttonRect.left, right: buttonRect.right, width: buttonRect.width },
          buttonPointerEvents: getComputedStyle(button).pointerEvents,
          hitTag: hit?.tagName || "",
          hitClass: hit?.className || ""
        };
      })()
    }))
  );

  if (process.env.PROBE_SKIP_CLICK !== "1") {
    await page.click(".focus-search-overlay__submit");
    await delay(2500);

    const afterClickState = await page.evaluate(() => ({
      url: window.location.href,
      value: document.querySelector(".focus-search-overlay__input")?.value || "",
      activeTag: document.activeElement?.tagName || "",
      overlay: Boolean(document.getElementById("focus-search-overlay")),
      focusMode: document.documentElement.dataset.focusMode || "",
      overlayDataset: { ...(document.getElementById("focus-search-overlay")?.dataset || {}) },
      docDataset: { ...(document.documentElement.dataset || {}) },
      storage: {
        input: sessionStorage.getItem("__focus_mode_input_trace"),
        submit: sessionStorage.getItem("__focus_mode_submit_trace"),
        navigation: sessionStorage.getItem("__focus_mode_navigation_trace")
      }
    }));
    console.log("after-click", afterClickState);
    console.log(
      "browser-pages-after-click",
      await Promise.all(
        (await browser.pages()).map(async (currentPage) => ({
          url: currentPage.url(),
          title: await currentPage.title(),
          isProbePage: currentPage === page
        }))
      )
    );

    if (!afterClickState.overlay && /amazon\.com\/s\?(?:.*&)?k=/.test(afterClickState.url)) {
      await delay(2500);
      const resultsState = await page.evaluate(() => {
        const isVisible = (selector) => {
          const node = document.querySelector(selector);
          if (!node) {
            return false;
          }
          const style = window.getComputedStyle(node);
          return style.display !== "none" && style.visibility !== "hidden";
        };

        const productLinks = Array.from(
          document.querySelectorAll("a[href*='/dp/'], a[href*='/gp/product/']")
        )
          .filter((node) => {
            const text = (node.textContent || "").replace(/\s+/g, " ").trim();
            const rect = node.getBoundingClientRect();
            const style = window.getComputedStyle(node);
            return (
              Boolean(text) &&
              rect.width > 0 &&
              rect.height > 0 &&
              style.display !== "none" &&
              style.visibility !== "hidden"
            );
          })
          .map((node) => node.href)
          .filter((href) => /^https:\/\/www\.amazon\.com\/(?:.*\/)?(?:dp|gp\/product)\//.test(href));

        return {
          url: window.location.href,
          overlay: Boolean(document.getElementById("focus-search-overlay")),
          focusMode: document.documentElement.dataset.focusMode || "",
          searchRootVisible: isVisible("#search"),
          navLinksVisible: isVisible("#nav-xshop"),
          sponsoredVisible: [
            "[data-component-type='sp-sponsored-result']",
            "[data-component-type='sp-sponsored-result-grid']",
            "[cel_widget_id*='sp-sponsored']"
          ].some((selector) => isVisible(selector)),
          firstProductUrl: Array.from(new Set(productLinks))[0] || ""
        };
      });
      console.log("results-state", resultsState);

      if (resultsState.firstProductUrl) {
        await page.goto(resultsState.firstProductUrl, {
          waitUntil: "domcontentloaded",
          timeout: 60000
        });
        await delay(5000);
        const productState = await page.evaluate(() => {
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
            overlay: Boolean(document.getElementById("focus-search-overlay")),
            focusMode: document.documentElement.dataset.focusMode || "",
            productVisible: isVisible("#dp") || isVisible("#dp-container"),
            navLinksVisible: isVisible("#nav-xshop"),
            recommendationModuleVisible: [
              "#sp-cc",
              "#sp_detail",
              "#purchase-sims-feature",
              "#sims-fbt",
              "#desktop-dp-sims_session-similarities-sims-feature"
            ].some((selector) => isVisible(selector))
          };
        });
        console.log("product-state", productState);
      }

      await page.screenshot({
        path: "/tmp/focus-mode-web-screens/amazon-probe.png",
        fullPage: true
      });
      await browser.close();
      return;
    }
  }

  await page.focus(".focus-search-overlay__input");
  await page.keyboard.press("Enter");
  await delay(5000);

  console.log(
    "after-enter",
    await page.evaluate(() => ({
      url: window.location.href,
      value: document.querySelector(".focus-search-overlay__input")?.value || "",
      overlay: Boolean(document.getElementById("focus-search-overlay")),
      className: document.documentElement.className,
      focusMode: document.documentElement.dataset.focusMode || "",
      overlayDataset: { ...(document.getElementById("focus-search-overlay")?.dataset || {}) },
      docDataset: { ...(document.documentElement.dataset || {}) },
      storage: {
        input: sessionStorage.getItem("__focus_mode_input_trace"),
        submit: sessionStorage.getItem("__focus_mode_submit_trace"),
        navigation: sessionStorage.getItem("__focus_mode_navigation_trace")
      },
      bodyText: document.body.innerText.slice(0, 600)
    }))
  );
  console.log(
    "browser-pages-after-enter",
    await Promise.all(
      (await browser.pages()).map(async (currentPage) => ({
        url: currentPage.url(),
        title: await currentPage.title(),
        isProbePage: currentPage === page
      }))
    )
  );

  await page.evaluate(() => document.querySelector("#focus-search-overlay form")?.requestSubmit());
  await delay(10000);

  console.log(
    "after-requestSubmit",
    await page.evaluate(() => ({
      url: window.location.href,
      overlay: Boolean(document.getElementById("focus-search-overlay")),
      searchRoot: Boolean(document.querySelector("#search")),
      className: document.documentElement.className,
      focusMode: document.documentElement.dataset.focusMode || "",
      overlayDataset: { ...(document.getElementById("focus-search-overlay")?.dataset || {}) },
      docDataset: { ...(document.documentElement.dataset || {}) },
      storage: {
        input: sessionStorage.getItem("__focus_mode_input_trace"),
        submit: sessionStorage.getItem("__focus_mode_submit_trace"),
        navigation: sessionStorage.getItem("__focus_mode_navigation_trace")
      },
      bodyText: document.body.innerText.slice(0, 1000)
    }))
  );

  const diagnosticsPage = await browser.newPage();
  await diagnosticsPage.goto(`chrome-extension://${extensionId}/popup.html`, {
    waitUntil: "domcontentloaded"
  });
  console.log(
    "background-storage",
    await diagnosticsPage.evaluate(async () => {
      const stored = await chrome.storage.local.get({
        focusModeLastNavigationRequest: null,
        focusModeLastNavigationResult: null
      });
      return stored;
    })
  );
  await diagnosticsPage.close();

  if (process.env.PROBE_DIRECT_ASSIGN === "1") {
    await page.evaluate(() => {
      window.location.assign("https://www.amazon.com/s?k=wireless+mouse");
    });
    await delay(5000);
    console.log(
      "after-direct-assign",
      await page.evaluate(() => ({
        url: window.location.href,
        overlay: Boolean(document.getElementById("focus-search-overlay")),
        searchRoot: Boolean(document.querySelector("#search")),
        focusMode: document.documentElement.dataset.focusMode || ""
      }))
    );
  }

  await page.screenshot({
    path: "/tmp/focus-mode-web-screens/amazon-probe.png",
    fullPage: true
  });

  await browser.close();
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

async function configureSettings(browser, extensionId) {
  const page = await browser.newPage();
  await page.bringToFront();
  await page.goto(`chrome-extension://${extensionId}/popup.html`, {
    waitUntil: "domcontentloaded"
  });

  await page.waitForSelector("#settings-form", { timeout: 15000 });
  await setCheckbox(page, "#youtube-enabled", true);
  await setCheckbox(page, "#amazon-enabled", true);
  await setCheckbox(page, "#reddit-enabled", true);
  await setCheckbox(page, "#hard-block-enabled", true);
  await replaceInputValue(page, "#passphrase", TEST_PASSWORD);
  await replaceInputValue(page, "#confirm-passphrase", TEST_PASSWORD);
  await replaceInputValue(page, "#totp-secret", TEST_TOTP_SECRET);
  await addBlockedHost(page, "example.com");
  await page.click(".popup-button");
  await delay(1000);
  await page.close();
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

async function addBlockedHost(page, host) {
  const exists = await page.evaluate((targetHost) => {
    return Array.from(document.querySelectorAll(".popup-site-host")).some(
      (node) => node.textContent.trim() === targetHost
    );
  }, host);

  if (exists) {
    return;
  }

  await replaceInputValue(page, "#blocked-host-input", host);
  await page.click("#add-blocked-host");
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
