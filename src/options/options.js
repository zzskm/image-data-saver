(function () {
  "use strict";

  const {
    DEFAULT_THUMBNAIL_PATTERNS,
    sanitizeHost,
    formatBytes
  } = globalThis.CTLSettings;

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

  function renderHostList() {
    while (hostListEl.firstChild) {
      hostListEl.removeChild(hostListEl.firstChild);
    }

    if (whitelistedHosts.length === 0) {
      const li = document.createElement("li");
      li.className = "host-empty";
      li.textContent = "등록된 예외 사이트가 없습니다.";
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
      btn.textContent = "삭제";
      btn.addEventListener("click", () => {
        whitelistedHosts = whitelistedHosts.filter((h) => h !== host);
        renderHostList();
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
    cacheStatsText.textContent = `캐시: ${count}개 · ${sizeLabel}`;
    fallbackStatsText.textContent = `CSP 폴백 허용 URL: ${fallbackUrlCount || 0}개`;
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

  function addHostFromInput() {
    const host = sanitizeHost(newHostInput.value);
    if (!host) {
      showToast("올바른 도메인을 입력해 주세요.");
      return;
    }
    if (!whitelistedHosts.includes(host)) {
      whitelistedHosts.push(host);
      renderHostList();
    }
    newHostInput.value = "";
  }

  addHostBtn.addEventListener("click", addHostFromInput);
  newHostInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      addHostFromInput();
    }
  });

  resetPatternsBtn.addEventListener("click", () => {
    thumbnailPatternsEl.value = DEFAULT_THUMBNAIL_PATTERNS.join("\n");
    showToast("기본 패턴을 불러왔습니다. '설정 저장'을 눌러 적용하세요.");
  });

  clearCacheBtn.addEventListener("click", async () => {
    const res = await browser.runtime.sendMessage({ type: "CLEAR_CACHE" });
    if (res && res.ok) {
      const status = await browser.runtime.sendMessage({ type: "GET_STATUS" });
      renderStats(res.cacheStats, status ? status.fallbackUrlCount : 0);
      showToast("이미지 캐시를 비웠습니다.");
    }
  });

  clearFallbackBtn.addEventListener("click", async () => {
    const res = await browser.runtime.sendMessage({ type: "CLEAR_FALLBACK_URLS" });
    if (res && res.ok) {
      const status = await browser.runtime.sendMessage({ type: "GET_STATUS" });
      renderStats(status ? status.cacheStats : null, 0);
      showToast("폴백 허용 목록을 초기화했습니다.");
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
      renderStats(res.cacheStats, null);
      await loadOptions();
      showToast("설정이 저장되었습니다.");
    }
  });

  loadOptions();
})();
