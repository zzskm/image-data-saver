(function () {
  "use strict";

  const {
    SETTINGS_KEY,
    DEFAULT_THUMBNAIL_PATTERNS,
    sanitizeHost,
    normalizeHosts,
    formatBytes
  } = globalThis.CTLSettings;
  const { t, applyI18n } = globalThis.CTLI18n;

  applyI18n(document);

  const maxAllowedSizeKBEl = document.getElementById("maxAllowedSizeKB");
  const blockUnknownSizeEl = document.getElementById("blockUnknownSize");
  const allowThumbnailPatternsEl = document.getElementById("allowThumbnailPatterns");
  const thumbnailPatternsEl = document.getElementById("thumbnailPatterns");
  const resetPatternsBtn = document.getElementById("resetPatternsBtn");
  const newHostInput = document.getElementById("newHostInput");
  const addHostBtn = document.getElementById("addHostBtn");
  const hostListEl = document.getElementById("hostList");
  const cacheMaxItemsEl = document.getElementById("cacheMaxItems");
  const cacheMaxMBEl = document.getElementById("cacheMaxMB");
  const cacheStatsText = document.getElementById("cacheStatsText");
  const clearCacheBtn = document.getElementById("clearCacheBtn");
  const fallbackStatsText = document.getElementById("fallbackStatsText");
  const clearFallbackBtn = document.getElementById("clearFallbackBtn");
  const saveBtn = document.getElementById("saveBtn");
  const toastEl = document.getElementById("toast");

  let whitelistedHosts = [];
  let toastTimer = null;

  function showToast(msg) {
    toastEl.textContent = msg;
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      toastEl.textContent = "";
    }, 2500);
  }

  async function persistWhitelistNow() {
    const res = await browser.runtime.sendMessage({
      type: "UPDATE_SETTINGS",
      patch: { whitelistedHosts }
    });
    if (res && res.ok && res.settings) {
      whitelistedHosts = Array.isArray(res.settings.whitelistedHosts)
        ? res.settings.whitelistedHosts.slice()
        : [];
      renderHostList();
      showToast(t("toastHostUpdated"));
    }
  }

  function renderHostList() {
    while (hostListEl.firstChild) {
      hostListEl.removeChild(hostListEl.firstChild);
    }

    if (whitelistedHosts.length === 0) {
      const li = document.createElement("li");
      li.className = "host-empty";
      li.textContent = t("optionsHostEmpty");
      hostListEl.appendChild(li);
      return;
    }

    whitelistedHosts.forEach((host) => {
      const li = document.createElement("li");
      li.className = "host-item";

      const span = document.createElement("span");
      span.textContent = host;

      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "btn btn-sm btn-danger";
      btn.textContent = t("optionsDeleteHost");
      btn.addEventListener("click", async () => {
        whitelistedHosts = whitelistedHosts.filter((h) => h !== host);
        renderHostList();
        await persistWhitelistNow();
      });

      li.appendChild(span);
      li.appendChild(btn);
      hostListEl.appendChild(li);
    });
  }

  function renderStats(cacheStats, fallbackUrlCount) {
    const count = cacheStats ? cacheStats.count : 0;
    const sizeLabel =
      cacheStats && cacheStats.totalBytes > 0 ? formatBytes(cacheStats.totalBytes) : "0 B";
    cacheStatsText.textContent = t("optionsCacheStats", [count, sizeLabel]);
    if (typeof fallbackUrlCount === "number") {
      fallbackStatsText.textContent = t("optionsFallbackStats", [fallbackUrlCount]);
    }
  }

  async function loadOptions() {
    const status = await browser.runtime.sendMessage({ type: "GET_STATUS" });
    if (!status || !status.settings) return;

    const s = status.settings;
    maxAllowedSizeKBEl.value = String(s.maxAllowedSizeKB);
    blockUnknownSizeEl.checked = Boolean(s.blockUnknownSize);
    allowThumbnailPatternsEl.checked = Boolean(s.allowThumbnailPatterns);
    thumbnailPatternsEl.value = (s.thumbnailPatterns || []).join("\n");
    cacheMaxItemsEl.value = String(s.cacheMaxItems);
    cacheMaxMBEl.value = String(s.cacheMaxMB);
    whitelistedHosts = Array.isArray(s.whitelistedHosts) ? s.whitelistedHosts.slice() : [];

    renderHostList();
    renderStats(status.cacheStats, status.fallbackUrlCount);
  }

  async function addHostFromInput() {
    const host = sanitizeHost(newHostInput.value);
    if (!host) {
      showToast(t("toastInvalidHost"));
      return;
    }
    newHostInput.value = "";
    if (!whitelistedHosts.includes(host)) {
      whitelistedHosts.push(host);
      renderHostList();
      await persistWhitelistNow();
    }
  }

  addHostBtn.addEventListener("click", () => {
    addHostFromInput();
  });

  newHostInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      addHostFromInput();
    }
  });

  resetPatternsBtn.addEventListener("click", () => {
    thumbnailPatternsEl.value = DEFAULT_THUMBNAIL_PATTERNS.join("\n");
    showToast(t("toastPatternsReset"));
  });

  clearCacheBtn.addEventListener("click", async () => {
    const res = await browser.runtime.sendMessage({ type: "CLEAR_CACHE" });
    if (res && res.ok) {
      const status = await browser.runtime.sendMessage({ type: "GET_STATUS" });
      renderStats(res.cacheStats, status ? status.fallbackUrlCount : 0);
      showToast(t("toastCacheCleared"));
    }
  });

  clearFallbackBtn.addEventListener("click", async () => {
    const res = await browser.runtime.sendMessage({ type: "CLEAR_FALLBACK_URLS" });
    if (res && res.ok) {
      const status = await browser.runtime.sendMessage({ type: "GET_STATUS" });
      renderStats(status ? status.cacheStats : null, 0);
      showToast(t("toastFallbackCleared"));
    }
  });

  saveBtn.addEventListener("click", async () => {
    const patterns = thumbnailPatternsEl.value
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);

    const res = await browser.runtime.sendMessage({
      type: "UPDATE_SETTINGS",
      patch: {
        maxAllowedSizeKB: Number(maxAllowedSizeKBEl.value),
        blockUnknownSize: blockUnknownSizeEl.checked,
        allowThumbnailPatterns: allowThumbnailPatternsEl.checked,
        thumbnailPatterns: patterns,
        whitelistedHosts,
        cacheMaxItems: Number(cacheMaxItemsEl.value),
        cacheMaxMB: Number(cacheMaxMBEl.value)
      }
    });

    if (res && res.ok) {
      await loadOptions();
      showToast(t("toastSaved"));
    }
  });

  // Keep whitelist in sync if modified from Popup while Options tab is open.
  if (browser.storage && browser.storage.onChanged) {
    browser.storage.onChanged.addListener((changes, area) => {
      if (area !== "local" || !changes[SETTINGS_KEY] || !changes[SETTINGS_KEY].newValue) return;
      const next = changes[SETTINGS_KEY].newValue;
      if (Array.isArray(next.whitelistedHosts)) {
        whitelistedHosts = normalizeHosts(next.whitelistedHosts);
        renderHostList();
      }
    });
  }

  loadOptions();
})();
