(function () {
  "use strict";

  const {
    SETTINGS_KEY,
    ALLOWED_URLS_KEY,
    DEFAULT_SETTINGS,
    sanitizeHost,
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
  const MAX_TRACKED_REQUESTS = 2000;
  const IMAGE_RESOURCE_TYPES = ["image", "imageset"];
  const EXT_ORIGIN_PREFIX = browser.runtime.getURL("");

  let settings = normalizeSettings(DEFAULT_SETTINGS);
  let cachedUrls = new Set();
  let cacheStats = { count: 0, totalBytes: 0 };
  let allowedFallbackUrls = new Set();

  const tabAllowedUrls = new Map(); // tabId -> Set<string>
  const blockedByTab = new Map(); // tabId -> Map<string, BlockedEntry>
  const tabHostMap = new Map(); // tabId -> hostname
  const initialUrlByRequestId = new Map(); // requestId -> initialUrl
  const pendingFetchReferrers = new Map(); // url -> { referrer, count }
  const redirectFetchReferrers = new Map(); // requestId -> referrer
  const inFlightCachedFetches = new Map(); // url -> Promise<FetchResult>

  let referrerListenerAttached = false;
  let dbPromise = null;
  let initCompleted = false;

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

  async function getCachedImage(url, options) {
    const touch = !options || options.touch !== false;
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, touch ? "readwrite" : "readonly");
      const store = tx.objectStore(STORE_NAME);
      const req = store.get(url);

      req.onsuccess = () => {
        const record = req.result;
        if (record && record.blob) {
          if (touch) {
            record.lastAccessed = Date.now();
            store.put(record);
          }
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
    let existed = false;
    let previousSize = 0;

    await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, "readwrite");
      const store = tx.objectStore(STORE_NAME);
      const getReq = store.get(url);

      getReq.onsuccess = () => {
        const prev = getReq.result;
        if (prev) {
          existed = true;
          previousSize = Number(prev.size || (prev.blob ? prev.blob.size : 0)) || 0;
        }
        store.put({
          url,
          blob,
          size,
          contentType: contentType || blob.type || "",
          lastAccessed: Date.now()
        });
      };

      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });

    cachedUrls.add(url);
    cacheStats = {
      count: cacheStats.count + (existed ? 0 : 1),
      totalBytes: Math.max(0, cacheStats.totalBytes - previousSize + size)
    };

    const maxBytes = settings.cacheMaxMB * 1024 * 1024;
    if (cacheStats.count > settings.cacheMaxItems || cacheStats.totalBytes > maxBytes) {
      await pruneCacheIfNeeded(db);
    }
  }

  async function pruneCacheIfNeeded(db) {
    const targetDb = db || (await openDB());
    const maxItems = settings.cacheMaxItems;
    const maxBytes = settings.cacheMaxMB * 1024 * 1024;

    if (cacheStats.count <= maxItems && cacheStats.totalBytes <= maxBytes) {
      return;
    }

    let nextCount = cacheStats.count;
    let nextBytes = cacheStats.totalBytes;

    await new Promise((resolve, reject) => {
      const tx = targetDb.transaction(STORE_NAME, "readwrite");
      const store = tx.objectStore(STORE_NAME);
      const index = store.index("lastAccessed");
      const entries = [];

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

          nextCount = totalCount;
          nextBytes = Math.max(0, totalBytes);
        }
      };

      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });

    cacheStats = { count: nextCount, totalBytes: nextBytes };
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

  function countPrimaryBlocked(map) {
    if (!map || map.size === 0) return 0;
    let count = 0;
    for (const entry of map.values()) {
      if (!entry.isAlias) count++;
    }
    return count;
  }

  function removeBlockedUrlFromTab(tabId, url) {
    if (typeof tabId !== "number" || tabId < 0 || !url) return false;
    const map = blockedByTab.get(tabId);
    if (!map) return false;

    const entry = map.get(url);
    if (!entry) return false;

    map.delete(url);
    if (entry.aliasUrl) {
      map.delete(entry.aliasUrl);
    }
    if (entry.primaryUrl) {
      const primary = map.get(entry.primaryUrl);
      if (primary && primary.aliasUrl === url) {
        map.delete(entry.primaryUrl);
      }
    }
    return true;
  }

  function expandWithRedirectAliases(tabId, urls) {
    const out = [];
    const seen = new Set();
    const add = (u) => {
      if (u && !seen.has(u)) {
        seen.add(u);
        out.push(u);
      }
    };

    const map = typeof tabId === "number" && tabId >= 0 ? blockedByTab.get(tabId) : null;
    for (const u of urls) {
      add(u);
      if (map) {
        const entry = map.get(u);
        if (entry) {
          if (entry.aliasUrl) add(entry.aliasUrl);
          if (entry.primaryUrl) add(entry.primaryUrl);
        }
      }
    }
    return out;
  }

  function recordBlockedRequest(tabId, url, meta, initialUrl) {
    if (typeof tabId !== "number" || tabId < 0) return;
    let map = blockedByTab.get(tabId);
    if (!map) {
      map = new Map();
      blockedByTab.set(tabId, map);
    }

    const primaryUrl = initialUrl || url;
    const hasRedirectAlias = Boolean(primaryUrl && primaryUrl !== url);

    if (map.size >= MAX_BLOCKED_PER_TAB && !map.has(primaryUrl)) {
      const oldestKey = map.keys().next().value;
      if (oldestKey) removeBlockedUrlFromTab(tabId, oldestKey);
    }

    const ts = Date.now();
    map.set(primaryUrl, {
      reason: meta.reason,
      sizeBytes: meta.sizeBytes ?? null,
      contentType: meta.contentType || "",
      ts,
      aliasUrl: hasRedirectAlias ? url : null,
      isAlias: false
    });

    if (hasRedirectAlias) {
      map.set(url, {
        reason: meta.reason,
        sizeBytes: meta.sizeBytes ?? null,
        contentType: meta.contentType || "",
        ts,
        primaryUrl,
        isAlias: true
      });
    }

    updateTabBadge(tabId);
  }

  function updateTabBadge(tabId) {
    if (typeof tabId !== "number" || tabId < 0) return;
    if (!browser.browserAction || !browser.browserAction.setBadgeText) return;
    try {
      const host = tabHostMap.get(tabId) || "";
      const whitelisted = isHostWhitelisted(host, settings.whitelistedHosts);
      const map = blockedByTab.get(tabId);
      const count = countPrimaryBlocked(map);
      const activeOnTab = settings.enabled && !whitelisted;
      const text = activeOnTab && count > 0 ? (count > 99 ? "99+" : String(count)) : "";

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

  function refreshAllTrackedBadges() {
    const tabIds = new Set([...blockedByTab.keys(), ...tabHostMap.keys()]);
    for (const tabId of tabIds) {
      updateTabBadge(tabId);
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
    const trimmed =
      arr.length > MAX_FALLBACK_URLS ? arr.slice(arr.length - MAX_FALLBACK_URLS) : arr;
    allowedFallbackUrls = new Set(trimmed);
    await browser.storage.local.set({ [ALLOWED_URLS_KEY]: trimmed });
  }

  async function initState() {
    try {
      const stored = await browser.storage.local.get([SETTINGS_KEY, ALLOWED_URLS_KEY]);
      if (stored[SETTINGS_KEY]) {
        settings = normalizeSettings(stored[SETTINGS_KEY]);
      }
      if (Array.isArray(stored[ALLOWED_URLS_KEY])) {
        allowedFallbackUrls = new Set(stored[ALLOWED_URLS_KEY]);
      }
    } catch (_) {}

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

  const initPromise = initState().finally(() => {
    initCompleted = true;
  });

  browser.storage.onChanged.addListener((changes, area) => {
    if (area !== "local") return;
    if (changes[SETTINGS_KEY] && changes[SETTINGS_KEY].newValue) {
      settings = normalizeSettings(changes[SETTINGS_KEY].newValue);
      refreshAllTrackedBadges();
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

  // On-demand Referer injection for our own background fetch() requests (0 idle overhead).
  function onBeforeSendHeadersForFetch(details) {
    if (details.tabId !== -1) return {};
    if (details.originUrl && !details.originUrl.startsWith(EXT_ORIGIN_PREFIX)) {
      return {};
    }

    const entry = pendingFetchReferrers.get(details.url);
    const referrer =
      (entry && entry.referrer) || redirectFetchReferrers.get(details.requestId) || "";
    if (!referrer) return {};

    redirectFetchReferrers.set(details.requestId, referrer);
    const headers = (details.requestHeaders || []).filter(
      (h) => h.name.toLowerCase() !== "referer"
    );
    headers.push({ name: "Referer", value: referrer });
    return { requestHeaders: headers };
  }

  function clearRedirectReferrer(details) {
    if (details && details.requestId) {
      redirectFetchReferrers.delete(details.requestId);
    }
  }

  function ensureReferrerListener() {
    if (referrerListenerAttached) return;
    referrerListenerAttached = true;
    browser.webRequest.onBeforeSendHeaders.addListener(
      onBeforeSendHeadersForFetch,
      { urls: ["<all_urls>"] },
      ["blocking", "requestHeaders"]
    );
    browser.webRequest.onCompleted.addListener(clearRedirectReferrer, { urls: ["<all_urls>"] });
    browser.webRequest.onErrorOccurred.addListener(clearRedirectReferrer, {
      urls: ["<all_urls>"]
    });
  }

  function releaseReferrerListenerIfIdle() {
    if (!referrerListenerAttached || pendingFetchReferrers.size > 0) return;
    referrerListenerAttached = false;
    redirectFetchReferrers.clear();
    browser.webRequest.onBeforeSendHeaders.removeListener(onBeforeSendHeadersForFetch);
    browser.webRequest.onCompleted.removeListener(clearRedirectReferrer);
    browser.webRequest.onErrorOccurred.removeListener(clearRedirectReferrer);
  }

  function trackRequestInitialUrl(details) {
    if (!details || !details.requestId || !details.url) return details ? details.url : "";
    let initial = initialUrlByRequestId.get(details.requestId);
    if (!initial) {
      if (initialUrlByRequestId.size >= MAX_TRACKED_REQUESTS) {
        const oldest = initialUrlByRequestId.keys().next().value;
        if (oldest !== undefined) initialUrlByRequestId.delete(oldest);
      }
      initial = details.url;
      initialUrlByRequestId.set(details.requestId, initial);
    }
    return initial;
  }

  function cleanupTrackedRequest(details) {
    if (details && details.requestId) {
      initialUrlByRequestId.delete(details.requestId);
    }
  }

  browser.webRequest.onCompleted.addListener(cleanupTrackedRequest, {
    urls: ["<all_urls>"],
    types: IMAGE_RESOURCE_TYPES
  });

  browser.webRequest.onErrorOccurred.addListener(cleanupTrackedRequest, {
    urls: ["<all_urls>"],
    types: IMAGE_RESOURCE_TYPES
  });

  function evaluateBeforeRequest(details) {
    if (details.tabId === -1) return { cancel: false };
    if (details.originUrl && details.originUrl.startsWith(EXT_ORIGIN_PREFIX)) {
      return { cancel: false };
    }

    const initialUrl = trackRequestInitialUrl(details);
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
      initialUrlByRequestId.delete(details.requestId);
      recordBlockedRequest(
        details.tabId,
        details.url,
        {
          reason: decision.reason,
          sizeBytes: null,
          contentType: ""
        },
        initialUrl
      );
      return { cancel: true };
    }

    return { cancel: false };
  }

  function evaluateHeadersReceived(details) {
    if (details.tabId === -1) return { cancel: false };
    if (details.originUrl && details.originUrl.startsWith(EXT_ORIGIN_PREFIX)) {
      return { cancel: false };
    }

    const initialUrl = trackRequestInitialUrl(details);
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
      initialUrlByRequestId.delete(details.requestId);
      recordBlockedRequest(
        details.tabId,
        details.url,
        {
          reason: decision.reason,
          sizeBytes: decision.sizeBytes,
          contentType: decision.contentType
        },
        initialUrl
      );
      return { cancel: true };
    }

    return { cancel: false };
  }

  // Stage 1: onBeforeRequest — instant cancel for cached images or block-all mode (0 bytes).
  browser.webRequest.onBeforeRequest.addListener(
    (details) => {
      if (!initCompleted) {
        return initPromise.then(() => evaluateBeforeRequest(details));
      }
      return evaluateBeforeRequest(details);
    },
    { urls: ["<all_urls>"], types: IMAGE_RESOURCE_TYPES },
    ["blocking"]
  );

  // Stage 2: onHeadersReceived — inspect Content-Length before body download.
  browser.webRequest.onHeadersReceived.addListener(
    (details) => {
      if (!initCompleted) {
        return initPromise.then(() => evaluateHeadersReceived(details));
      }
      return evaluateHeadersReceived(details);
    },
    { urls: ["<all_urls>"], types: IMAGE_RESOURCE_TYPES },
    ["blocking", "responseHeaders"]
  );

  async function performNetworkFetch(url, referrer) {
    const existingRef = pendingFetchReferrers.get(url);
    if (existingRef) {
      existingRef.count++;
    } else if (referrer) {
      pendingFetchReferrers.set(url, { referrer, count: 1 });
      ensureReferrerListener();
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

      const contentType = (response.headers.get("content-type") || "")
        .split(";")[0]
        .trim()
        .toLowerCase();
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
      releaseReferrerListenerIfIdle();
    }
  }

  async function fetchAndCacheImage(url, referrer, options) {
    const isIncognito = Boolean(options && options.incognito);
    const cached = await getCachedImage(url, { touch: !isIncognito });
    if (cached && cached.blob) {
      return {
        ok: true,
        blob: cached.blob,
        size: cached.size,
        contentType: cached.contentType,
        fromCache: true
      };
    }

    // Never persist private browsing images to permanent IndexedDB storage.
    if (isIncognito) {
      return performNetworkFetch(url, referrer);
    }

    const inflight = inFlightCachedFetches.get(url);
    if (inflight) return inflight;

    const task = (async () => {
      const res = await performNetworkFetch(url, referrer);
      if (res && res.ok && res.blob) {
        try {
          await saveImageToCache(url, res.blob, res.contentType);
        } catch (_) {
          // Still return the fetched blob even if IndexedDB quota/storage fails.
        }
      }
      return res;
    })();

    inFlightCachedFetches.set(url, task);
    try {
      return await task;
    } finally {
      inFlightCachedFetches.delete(url);
    }
  }

  browser.runtime.onMessage.addListener((message, sender) => {
    if (!message || typeof message.type !== "string") return undefined;

    const tabId = sender && sender.tab ? sender.tab.id : -1;
    const isIncognito = Boolean(sender && sender.tab && sender.tab.incognito);

    return (async () => {
      if (!initCompleted) {
        await initPromise;
      }

      switch (message.type) {
        case "GET_PAGE_STATE": {
          const senderUrl =
            (sender && sender.tab && sender.tab.url) || (sender && sender.url) || "";
          const host = extractHostname(senderUrl);
          const whitelisted = isHostWhitelisted(host, settings.whitelistedHosts);
          return {
            enabled: settings.enabled && !whitelisted,
            globalEnabled: settings.enabled,
            whitelisted,
            host,
            maxAllowedSizeKB: settings.maxAllowedSizeKB
          };
        }

        case "CHECK_BLOCKED": {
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
              const cached = await getCachedImage(candidate, { touch: !isIncognito });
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
                const resolvedUrl = meta.primaryUrl || candidate;
                return {
                  blocked: true,
                  reason: meta.reason,
                  url: resolvedUrl,
                  sizeBytes: meta.sizeBytes,
                  contentType: meta.contentType
                };
              }
            }
          }

          return { blocked: false };
        }

        case "FETCH_AND_CACHE_IMAGE": {
          if (!message.url) return { ok: false, error: "Missing URL" };
          const res = await fetchAndCacheImage(
            message.url,
            message.referrer || (sender && sender.url) || "",
            { incognito: isIncognito }
          );
          if (res && res.ok && tabId >= 0) {
            if (removeBlockedUrlFromTab(tabId, message.url)) {
              updateTabBadge(tabId);
            }
          }
          return res;
        }

        case "ALLOW_IMAGE_FALLBACK": {
          const rawUrls = Array.isArray(message.urls) ? message.urls.filter(Boolean) : [];
          if (rawUrls.length === 0) return { ok: true };

          const urls = expandWithRedirectAliases(tabId, rawUrls);

          if (tabId >= 0) {
            let removed = false;
            for (const u of rawUrls) {
              if (removeBlockedUrlFromTab(tabId, u)) removed = true;
            }
            if (removed) updateTabBadge(tabId);
          }

          // Never persist private browsing URLs to permanent storage.local.
          if ((message.temporary || isIncognito) && tabId >= 0) {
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
          if (changed && !isIncognito) {
            await persistFallbackUrls();
          }
          return { ok: true };
        }

        case "ALLOW_TAB_BLOCKED_URLS": {
          const targetTabId = typeof message.tabId === "number" ? message.tabId : tabId;
          if (targetTabId < 0) return { ok: true, allowedUrls: [] };
          const map = blockedByTab.get(targetTabId);
          if (!map || map.size === 0) return { ok: true, allowedUrls: [] };

          let set = tabAllowedUrls.get(targetTabId);
          if (!set) {
            set = new Set();
            tabAllowedUrls.set(targetTabId, set);
          }

          const releasedPrimaryUrls = [];
          for (const [u, entry] of map.entries()) {
            set.add(u);
            if (!entry.isAlias) releasedPrimaryUrls.push(u);
          }
          blockedByTab.delete(targetTabId);
          updateTabBadge(targetTabId);
          return { ok: true, allowedUrls: releasedPrimaryUrls };
        }

        case "GET_STATUS": {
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
            tabBlockedCount: countPrimaryBlocked(tabMap)
          };
        }

        case "UPDATE_SETTINGS": {
          settings = normalizeSettings({ ...settings, ...(message.patch || {}) });
          await browser.storage.local.set({ [SETTINGS_KEY]: settings });
          await pruneCacheIfNeeded();
          refreshAllTrackedBadges();
          return { ok: true, settings, cacheStats };
        }

        case "TOGGLE_HOST_WHITELIST": {
          const host = sanitizeHost(message.host || "");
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
          refreshAllTrackedBadges();
          return { ok: true, whitelisted, settings };
        }

        case "CLEAR_CACHE": {
          const stats = await clearCache();
          return { ok: true, cacheStats: stats };
        }

        case "CLEAR_FALLBACK_URLS": {
          allowedFallbackUrls.clear();
          await browser.storage.local.remove(ALLOWED_URLS_KEY);
          return { ok: true, fallbackUrlCount: 0 };
        }

        default:
          return undefined;
      }
    })();
  });
})();
