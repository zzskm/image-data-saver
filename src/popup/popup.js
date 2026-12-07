(function () {
  "use strict";

  const { extractHostname, formatBytes } = globalThis.CTLSettings;
  const { t, applyI18n } = globalThis.CTLI18n;

  applyI18n(document);

  const toggleEnabled = document.getElementById("toggleEnabled");
  const statusText = document.getElementById("statusText");
  const currentHostEl = document.getElementById("currentHost");
  const blockedCountBadge = document.getElementById("blockedCountBadge");
  const toggleWhitelistBtn = document.getElementById("toggleWhitelistBtn");
  const loadAllBtn = document.getElementById("loadAllBtn");
  const thresholdValue = document.getElementById("thresholdValue");
  const thresholdChips = document.querySelectorAll("#thresholdChips .chip");
  const cacheMeta = document.getElementById("cacheMeta");
  const clearCacheBtn = document.getElementById("clearCacheBtn");
  const openOptionsBtn = document.getElementById("openOptionsBtn");

  let activeTabId = -1;
  let activeHost = "";

  function renderStatus(status) {
    const { settings, cacheStats, tabHost, tabWhitelisted, tabBlockedCount } = status;

    toggleEnabled.checked = Boolean(settings.enabled);
    if (!settings.enabled) {
      statusText.textContent = t("statusPaused");
    } else if (tabWhitelisted) {
      statusText.textContent = t("statusSiteWhitelisted");
    } else if (settings.maxAllowedSizeKB === 0) {
      statusText.textContent = t("statusBlockingAll");
    } else {
      statusText.textContent = t("statusBlockingOverKB", [settings.maxAllowedSizeKB]);
    }

    activeHost = tabHost || "";
    currentHostEl.textContent = activeHost || t("popupNotWebPage");
    blockedCountBadge.textContent = t("popupBlockedBadge", [tabBlockedCount || 0]);

    toggleWhitelistBtn.disabled = !activeHost;
    toggleWhitelistBtn.classList.toggle("active", Boolean(tabWhitelisted));
    toggleWhitelistBtn.textContent = tabWhitelisted
      ? t("popupWhitelistRemove")
      : t("popupWhitelistAdd");

    loadAllBtn.disabled = activeTabId < 0 || !activeHost;

    thresholdValue.textContent =
      settings.maxAllowedSizeKB === 0
        ? t("popupThresholdAllBlocked")
        : t("popupThresholdUpToKB", [settings.maxAllowedSizeKB]);

    thresholdChips.forEach((chip) => {
      const kb = Number(chip.dataset.kb);
      chip.classList.toggle("active", kb === settings.maxAllowedSizeKB);
    });

    const count = cacheStats ? cacheStats.count : 0;
    const sizeLabel =
      cacheStats && cacheStats.totalBytes > 0 ? formatBytes(cacheStats.totalBytes) : "0 B";
    cacheMeta.textContent = t("popupCacheMeta", [count, sizeLabel]);
  }

  async function refresh() {
    try {
      const tabs = await browser.tabs.query({ active: true, currentWindow: true });
      const activeTab = tabs && tabs[0];
      activeTabId = activeTab && typeof activeTab.id === "number" ? activeTab.id : -1;
      const tabHost = activeTab && activeTab.url ? extractHostname(activeTab.url) : "";

      const status = await browser.runtime.sendMessage({
        type: "GET_STATUS",
        tabId: activeTabId,
        tabHost
      });
      if (status) renderStatus(status);
    } catch (_) {
      statusText.textContent = t("statusUnavailable");
    }
  }

  toggleEnabled.addEventListener("change", async () => {
    await browser.runtime.sendMessage({
      type: "UPDATE_SETTINGS",
      patch: { enabled: toggleEnabled.checked }
    });
    await refresh();
  });

  toggleWhitelistBtn.addEventListener("click", async () => {
    if (!activeHost) return;
    await browser.runtime.sendMessage({
      type: "TOGGLE_HOST_WHITELIST",
      host: activeHost
    });
    await refresh();
    if (activeTabId >= 0) {
      browser.tabs.reload(activeTabId).catch(() => {});
    }
  });

  loadAllBtn.addEventListener("click", async () => {
    if (activeTabId < 0) return;
    loadAllBtn.disabled = true;
    loadAllBtn.textContent = t("popupLoadingAll");
    try {
      const res = await browser.tabs.sendMessage(activeTabId, { type: "LOAD_ALL_IMAGES" });
      const count = res && typeof res.count === "number" ? res.count : 0;
      loadAllBtn.textContent =
        count > 0 ? t("popupLoadedCount", [count]) : t("popupLoadedNone");
    } catch (_) {
      loadAllBtn.textContent = t("popupReloadToRetry");
    }
    setTimeout(async () => {
      loadAllBtn.textContent = t("popupLoadAll");
      await refresh();
    }, 1200);
  });

  thresholdChips.forEach((chip) => {
    chip.addEventListener("click", async () => {
      const kb = Number(chip.dataset.kb);
      await browser.runtime.sendMessage({
        type: "UPDATE_SETTINGS",
        patch: { maxAllowedSizeKB: kb }
      });
      await refresh();
    });
  });

  clearCacheBtn.addEventListener("click", async () => {
    clearCacheBtn.disabled = true;
    await browser.runtime.sendMessage({ type: "CLEAR_CACHE" });
    await refresh();
    clearCacheBtn.disabled = false;
  });

  openOptionsBtn.addEventListener("click", () => {
    browser.runtime.openOptionsPage();
    window.close();
  });

  refresh();
})();
