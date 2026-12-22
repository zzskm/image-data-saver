(function () {
  "use strict";

  const {
    SETTINGS_KEY,
    DEFAULT_THUMBNAIL_PATTERNS,
    normalizeSettings,
    sanitizeHost,
    normalizeHosts,
    formatBytes
  } = globalThis.CTLSettings;
  const { t, applyI18n } = globalThis.CTLI18n;

  applyI18n(document);

  const maxAllowedSizeKBEl = document.getElementById("maxAllowedSizeKB");
  const blockUnknownSizeEl = document.getElementById("blockUnknownSize");
  const blockVideosEl = document.getElementById("blockVideos");
  const showViewAllButtonEl = document.getElementById("showViewAllButton");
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
  const toastEl = document.getElementById("toast");
  const loadErrorEl = document.getElementById("loadError");

  // Number fields save only a whole, finite value; an empty box would otherwise become 0,
  // and a limit of 0 holds back every image.
  const NUMBER_FIELDS = {
    maxAllowedSizeKB: maxAllowedSizeKBEl,
    cacheMaxItems: cacheMaxItemsEl,
    cacheMaxMB: cacheMaxMBEl
  };
  const CHECK_FIELDS = {
    blockUnknownSize: blockUnknownSizeEl,
    blockVideos: blockVideosEl,
    showViewAllButton: showViewAllButtonEl,
    allowThumbnailPatterns: allowThumbnailPatternsEl
  };
  const TYPING_DELAY_MS = 800;

  let saved = null; // last settings the background confirmed
  let whitelistedHosts = [];
  let cacheBytes = 0;
  let loaded = false;
  let toastTimer = 0;
  let clearConfirmTimer = 0;
  let pendingPatch = null;
  let saving = null;
  const typingTimers = new Map(); // field -> timer

  function tn(key, count, substitutions) {
    return t(count === 1 ? `${key}One` : key, substitutions);
  }

  function hideToast() {
    clearTimeout(toastTimer);
    toastEl.replaceChildren();
    toastEl.classList.remove("is-shown", "is-error");
  }

  // One short message at the bottom of the window; an action (Undo) keeps it up longer.
  function showToast(message, action, isError) {
    clearTimeout(toastTimer);
    const text = document.createElement("span");
    text.textContent = message;
    toastEl.replaceChildren(text);
    toastEl.classList.add("is-shown");
    toastEl.classList.toggle("is-error", Boolean(isError));
    if (action) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "btn btn-text";
      btn.textContent = action.label;
      btn.addEventListener("click", () => {
        hideToast();
        action.run();
      });
      toastEl.appendChild(btn);
    }
    toastTimer = setTimeout(hideToast, action ? 6000 : isError ? 5000 : 2000);
  }

  async function send(message) {
    try {
      return await browser.runtime.sendMessage(message);
    } catch (_) {
      return null;
    }
  }

  // Saves run one at a time; changes made meanwhile are merged into the next one.
  function queueSave(patch, done) {
    pendingPatch = Object.assign(pendingPatch || {}, patch);
    if (!saving) saving = flushSaves(done);
    else if (done) saving.then(done);
    return saving;
  }

  async function flushSaves(done) {
    let ok = true;
    while (pendingPatch) {
      const patch = pendingPatch;
      pendingPatch = null;
      const res = await send({ type: "UPDATE_SETTINGS", patch });
      if (res && res.ok && res.settings) {
        applySaved(res.settings);
      } else {
        ok = false;
      }
    }
    saving = null;
    if (done) done(ok);
    else showToast(t(ok ? "toastSaved" : "toastSaveFailed"), null, !ok);
    if (!ok) renderFields(saved, true);
    return ok;
  }

  function applySaved(next) {
    saved = next;
    whitelistedHosts = Array.isArray(next.whitelistedHosts) ? next.whitelistedHosts.slice() : [];
    renderHostList();
    // The background may round or clamp a value; show that, except in a box still being typed in.
    renderFields(next, false);
  }

  function persistWhitelistNow(undo) {
    queueSave({ whitelistedHosts: whitelistedHosts.slice() }, (ok) => {
      if (!ok) {
        showToast(t("toastSaveFailed"), null, true);
      } else if (undo) {
        showToast(undo.message, { label: t("optionsUndo"), run: undo.run });
      } else {
        showToast(t("toastHostUpdated"));
      }
    });
  }

  function removeHost(host) {
    const index = whitelistedHosts.indexOf(host);
    if (index < 0) return;
    whitelistedHosts = whitelistedHosts.filter((h) => h !== host);
    renderHostList();
    persistWhitelistNow({
      message: t("optionsHostRemoved", [host]),
      run: () => {
        if (whitelistedHosts.includes(host)) return;
        whitelistedHosts.splice(Math.min(index, whitelistedHosts.length), 0, host);
        renderHostList();
        persistWhitelistNow();
      }
    });
  }

  function renderHostList() {
    hostListEl.replaceChildren();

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
      btn.className = "btn btn-text";
      btn.textContent = t("optionsDeleteHost");
      btn.setAttribute("aria-label", t("optionsDeleteHostAria", [host]));
      btn.addEventListener("click", () => removeHost(host));

      li.appendChild(span);
      li.appendChild(btn);
      hostListEl.appendChild(li);
    });
  }

  function renderStats(cacheStats, fallbackUrlCount) {
    const count = cacheStats ? cacheStats.count : 0;
    cacheBytes = cacheStats ? cacheStats.totalBytes : 0;
    cacheStatsText.textContent =
      count > 0
        ? tn("optionsCacheStats", count, [count, formatBytes(cacheBytes)])
        : t("popupCacheEmpty");
    if (!clearConfirmTimer) clearCacheBtn.disabled = count === 0;
    if (typeof fallbackUrlCount === "number") {
      fallbackStatsText.textContent = t("optionsFallbackStats", [fallbackUrlCount]);
      clearFallbackBtn.disabled = fallbackUrlCount === 0;
    }
  }

  // A field is busy while the user types in it, or while its newer value waits to be sent.
  function isBusy(key, el) {
    return (
      document.activeElement === el ||
      typingTimers.has(el) ||
      Boolean(pendingPatch && key in pendingPatch)
    );
  }

  // force: overwrite busy fields too (first load, or after a failed save).
  function renderFields(s, force) {
    if (!s) return;
    for (const [key, el] of Object.entries(NUMBER_FIELDS)) {
      if (force || !isBusy(key, el)) el.value = String(s[key]);
    }
    for (const [key, el] of Object.entries(CHECK_FIELDS)) {
      if (force || !isBusy(key, el)) el.checked = key === "blockVideos" ? s[key] !== false : Boolean(s[key]);
    }
    if (force || !isBusy("thumbnailPatterns", thumbnailPatternsEl)) {
      thumbnailPatternsEl.value = (s.thumbnailPatterns || []).join("\n");
    }
  }

  function readNumber(el) {
    const raw = el.value.trim();
    if (raw === "" || !el.checkValidity()) return null;
    const value = Number(raw);
    return Number.isFinite(value) ? Math.round(value) : null;
  }

  function readPatterns() {
    return thumbnailPatternsEl.value
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);
  }

  function sameList(a, b) {
    return a.length === b.length && a.every((item, i) => item === b[i]);
  }

  // Without the stored settings every field would be empty, and saving would turn the limit
  // into 0, so the form is hidden and inert until they load.
  function setControlsEnabled(enabled) {
    document.querySelectorAll(".page input, .page textarea, .page button").forEach((el) => {
      el.disabled = !enabled;
    });
    document.querySelectorAll(".section, .autosave-note").forEach((el) => {
      el.hidden = !enabled;
    });
    loadErrorEl.hidden = enabled;
    loadErrorEl.textContent = enabled ? "" : t("toastLoadFailed");
  }

  async function loadOptions() {
    const status = await send({ type: "GET_STATUS" });
    if (!status || !status.settings) {
      loaded = false;
      setControlsEnabled(false);
      hideToast();
      return false;
    }
    if (!loaded) setControlsEnabled(true);

    saved = status.settings;
    renderFields(saved, true);
    whitelistedHosts = Array.isArray(saved.whitelistedHosts) ? saved.whitelistedHosts.slice() : [];
    renderHostList();
    renderStats(status.cacheStats, status.fallbackUrlCount);
    loaded = true;
    return true;
  }

  async function addHostFromInput() {
    const host = sanitizeHost(newHostInput.value);
    if (!host) {
      showToast(t("toastInvalidHost"), null, true);
      newHostInput.focus();
      return;
    }
    newHostInput.value = "";
    if (!whitelistedHosts.includes(host)) {
      whitelistedHosts.push(host);
      renderHostList();
      await persistWhitelistNow();
    }
  }

  function resetClearButton() {
    clearTimeout(clearConfirmTimer);
    clearConfirmTimer = 0;
    clearCacheBtn.classList.remove("is-confirming");
    clearCacheBtn.textContent = t("optionsClearCache");
  }

  function stopTyping(el) {
    clearTimeout(typingTimers.get(el));
    typingTimers.delete(el);
  }

  function saveNumber(key, el) {
    stopTyping(el);
    if (!loaded) return;
    const value = readNumber(el);
    if (value === null || value === saved[key]) return;
    queueSave({ [key]: value });
  }

  function savePatterns() {
    stopTyping(thumbnailPatternsEl);
    if (!loaded) return;
    const patterns = readPatterns();
    if (sameList(patterns, saved.thumbnailPatterns || [])) return;
    queueSave({ thumbnailPatterns: patterns });
  }

  for (const [key, el] of Object.entries(NUMBER_FIELDS)) {
    // While typing, save after a short pause; a half-typed or empty value is never saved.
    el.addEventListener("input", () => {
      stopTyping(el);
      typingTimers.set(el, setTimeout(() => saveNumber(key, el), TYPING_DELAY_MS));
    });
    el.addEventListener("change", () => saveNumber(key, el));
    // Leaving the box with nothing valid in it puts the saved value back.
    el.addEventListener("blur", () => {
      if (loaded && saved && readNumber(el) === null) {
        stopTyping(el);
        el.value = String(saved[key]);
      }
    });
  }

  for (const [key, el] of Object.entries(CHECK_FIELDS)) {
    el.addEventListener("change", () => {
      if (loaded) queueSave({ [key]: el.checked });
    });
  }

  thumbnailPatternsEl.addEventListener("input", () => {
    stopTyping(thumbnailPatternsEl);
    typingTimers.set(thumbnailPatternsEl, setTimeout(savePatterns, TYPING_DELAY_MS));
  });
  thumbnailPatternsEl.addEventListener("change", savePatterns);

  addHostBtn.addEventListener("click", () => {
    addHostFromInput();
  });

  newHostInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      addHostFromInput();
    }
  });

  function setPatterns(patterns, after) {
    stopTyping(thumbnailPatternsEl);
    thumbnailPatternsEl.value = patterns.join("\n");
    queueSave({ thumbnailPatterns: patterns.slice() }, (ok) => {
      if (!ok) showToast(t("toastSaveFailed"), null, true);
      else after();
    });
  }

  resetPatternsBtn.addEventListener("click", () => {
    if (!loaded) return;
    const before = readPatterns();
    if (sameList(before, DEFAULT_THUMBNAIL_PATTERNS)) {
      showToast(t("toastPatternsAlreadyDefault"));
      return;
    }
    setPatterns(DEFAULT_THUMBNAIL_PATTERNS, () =>
      showToast(t("toastPatternsReset"), {
        label: t("optionsUndo"),
        run: () => setPatterns(before, () => showToast(t("toastSaved")))
      })
    );
  });

  clearCacheBtn.addEventListener("click", async () => {
    // Kept files cost data to download again, so the first click only asks.
    if (!clearConfirmTimer) {
      clearCacheBtn.classList.add("is-confirming");
      clearCacheBtn.textContent = t("confirmClear", [formatBytes(cacheBytes)]);
      clearConfirmTimer = setTimeout(resetClearButton, 4000);
      return;
    }
    resetClearButton();
    const res = await send({ type: "CLEAR_CACHE" });
    if (!res || !res.ok) {
      showToast(t("toastSaveFailed"), null, true);
      return;
    }
    const status = await send({ type: "GET_STATUS" });
    renderStats(res.cacheStats, status ? status.fallbackUrlCount : undefined);
    showToast(t("toastCacheCleared"));
  });

  clearFallbackBtn.addEventListener("click", async () => {
    const res = await send({ type: "CLEAR_FALLBACK_URLS" });
    if (!res || !res.ok) {
      showToast(t("toastSaveFailed"), null, true);
      return;
    }
    const status = await send({ type: "GET_STATUS" });
    renderStats(status ? status.cacheStats : null, 0);
    showToast(t("toastFallbackCleared"));
  });

  // Keep in sync with changes made from the popup (or another settings tab). A box the user
  // is typing in is left alone, and so is anything still waiting to be saved.
  if (browser.storage && browser.storage.onChanged) {
    browser.storage.onChanged.addListener((changes, area) => {
      if (area !== "local" || !changes[SETTINGS_KEY] || !changes[SETTINGS_KEY].newValue) return;
      if (!loaded || saving) return;
      const next = normalizeSettings(changes[SETTINGS_KEY].newValue);
      saved = next;
      whitelistedHosts = normalizeHosts(next.whitelistedHosts);
      renderHostList();
      renderFields(next, false);
    });
  }

  loadOptions();
})();
