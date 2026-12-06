(function () {
  "use strict";

  const { extractHostname, formatBytes } = globalThis.CTLSettings;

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
  let currentStatus = null;

  function renderStatus(status) {
    currentStatus = status;
    const { settings, cacheStats, tabHost, tabWhitelisted, tabBlockedCount } = status;

    toggleEnabled.checked = Boolean(settings.enabled);
    if (!settings.enabled) {
      statusText.textContent = "일시 중지됨 (모든 이미지 허용)";
    } else if (tabWhitelisted) {
      statusText.textContent = "이 사이트는 예외 허용 중";
    } else if (settings.maxAllowedSizeKB === 0) {
      statusText.textContent = "모든 이미지 차단 중";
    } else {
      statusText.textContent = `${settings.maxAllowedSizeKB} KB 초과 이미지만 차단 중`;
    }

    activeHost = tabHost || "";
    currentHostEl.textContent = activeHost || "웹 페이지 아님";
    blockedCountBadge.textContent = `차단 ${tabBlockedCount || 0}`;

    toggleWhitelistBtn.disabled = !activeHost;
    toggleWhitelistBtn.classList.toggle("active", Boolean(tabWhitelisted));
    toggleWhitelistBtn.textContent = tabWhitelisted
      ? "예외 해제 (이 사이트 다시 차단)"
      : "이 사이트 예외 허용";

    loadAllBtn.disabled = activeTabId < 0 || !activeHost;

    thresholdValue.textContent =
      settings.maxAllowedSizeKB === 0 ? "모두 차단" : `${settings.maxAllowedSizeKB} KB 이하 허용`;

    thresholdChips.forEach((chip) => {
      const kb = Number(chip.dataset.kb);
      chip.classList.toggle("active", kb === settings.maxAllowedSizeKB);
    });

    const count = cacheStats ? cacheStats.count : 0;
    const sizeLabel = cacheStats && cacheStats.totalBytes > 0 ? formatBytes(cacheStats.totalBytes) : "0 B";
    cacheMeta.textContent = `${count}개 · ${sizeLabel}`;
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
      statusText.textContent = "상태를 불러올 수 없습니다.";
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
    const origText = loadAllBtn.textContent;
    loadAllBtn.textContent = "이미지 불러오는 중...";
    try {
      const res = await browser.tabs.sendMessage(activeTabId, { type: "LOAD_ALL_IMAGES" });
      const count = res && typeof res.count === "number" ? res.count : 0;
      loadAllBtn.textContent = count > 0 ? `${count}개 이미지 로드 완료` : "차단된 이미지 없음";
    } catch (_) {
      loadAllBtn.textContent = "페이지를 새로고침 후 다시 시도하세요";
    }
    setTimeout(async () => {
      loadAllBtn.textContent = origText;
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
