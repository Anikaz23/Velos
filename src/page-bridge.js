(() => {
  if (window.__focusModePageBridgeInstalled) {
    return;
  }

  window.__focusModePageBridgeInstalled = true;
  document.documentElement?.setAttribute("data-focus-mode-page-bridge", "ready");
  window.dispatchEvent(new CustomEvent("__FOCUS_MODE_BRIDGE_READY__"));

  window.addEventListener(
    "__FOCUS_MODE_NAVIGATE__",
    (event) => {
      const url = event?.detail?.url;
      if (typeof url !== "string" || !/^https?:/i.test(url)) {
        return;
      }

      window.location.assign(url);
    },
    true
  );
})();
