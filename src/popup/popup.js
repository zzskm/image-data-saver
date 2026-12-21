(function () {
  "use strict";

  const { extractHostname, formatBytes } = globalThis.CTLSettings;
  const { t, applyI18n } = globalThis.CTLI18n;

  applyI18n(document);

  const toggleEnabled = document.getElementById("toggleEnabled");
  const statusText = document.getElementById("statusText");
  const currentHostEl = document.getElementById("currentHost");
  const heldSummary = document.getElementById("heldSummary");
  const heldDetail = document.getElementById("heldDetail");
  const toggleWhitelistBtn = document.getElementById("toggleWhitelistBtn");
  const loadAllBtn = document.getElementById("loadAllBtn");
  const viewAllBtn = document.getElementById("viewAllBtn");
  const thresholdChips = document.querySelectorAll("#thresholdChips .chip");
  const cacheMeta = document.getElementById("cacheMeta");
  const clearCacheBtn = document.getElementById("clearCacheBtn");
  const openOptionsBtn = document.getElementById("openOptionsBtn");

  const SIZE_MARKER = "{size}";

  let activeTabId = -1;
  let activeHost = "";
  let activeTabUrl = "";
  let activeTabTitle = "";
  let activeWindowId = -1;
  let activeIncognito = false;
  let cacheBytes = 0;
  let loadAllBusy = false;
  let viewAllBusy = false;
  let clearConfirmTimer = 0;

  // "5 images, 2 videos" in English, "画像 5 件、動画 2 件" in Japanese.
  function formatList(parts) {
    return parts.join(t("popupListSeparator") || ", ");
  }

  // English says "1 image" but "2 images"; every locale defines both keys.
  function tn(key, count, substitutions) {
    return t(count === 1 ? `${key}One` : key, substitutions);
  }

  function statusLine(settings, tabWhitelisted) {
    if (!settings.enabled) return t("statusPaused");
    if (tabWhitelisted) return t("statusSiteWhitelisted");
    const withVideos = settings.blockVideos !== false;
    if (settings.maxAllowedSizeKB === 0) {
      return t(withVideos ? "statusBlockingAllWithVideos" : "statusBlockingAll");
    }
    return t(withVideos ? "statusBlockingOverKBWithVideos" : "statusBlockingOverKB", [
      settings.maxAllowedSizeKB
    ]);
  }

  function heldCounts(status) {
    const held = status.tabBlocked;
    return held && typeof held.images === "number"
      ? held
      : { images: 0, videos: 0, bytes: 0, unknown: 0 };
  }

  // "5 images, 2 videos", leaving out a kind there is none of.
  function countParts(images, videos) {
    const parts = [];
    if (images > 0) parts.push(tn("popupHeldImages", images, [images]));
    if (videos > 0) parts.push(tn("popupHeldVideos", videos, [videos]));
    return parts;
  }

  function renderHeld(held, isWebPage) {
    heldSummary.replaceChildren();
    heldDetail.textContent = "";
    heldSummary.hidden = !isWebPage;
    heldDetail.hidden = true;
    if (!isWebPage) return;

    if (held.images + held.videos === 0) {
      heldSummary.textContent = t("popupHeldNone");
      return;
    }

    const parts = countParts(held.images, held.videos);

    if (held.bytes <= 0) {
      // Nothing on this page told us its size (for example with the 0 KB limit).
      heldSummary.textContent = t("popupHeldList", [formatList(parts)]);
      return;
    }

    // Only sizes the servers reported are added up; anything unknown makes it "at least".
    const text = t(held.unknown > 0 ? "popupHeldWeightAtLeast" : "popupHeldWeight", [SIZE_MARKER]);
    const sizeEl = document.createElement("span");
    sizeEl.className = "size";
    sizeEl.textContent = formatBytes(held.bytes);
    const at = text.indexOf(SIZE_MARKER);
    if (at < 0) {
      heldSummary.append(sizeEl, " ", text);
    } else {
      heldSummary.append(text.slice(0, at), sizeEl, text.slice(at + SIZE_MARKER.length));
    }

    if (held.unknown > 0) parts.push(t("popupHeldUnknown", [held.unknown]));
    heldDetail.textContent = formatList(parts);
    heldDetail.hidden = false;
  }

  function renderLoadAll(held, isWebPage, tabWhitelisted) {
    if (loadAllBusy) return;
    const total = held.images + held.videos;
    // On an allowed site nothing new is held back; the button only matters if something still is.
    loadAllBtn.disabled = !isWebPage || (tabWhitelisted && total === 0);
    const hasHeld = isWebPage && total > 0;
    loadAllBtn.classList.toggle("btn-primary", hasHeld);
    loadAllBtn.textContent = hasHeld
      ? t("popupLoadList", [formatList(countParts(held.images, held.videos))])
      : t("popupLoadAll");
  }

  function renderCache(cacheStats) {
    const count = cacheStats ? cacheStats.count : 0;
    cacheBytes = cacheStats ? cacheStats.totalBytes : 0;
    cacheMeta.textContent =
      count > 0 ? tn("popupCacheMeta", count, [count, formatBytes(cacheBytes)]) : t("popupCacheEmpty");
    if (!clearConfirmTimer) clearCacheBtn.disabled = count === 0;
  }

  function renderStatus(status) {
    const { settings, cacheStats, tabHost, tabWhitelisted } = status;

    toggleEnabled.hidden = false;
    toggleEnabled.disabled = false;
    toggleEnabled.checked = Boolean(settings.enabled);
    statusText.textContent = statusLine(settings, tabWhitelisted);

    activeHost = tabHost || "";
    const isWebPage = activeTabId >= 0 && Boolean(activeHost);
    currentHostEl.textContent = activeHost || t("popupNotWebPage");

    const held = heldCounts(status);
    renderHeld(held, isWebPage);
    renderLoadAll(held, isWebPage, tabWhitelisted);
    if (!viewAllBusy) {
      viewAllBtn.disabled = !isWebPage;
      viewAllBtn.textContent = t("popupViewAll");
    }

    toggleWhitelistBtn.disabled = !activeHost;
    toggleWhitelistBtn.textContent = tabWhitelisted
      ? t("popupWhitelistRemove")
      : t("popupWhitelistAdd");

    viewAllBtn.addEventListener("click", async () => {
    if (activeTabId < 0 || viewAllBusy) return;
    viewAllBusy = true;
    viewAllBtn.disabled = true;
    try {
      const res = await browser.runtime.sendMessage({
        type: "OPEN_VIEWER_FOR_TAB",
        tabId: activeTabId,
        pageUrl: activeTabUrl,
        pageTitle: activeTabTitle,
        windowId: activeWindowId,
        incognito: activeIncognito
      });
      if (res && res.ok) {
        window.close();
        return;
      }
      viewAllBtn.textContent = res && res.empty ? t("viewerEmptyShort") : t("popupReloadToRetry");
    } catch (_) {
      viewAllBtn.textContent = t("popupReloadToRetry");
    }
    setTimeout(() => {
      viewAllBusy = false;
      viewAllBtn.textContent = t("popupViewAll");
      viewAllBtn.disabled = activeTabId < 0 || !activeHost;
    }, 1800);
  });

  thresholdChips.forEach((chip) => {
      chip.disabled = false;
      chip.setAttribute("aria-pressed", String(Number(chip.dataset.kb) === settings.maxAllowedSizeKB));
    });

    renderCache(cacheStats);
  }

  // The background page did not answer: say so instead of showing zeros and an "off" switch.
  function renderUnavailable() {
    statusText.textContent = t("statusUnavailable");
    // A greyed "off" switch would read as "paused", which is not what happened.
    toggleEnabled.hidden = true;
    toggleEnabled.disabled = true;
    currentHostEl.textContent = "";
    heldSummary.hidden = true;
    heldDetail.hidden = true;
    loadAllBtn.disabled = true;
    viewAllBtn.disabled = true;
    toggleWhitelistBtn.disabled = true;
    viewAllBtn.addEventListener("click", async () => {
    if (activeTabId < 0 || viewAllBusy) return;
    viewAllBusy = true;
    viewAllBtn.disabled = true;
    try {
      const res = await browser.runtime.sendMessage({
        type: "OPEN_VIEWER_FOR_TAB",
        tabId: activeTabId,
        pageUrl: activeTabUrl,
        pageTitle: activeTabTitle,
        windowId: activeWindowId,
        incognito: activeIncognito
      });
      if (res && res.ok) {
        window.close();
        return;
      }
      viewAllBtn.textContent = res && res.empty ? t("viewerEmptyShort") : t("popupReloadToRetry");
    } catch (_) {
      viewAllBtn.textContent = t("popupReloadToRetry");
    }
    setTimeout(() => {
      viewAllBusy = false;
      viewAllBtn.textContent = t("popupViewAll");
      viewAllBtn.disabled = activeTabId < 0 || !activeHost;
    }, 1800);
  });

  thresholdChips.forEach((chip) => {
      chip.disabled = true;
    });
    resetClearButton();
    clearCacheBtn.disabled = true;
    cacheMeta.textContent = "";
  }

  async function send(message) {
    try {
      return await browser.runtime.sendMessage(message);
    } catch (_) {
      renderUnavailable();
      return null;
    }
  }

  async function refresh() {
    try {
      const tabs = await browser.tabs.query({ active: true, currentWindow: true });
      const activeTab = tabs && tabs[0];
      activeTabId = activeTab && typeof activeTab.id === "number" ? activeTab.id : -1;
      activeTabUrl = (activeTab && activeTab.url) || "";
      activeTabTitle = (activeTab && activeTab.title) || "";
      activeWindowId =
        activeTab && typeof activeTab.windowId === "number" ? activeTab.windowId : -1;
      activeIncognito = Boolean(activeTab && activeTab.incognito);
      const tabHost = activeTabUrl ? extractHostname(activeTabUrl) : "";

      const status = await browser.runtime.sendMessage({
        type: "GET_STATUS",
        tabId: activeTabId,
        tabHost
      });
      if (status && status.settings) {
        renderStatus(status);
      } else {
        renderUnavailable();
      }
    } catch (_) {
      renderUnavailable();
    }
  }

  function resetClearButton() {
    clearTimeout(clearConfirmTimer);
    clearConfirmTimer = 0;
    clearCacheBtn.classList.remove("is-confirming");
    clearCacheBtn.textContent = t("popupClearCache");
  }

  toggleEnabled.addEventListener("change", async () => {
    if (await send({ type: "UPDATE_SETTINGS", patch: { enabled: toggleEnabled.checked } })) {
      await refresh();
    }
  });

  toggleWhitelistBtn.addEventListener("click", async () => {
    if (!activeHost) return;
    if (!(await send({ type: "TOGGLE_HOST_WHITELIST", host: activeHost }))) return;
    await refresh();
    if (activeTabId >= 0) {
      browser.tabs.reload(activeTabId).catch(() => {});
    }
  });

  loadAllBtn.addEventListener("click", async () => {
    if (activeTabId < 0) return;
    loadAllBusy = true;
    loadAllBtn.disabled = true;
    loadAllBtn.textContent = t("popupLoadingAll");
    try {
      const res = await browser.tabs.sendMessage(activeTabId, { type: "LOAD_ALL_IMAGES" });
      const parts = countParts((res && res.images) || 0, (res && res.videos) || 0);
      loadAllBtn.textContent =
        parts.length > 0 ? t("popupLoadedList", [formatList(parts)]) : t("popupLoadedNone");
    } catch (_) {
      loadAllBtn.textContent = t("popupReloadToRetry");
    }
    setTimeout(async () => {
      loadAllBusy = false;
      await refresh();
    }, 1500);
  });

  viewAllBtn.addEventListener("click", async () => {
    if (activeTabId < 0 || viewAllBusy) return;
    viewAllBusy = true;
    viewAllBtn.disabled = true;
    try {
      const res = await browser.runtime.sendMessage({
        type: "OPEN_VIEWER_FOR_TAB",
        tabId: activeTabId,
        pageUrl: activeTabUrl,
        pageTitle: activeTabTitle,
        windowId: activeWindowId,
        incognito: activeIncognito
      });
      if (res && res.ok) {
        window.close();
        return;
      }
      viewAllBtn.textContent = res && res.empty ? t("viewerEmptyShort") : t("popupReloadToRetry");
    } catch (_) {
      viewAllBtn.textContent = t("popupReloadToRetry");
    }
    setTimeout(() => {
      viewAllBusy = false;
      viewAllBtn.textContent = t("popupViewAll");
      viewAllBtn.disabled = activeTabId < 0 || !activeHost;
    }, 1800);
  });

  thresholdChips.forEach((chip) => {
    chip.addEventListener("click", async () => {
      const kb = Number(chip.dataset.kb);
      if (await send({ type: "UPDATE_SETTINGS", patch: { maxAllowedSizeKB: kb } })) {
        await refresh();
      }
    });
  });

  clearCacheBtn.addEventListener("click", async () => {
    // Saved images cost data to download again, so the first tap only asks.
    if (!clearConfirmTimer) {
      clearCacheBtn.classList.add("is-confirming");
      clearCacheBtn.textContent = t("confirmClear", [formatBytes(cacheBytes)]);
      clearConfirmTimer = setTimeout(resetClearButton, 4000);
      return;
    }
    resetClearButton();
    clearCacheBtn.disabled = true;
    if (await send({ type: "CLEAR_CACHE" })) {
      await refresh();
    }
  });

  openOptionsBtn.addEventListener("click", () => {
    browser.runtime.openOptionsPage();
    window.close();
  });

  refresh();
})();
