const puppeteer = require("/tmp/focus-harness/node_modules/puppeteer-core");

const executablePath = process.env.FOCUS_BROWSER_EXECUTABLE;
const extensionDir = "/Users/anikaitkadamb/CHub/focus-web-extension";
const profileDir = "/tmp/focus-mode-web-cft-profile";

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

  const page = await browser.newPage();
  page.on("console", (message) => {
    console.log("PAGELOG", message.type(), message.text());
  });
  page.on("pageerror", (error) => {
    console.log("PAGEERROR", String(error));
  });

  await page.goto("https://www.reddit.com/", {
    waitUntil: "domcontentloaded",
    timeout: 60000
  });

  await page.waitForSelector("#focus-search-overlay", { timeout: 30000 });
  await page.waitForSelector(".focus-search-overlay__input", { timeout: 10000 });

  console.log(
    "before",
    await page.evaluate(() => ({
      url: window.location.href,
      focusMode: document.documentElement.dataset.focusMode || "",
      searchUrl: document.getElementById("focus-search-overlay")?.dataset.searchUrl
    }))
  );

  await page.click(".focus-search-overlay__input", { clickCount: 3 });
  await page.type(".focus-search-overlay__input", "productivity");
  await page.keyboard.press("Enter");
  await delay(7000);

  console.log(
    "after-enter",
    await page.evaluate(() => ({
      url: window.location.href,
      overlay: Boolean(document.getElementById("focus-search-overlay")),
      focusMode: document.documentElement.dataset.focusMode || "",
      className: document.documentElement.className,
      bodyText: document.body.innerText.slice(0, 1000)
    }))
  );

  await page.screenshot({
    path: "/tmp/focus-mode-web-screens/reddit-probe.png",
    fullPage: true
  });

  await browser.close();
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
