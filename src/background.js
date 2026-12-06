(function () {
  "use strict";

  const {
    SETTINGS_KEY,
    ALLOWED_URLS_KEY,
    DEFAULT_SETTINGS,
    normalizeSettings,
    extractHostname,
    isHostWhitelisted
  } = globalThis.CTLSettings;

  const {
    resolvePageHost,
    decideOnBeforeRequest,
    decideOnHeadersReceived
  } = globalThis.CTLFilter;

  const DB_NAME = "ClickToLoadImageCache";
  const STORE_NAME = "images";
  const DB_VERSION = 1;
  const MAX_FALLBACK_URLS = 2000;
  const MAX_BLOCKED_PER_TAB = 500;

  let settings = normalizeSettings(DEFAULT_SETTINGS);
  let cachedUrls = new Set();
  let cacheStats = { count: 0, totalBytes: 0 };
  let allowedFallbackUrls = new Set();
  const tabAllowedUrls = new Map(); // tabId -> Set<string>
  const blockedByTab = new Map(); // tabId -> Map<string, { reason, sizeBytes, contentType, ts }>
  const tabHostMap = new Map(); // tabId -> hostname
  const pendingFetchReferrers = new Map(); // url -> { referrer, count }

  let dbPromise = null;

  function openDB() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = (e) => {
        const db = e.target.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          const store = db.createObjectStore(STORE_NAME, { keyPath: "url" });
          store.createIndex("lastAccessed", "lastAccessed", { unique: false });
        }
      };
      req.onsuccess = () => {
        const db = req.result;
        db.onclose = () => {
          dbPromise = null;
        };
        resolve(db);
      };
      req.onerror = () => {
        dbPromise = null;
        reject(req.error);
      };
    });
    return dbPromise;
  }

  async function syncCacheMetadataFromDB() {
    try {
      const db = await openDB();
      const nextSet = new Set();
      let count = 0;
      let totalBytes = 0;

      await new Promise((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, "readonly");
        const store = tx.objectStore(STORE_NAME);
        const cursorReq = store.openCursor();

        cursorReq.onsuccess = (e) => {
          const cursor = e.target.result;
          if (cursor) {
            const rec = cursor.value;
            nextSet.add(rec.url);
            count++;
            totalBytes += Number(rec.size || (rec.blob ? rec.blob.size : 0)) || 0;
            cursor.continue();
          } else {
            resolve();
          }
        };
        cursorReq.onerror = () => reject(cursorReq.error);
      });

      cachedUrls = nextSet;
      cacheStats = { count, totalBytes };
    } catch (_) {
      // Keep current in-memory metadata if IndexedDB fails transiently.
    }
  }

  async function getCachedImage(url) {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, "readwrite");
      const store = tx.objectStore(STORE_NAME);
      const req = store.get(url);

      req.onsuccess = () => {
        const record = req.result;
        if (record && record.blob) {
          record.lastAccessed = Date.now();
          store.put(record);
          resolve({
            blob: record.blob,
            size: Number(record.size || record.blob.size) || 0,
            contentType: record.contentType || record.blob.type || ""
          });
        } else {
          cachedUrls.delete(url);
          resolve(null);
        }
      };
      req.onerror = () => reject(req.error);
    });
  }

  async function saveImageToCache(url, blob, contentType) {
    const db = await openDB();
    const size = Number(blob.size) || 0;

    await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, "readwrite");
      const store = tx.objectStore(STORE_NAME);
      store.put({
        url,
        blob,
        size,
        contentType: contentType || blob.type || "",
        lastAccessed: Date.now()
      });
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });

    cachedUrls.add(url);
    await pruneCacheIfNeeded(db);
    await syncCacheMetadataFromDB();
  }

  async function pruneCacheIfNeeded(db) {
    const targetDb = db || (await openDB());
    const maxItems = settings.cacheMaxItems;
    const maxBytes = settings.cacheMaxMB * 1024 * 1024;

    await new Promise((resolve, reject) => {
      const tx = targetDb.transaction(STORE_NAME, "readwrite");
      const store = tx.objectStore(STORE_NAME);
      const index = store.index("lastAccessed");
      const entries = [];

      // Collect keys + sizes ordered oldest-first by lastAccessed.
      const cursorReq = index.openCursor();
      cursorReq.onsuccess = (e) => {
        const cursor = e.target.result;
        if (cursor) {
          const rec = cursor.value;
          entries.push({
            url: rec.url,
            size: Number(rec.size || (rec.blob ? rec.blob.size : 0)) || 0
          });
          cursor.continue();
        } else {
          let totalCount = entries.length;
          let totalBytes = entries.reduce((sum, item) => sum + item.size, 0);

          for (const item of entries) {
            if (totalCount <= maxItems && totalBytes <= maxBytes) break;
            store.delete(item.url);
            cachedUrls.delete(item.url);
            totalCount--;
            totalBytes -= item.size;
          }
        }
      };

      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  async function clearCache() {
    const db = await openDB();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, "readwrite");
      tx.objectStore(STORE_NAME).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    cachedUrls.clear();
    cacheStats = { count: 0, totalBytes: 0 };
    return cacheStats;
  }

  function recordBlockedRequest(tabId, url, meta) {
    if (typeof tabId !== "number" || tabId < 0) return;
    let map = blockedByTab.get(tabId);
    if (!map) {
      map = new Map();
      blockedByTab.set(tabId, map);
    }
    if (map.size >= MAX_BLOCKED_PER_TAB && !map.has(url)) {
      const oldestKey = map.keys().next().value;
      if (oldestKey) map.delete(oldestKey);
    }
    map.set(url, {
      reason: meta.reason,
      sizeBytes: meta.sizeBytes ?? null,
      contentType: meta.contentType || "",
      ts: Date.now()
    });
    updateTabBadge(tabId);
  }

  function updateTabBadge(tabId) {
    if (typeof tabId !== "number" || tabId < 0) return;
    if (!browser.browserAction || !browser.browserAction.setBadgeText) return;
    try {
      const map = blockedByTab.get(tabId);
      const count = map ? map.size : 0;
      const text = settings.enabled && count > 0 ? (count > 99 ? "99+" : String(count)) : "";
      const maybePromise = browser.browserAction.setBadgeText({ tabId, text });
      if (maybePromise && typeof maybePromise.catch === "function") {
        maybePromise.catch(() => {});
      }
      if (text && browser.browserAction.setBadgeBackgroundColor) {
        const bgPromise = browser.browserAction.setBadgeBackgroundColor({
          tabId,
          color: "#2563eb"
        });
        if (bgPromise && typeof bgPromise.catch === "function") {
          bgPromise.catch(() => {});
        }
      }
    } catch (_) {
      // Android Firefox may not implement badge APIs; ignore safely.
    }
  }

  function getTabHost(details) {
    if (typeof details.tabId === "number" && details.tabId >= 0) {
      const known = tabHostMap.get(details.tabId);
      if (known) return known;
    }
    return resolvePageHost(details);
  }

  async function persistFallbackUrls() {
    const arr = Array.from(allowedFallbackUrls);
    const trimmed = arr.length > MAX_FALLBACK_URLS ? arr.slice(arr.length - MAX_FALLBACK_URLS) : arr;
    allowedFallbackUrls = new Set(trimmed);
    await browser.storage.local.set({ [ALLOWED_URLS_KEY]: trimmed });
  }

  async function initState() {
    const stored = await browser.storage.local.get([SETTINGS_KEY, ALLOWED_URLS_KEY]);
    if (stored[SETTINGS_KEY]) {
      settings = normalizeSettings(stored[SETTINGS_KEY]);
    }
    if (Array.isArray(stored[ALLOWED_URLS_KEY])) {
      allowedFallbackUrls = new Set(stored[ALLOWED_URLS_KEY]);
    }

    try {
      const tabs = await browser.tabs.query({});
      for (const tab of tabs) {
        if (typeof tab.id === "number" && tab.url) {
          const host = extractHostname(tab.url);
          if (host) tabHostMap.set(tab.id, host);
        }
      }
    } catch (_) {}

    await syncCacheMetadataFromDB();
  }

  initState();

  browser.storage.onChanged.addListener((changes, area) => {
    if (area !== "local") return;
    if (changes[SETTINGS_KEY] && changes[SETTINGS_KEY].newValue) {
      settings = normalizeSettings(changes[SETTINGS_KEY].newValue);
    }
  });

  // Track active tab hostnames & clean up per-tab maps.
  browser.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
    const url = changeInfo.url || (tab && tab.url);
    if (url) {
      const host = extractHostname(url);
      if (host) tabHostMap.set(tabId, host);
    }
    if (changeInfo.status === "loading" && changeInfo.url) {
      blockedByTab.delete(tabId);
      tabAllowedUrls.delete(tabId);
      updateTabBadge(tabId);
    }
  });

  browser.tabs.onRemoved.addListener((tabId) => {
    blockedByTab.delete(tabId);
    tabAllowedUrls.delete(tabId);
    tabHostMap.delete(tabId);
  });

  // Track top-level navigation early (before image requests start).
  browser.webRequest.onBeforeRequest.addListener(
    (details) => {
      if (details.tabId >= 0) {
        const host = extractHostname(details.url);
        if (host) tabHostMap.set(details.tabId, host);
        blockedByTab.delete(details.tabId);
        tabAllowedUrls.delete(details.tabId);
        updateTabBadge(details.tabId);
      }
    },
    { urls: ["<all_urls>"], types: ["main_frame"] }
  );

  // Inject original page Referer for our own background fetch() requests (hotlink protection).
  browser.webRequest.onBeforeSendHeaders.addListener(
    (details) => {
      if (details.tabId !== -1) return {};
      const entry = pendingFetchReferrers.get(details.url);
      if (!entry || !entry.referrer) return {};

      const headers = (details.requestHeaders || []).filter(
        (h) => h.name.toLowerCase() !== "referer"
      );
      headers.push({ name: "Referer", value: entry.referrer });
      return { requestHeaders: headers };
    },
    { urls: ["<all_urls>"] },
    ["blocking", "requestHeaders"]
  );

  // Stage 1: onBeforeRequest — instant cancel for cached images or block-all mode (0 bytes).
  browser.webRequest.onBeforeRequest.addListener(
    (details) => {
      if (details.tabId === -1) return { cancel: false };
      if (details.originUrl && details.originUrl.startsWith("moz-extension://")) {
        return { cancel: false };
      }

      const pageHost = getTabHost(details);
      const decision = decideOnBeforeRequest({
        url: details.url,
        pageHost,
        settings,
        cachedUrls,
        allowedFallbackUrls,
        tabAllowedUrls: tabAllowedUrls.get(details.tabId)
      });

      if (decision.action === "cancel") {
        recordBlockedRequest(details.tabId, details.url, {
          reason: decision.reason,
          sizeBytes: null,
          contentType: ""
        });
        return { cancel: true };
      }

      return { cancel: false };
    },
    { urls: ["<all_urls>"], types: ["image"] },
    ["blocking"]
  );

  // Stage 2: onHeadersReceived — inspect Content-Length before body download to allow thumbnails
  // and cancel large images.
  browser.webRequest.onHeadersReceived.addListener(
    (details) => {
      if (details.tabId === -1) return { cancel: false };
      if (details.originUrl && details.originUrl.startsWith("moz-extension://")) {
        return { cancel: false };
      }

      const pageHost = getTabHost(details);
      const decision = decideOnHeadersReceived({
        url: details.url,
        pageHost,
        statusCode: details.statusCode,
        responseHeaders: details.responseHeaders,
        settings,
        allowedFallbackUrls,
        tabAllowedUrls: tabAllowedUrls.get(details.tabId)
      });

      if (decision.action === "cancel") {
        recordBlockedRequest(details.tabId, details.url, {
          reason: decision.reason,
          sizeBytes: decision.sizeBytes,
          contentType: decision.contentType
        });
        return { cancel: true };
      }

      return { cancel: false };
    },
    { urls: ["<all_urls>"], types: ["image"] },
    ["blocking", "responseHeaders"]
  );

  async function fetchAndCacheImage(url, referrer) {
    const cached = await getCachedImage(url);
    if (cached && cached.blob) {
      return {
        ok: true,
        blob: cached.blob,
        size: cached.size,
        contentType: cached.contentType,
        fromCache: true
      };
    }

    const existingRef = pendingFetchReferrers.get(url);
    if (existingRef) {
      existingRef.count++;
    } else if (referrer) {
      pendingFetchReferrers.set(url, { referrer, count: 1 });
    }

    try {
      const response = await fetch(url, {
        credentials: "include",
        cache: "default"
      });

      if (!response.ok) {
        return {
          ok: false,
          error: `HTTP ${response.status}`,
          fallbackSuggested: true
        };
      }

      const contentType = (response.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
      if (contentType.startsWith("text/html")) {
        return {
          ok: false,
          error: "Received HTML instead of image",
          fallbackSuggested: true
        };
      }

      const blob = await response.blob();
      if (!blob || blob.size === 0) {
        return {
          ok: false,
          error: "Empty image response",
          fallbackSuggested: true
        };
      }

      await saveImageToCache(url, blob, contentType || blob.type);
      return {
        ok: true,
        blob,
        size: blob.size,
        contentType: contentType || blob.type,
        fromCache: false
      };
    } catch (err) {
      return {
        ok: false,
        error: err && err.message ? err.message : "Fetch failed",
        fallbackSuggested: true
      };
    } finally {
      const refEntry = pendingFetchReferrers.get(url);
      if (refEntry) {
        refEntry.count--;
        if (refEntry.count <= 0) {
          pendingFetchReferrers.delete(url);
        }
      }
    }
  }

  browser.runtime.onMessage.addListener((message, sender) => {
    if (!message || typeof message.type !== "string") return undefined;

    const tabId = sender && sender.tab ? sender.tab.id : -1;

    switch (message.type) {
      case "GET_PAGE_STATE": {
        const senderUrl = (sender && sender.tab && sender.tab.url) || (sender && sender.url) || "";
        const host = extractHostname(senderUrl);
        const whitelisted = isHostWhitelisted(host, settings.whitelistedHosts);
        return Promise.resolve({
          enabled: settings.enabled && !whitelisted,
          globalEnabled: settings.enabled,
          whitelisted,
          host,
          maxAllowedSizeKB: settings.maxAllowedSizeKB
        });
      }

      case "CHECK_BLOCKED": {
        return (async () => {
          const candidates = [];
          if (message.url) candidates.push(message.url);
          if (Array.isArray(message.candidateUrls)) {
            for (const u of message.candidateUrls) {
              if (u && !candidates.includes(u)) candidates.push(u);
            }
          }

          // 1. Check IndexedDB cache first for any candidate URL.
          for (const candidate of candidates) {
            if (cachedUrls.has(candidate)) {
              const cached = await getCachedImage(candidate);
              if (cached && cached.blob) {
                return {
                  blocked: true,
                  reason: "cached",
                  url: candidate,
                  blob: cached.blob,
                  sizeBytes: cached.size
                };
              }
            }
          }

          // 2. Check whether webRequest blocked one of the candidate URLs on this tab.
          const tabMap = tabId >= 0 ? blockedByTab.get(tabId) : null;
          if (tabMap) {
            for (const candidate of candidates) {
              const meta = tabMap.get(candidate);
              if (meta) {
                return {
                  blocked: true,
                  reason: meta.reason,
                  url: candidate,
                  sizeBytes: meta.sizeBytes,
                  contentType: meta.contentType
                };
              }
            }
          }

          return { blocked: false };
        })();
      }

      case "FETCH_AND_CACHE_IMAGE": {
        if (!message.url) return Promise.resolve({ ok: false, error: "Missing URL" });
        return fetchAndCacheImage(message.url, message.referrer || (sender && sender.url) || "").then(
          (res) => {
            if (res && res.ok && tabId >= 0) {
              const tabMap = blockedByTab.get(tabId);
              if (tabMap && tabMap.delete(message.url)) {
                updateTabBadge(tabId);
              }
            }
            return res;
          }
        );
      }

      case "ALLOW_IMAGE_FALLBACK": {
        return (async () => {
          const urls = Array.isArray(message.urls) ? message.urls.filter(Boolean) : [];
          if (urls.length === 0) return { ok: true };

          if (tabId >= 0) {
            const tabMap = blockedByTab.get(tabId);
            if (tabMap) {
              let removed = false;
              for (const u of urls) {
                if (tabMap.delete(u)) removed = true;
              }
              if (removed) updateTabBadge(tabId);
            }
          }

          if (message.temporary && tabId >= 0) {
            let set = tabAllowedUrls.get(tabId);
            if (!set) {
              set = new Set();
              tabAllowedUrls.set(tabId, set);
            }
            for (const u of urls) set.add(u);
            return { ok: true };
          }

          let changed = false;
          for (const u of urls) {
            if (!allowedFallbackUrls.has(u)) {
              allowedFallbackUrls.add(u);
              changed = true;
            }
          }
          if (changed) {
            await persistFallbackUrls();
          }
          return { ok: true };
        })();
      }

      case "GET_STATUS": {
        return (async () => {
          const targetTabId = typeof message.tabId === "number" ? message.tabId : -1;
          const tabHost =
            message.tabHost ||
            (targetTabId >= 0 ? tabHostMap.get(targetTabId) || "" : "");
          const tabMap = targetTabId >= 0 ? blockedByTab.get(targetTabId) : null;
          return {
            settings,
            cacheStats,
            fallbackUrlCount: allowedFallbackUrls.size,
            tabHost,
            tabWhitelisted: isHostWhitelisted(tabHost, settings.whitelistedHosts),
            tabBlockedCount: tabMap ? tabMap.size : 0
          };
        })();
      }

      case "UPDATE_SETTINGS": {
        return (async () => {
          settings = normalizeSettings({ ...settings, ...(message.patch || {}) });
          await browser.storage.local.set({ [SETTINGS_KEY]: settings });
          await pruneCacheIfNeeded();
          await syncCacheMetadataFromDB();
          return { ok: true, settings, cacheStats };
        })();
      }

      case "TOGGLE_HOST_WHITELIST": {
        return (async () => {
          const host = extractHostname("https://" + (message.host || "")) || (message.host || "").toLowerCase();
          if (!host) return { ok: false, error: "Invalid host" };
          const list = settings.whitelistedHosts.slice();
          const idx = list.indexOf(host);
          let whitelisted;
          if (idx >= 0) {
            list.splice(idx, 1);
            whitelisted = false;
          } else {
            list.push(host);
            whitelisted = true;
          }
          settings = normalizeSettings({ ...settings, whitelistedHosts: list });
          await browser.storage.local.set({ [SETTINGS_KEY]: settings });
          return { ok: true, whitelisted, settings };
        })();
      }

      case "CLEAR_CACHE": {
        return clearCache().then((stats) => ({ ok: true, cacheStats: stats }));
      }

      case "CLEAR_FALLBACK_URLS": {
        return (async () => {
          allowedFallbackUrls.clear();
          await browser.storage.local.remove(ALLOWED_URLS_KEY);
          return { ok: true, fallbackUrlCount: 0 };
        })();
      }

      default:
        return undefined;
    }
  });
})();
