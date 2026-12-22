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
    decideOnHeadersReceived,
    referrerFor
  } = globalThis.CTLFilter;

  const {
    normalizeMimeType,
    resolveMediaMimeType,
    deriveFilename,
    ensureTypedBlob
  } = globalThis.CTLMedia;

  const DB_NAME = "ClickToLoadImageCache";
  const STORE_NAME = "images";
  // v2 adds a "size" index, so cache totals and pruning never read the image blobs.
  const DB_VERSION = 2;
  const MAX_FALLBACK_URLS = 2000;
  const MAX_BLOCKED_PER_TAB = 500;
  const MAX_TRACKED_REQUESTS = 2000;
  const MAX_VIEWER_SESSIONS = 10;
  // "media" covers <video>/<audio>; the filter only ever blocks the video ones.
  const BLOCKABLE_TYPES = ["image", "imageset", "media"];
  // Tapped videos up to this size are downloaded whole and cached like images; larger ones
  // (or unknown size) are streamed directly so playback starts right away.
  const VIDEO_CACHE_MAX_BYTES = 8 * 1024 * 1024;
  const EXT_ORIGIN_PREFIX = browser.runtime.getURL("");
  // Same hue as the popup's accent (theme.css --accent, light).
  const BADGE_COLOR = "#3d6690";
  const BADGE_FLUSH_MS = 150;
  const BLOCKED_NOTICE_FLUSH_MS = 100;
  // LRU order only needs to be roughly right; rewriting a record on every view is not worth it.
  const TOUCH_INTERVAL_MS = 60 * 60 * 1000;

  let settings = normalizeSettings(DEFAULT_SETTINGS);
  let cachedUrls = new Map(); // url -> size in bytes
  let cacheStats = { count: 0, totalBytes: 0 };
  let allowedFallbackUrls = new Set();

  const tabAllowedUrls = new Map(); // tabId -> Set<string>
  const blockedByTab = new Map(); // tabId -> Map<string, BlockedEntry>
  const tabHostMap = new Map(); // tabId -> hostname
  const committedLoads = new Set(); // tabIds whose new page is showing but still loading
  const initialUrlByRequestId = new Map(); // requestId -> URL before the first redirect
  const badgeTextByTab = new Map(); // tabId -> text last sent
  const pendingBadgeTabs = new Set();
  const pendingBlockedNotices = new Map(); // tabId -> Map<frameId, Set<url>>
  const pendingFetchReferrers = new Map(); // url -> { referrer, count }
  const redirectFetchReferrers = new Map(); // requestId -> referrer
  const inFlightCachedFetches = new Map(); // url -> Promise<FetchResult>
  const viewerSessions = new Map(); // sessionId -> ViewerSession
  const viewerTabToSessionId = new Map(); // viewerTabId -> sessionId

  let referrerListenerAttached = false;
  let blockingListenersAttached = false;
  let badgeFlushTimer = 0;
  let blockedNoticeTimer = 0;
  let dbPromise = null;
  let pruneChain = Promise.resolve();
  let initCompleted = false;

  function openDB() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = (e) => {
        const db = e.target.result;
        const store = db.objectStoreNames.contains(STORE_NAME)
          ? e.target.transaction.objectStore(STORE_NAME)
          : db.createObjectStore(STORE_NAME, { keyPath: "url" });
        if (!store.indexNames.contains("lastAccessed")) {
          store.createIndex("lastAccessed", "lastAccessed", { unique: false });
        }
        if (!store.indexNames.contains("size")) {
          store.createIndex("size", "size", { unique: false });
          if (e.oldVersion > 0) {
            // A record without a numeric size would be missing from the index; fill it in once.
            store.openCursor().onsuccess = (ev) => {
              const cursor = ev.target.result;
              if (!cursor) return;
              const rec = cursor.value;
              if (typeof rec.size !== "number") {
                rec.size = rec.blob ? Number(rec.blob.size) || 0 : 0;
                cursor.update(rec);
              }
              cursor.continue();
            };
          }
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
      const next = new Map();
      let totalBytes = 0;

      // A key cursor on the size index yields (size, url) without loading any blob.
      await new Promise((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, "readonly");
        const cursorReq = tx.objectStore(STORE_NAME).index("size").openKeyCursor();

        cursorReq.onsuccess = (e) => {
          const cursor = e.target.result;
          if (cursor) {
            const size = Number(cursor.key) || 0;
            next.set(cursor.primaryKey, size);
            totalBytes += size;
            cursor.continue();
          } else {
            resolve();
          }
        };
        cursorReq.onerror = () => reject(cursorReq.error);
      });

      cachedUrls = next;
      cacheStats = { count: next.size, totalBytes };
    } catch (_) {
      // Keep current in-memory metadata if IndexedDB fails transiently.
    }
  }

  async function normalizeMediaBlob(url, blob, options) {
    const opts = options || {};
    let headBytes = null;
    try {
      const buf = await blob.slice(0, 512).arrayBuffer();
      headBytes = new Uint8Array(buf);
    } catch (_) {}

    const finalUrl = opts.finalUrl || url;
    const mimeType =
      resolveMediaMimeType({
        headerType: opts.headerType || "",
        blobType: blob.type || "",
        bytes: headBytes,
        url: finalUrl
      }) ||
      resolveMediaMimeType({
        headerType: "",
        blobType: "",
        bytes: null,
        url
      });

    const typedBlob = ensureTypedBlob(blob, mimeType);
    const contentType = mimeType || normalizeMimeType(opts.headerType) || blob.type || "";
    const headerChanged = Boolean(mimeType && mimeType !== (opts.headerType || ""));
    const filename =
      opts.filename && !opts.contentDisposition && !headerChanged
        ? opts.filename
        : deriveFilename({
            url,
            finalUrl,
            contentDisposition: opts.contentDisposition || "",
            mimeType: contentType
          });

    return {
      blob: typedBlob,
      contentType,
      filename,
      finalUrl,
      needsPersist:
        typedBlob !== blob ||
        contentType !== (opts.headerType || "") ||
        filename !== (opts.filename || "")
    };
  }

  async function getCachedImage(url, options) {
    const touch = !options || options.touch !== false;
    const db = await openDB();
    const record = await new Promise((resolve, reject) => {
      const req = db.transaction(STORE_NAME, "readonly").objectStore(STORE_NAME).get(url);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });

    if (!record || !record.blob) {
      untrackCached(url);
      return null;
    }

    const normalized = await normalizeMediaBlob(url, record.blob, {
      headerType: record.contentType || "",
      filename: record.filename || "",
      finalUrl: record.finalUrl || url
    });

    const staleTouch = !(Date.now() - (record.lastAccessed || 0) < TOUCH_INTERVAL_MS);
    // Pruned while it was being read: writing it back would leave a file nothing counts.
    const stillCached = cachedUrls.has(url);
    if (touch && stillCached && (staleTouch || normalized.needsPersist)) {
      try {
        record.blob = normalized.blob;
        record.contentType = normalized.contentType;
        record.filename = normalized.filename;
        record.finalUrl = normalized.finalUrl;
        if (staleTouch) record.lastAccessed = Date.now();
        db.transaction(STORE_NAME, "readwrite").objectStore(STORE_NAME).put(record);
      } catch (_) {
        // A missed touch/upgrade only leaves the older metadata in IndexedDB.
      }
    }

    return {
      blob: normalized.blob,
      size: Number(record.size || normalized.blob.size) || 0,
      contentType: normalized.contentType,
      filename: normalized.filename
    };
  }

  function cacheLimitBytes() {
    return settings.cacheMaxMB * 1024 * 1024;
  }

  function isCacheOverLimit() {
    return cacheStats.count > settings.cacheMaxItems || cacheStats.totalBytes > cacheLimitBytes();
  }

  // cachedUrls and cacheStats only change together, so the totals always match the list.
  function trackCached(url, size) {
    untrackCached(url);
    cachedUrls.set(url, size);
    cacheStats = { count: cachedUrls.size, totalBytes: cacheStats.totalBytes + size };
  }

  function untrackCached(url) {
    const size = cachedUrls.get(url);
    if (size === undefined) return;
    cachedUrls.delete(url);
    cacheStats = {
      count: cachedUrls.size,
      totalBytes: Math.max(0, cacheStats.totalBytes - size)
    };
  }

  async function saveImageToCache(url, blob, contentType, meta) {
    const size = Number(blob.size) || 0;
    // Making room for a file bigger than the whole cache would empty it for nothing.
    if (size > cacheLimitBytes()) return;

    const db = await openDB();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, "readwrite");
      tx.objectStore(STORE_NAME).put({
        url,
        blob,
        size,
        contentType: contentType || blob.type || "",
        filename: (meta && meta.filename) || "",
        finalUrl: (meta && meta.finalUrl) || "",
        lastAccessed: Date.now()
      });
      tx.oncomplete = () => {
        trackCached(url, size);
        resolve();
      };
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });

    if (isCacheOverLimit()) await pruneCacheIfNeeded();
  }

  // Several images can finish saving at once. Prunes run one after another and check the live
  // totals at every step, so together they never delete more than the limit asks for.
  function pruneCacheIfNeeded() {
    pruneChain = pruneChain.then(pruneCache).catch(syncCacheMetadataFromDB);
    return pruneChain;
  }

  async function pruneCache() {
    if (!isCacheOverLimit()) return;
    const db = await openDB();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, "readwrite");
      const store = tx.objectStore(STORE_NAME);

      // Oldest first; sizes come from memory, so no record (or blob) is read.
      const cursorReq = store.index("lastAccessed").openKeyCursor();
      cursorReq.onsuccess = (e) => {
        const cursor = e.target.result;
        if (!cursor || !isCacheOverLimit()) return;
        store.delete(cursor.primaryKey);
        untrackCached(cursor.primaryKey);
        cursor.continue();
      };

      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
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

  function videoCacheLimitBytes() {
    // Never let one video take more than a quarter of the cache.
    return Math.min(VIDEO_CACHE_MAX_BYTES, Math.floor((settings.cacheMaxMB * 1024 * 1024) / 4));
  }

  function blockedSizeFor(tabId, url) {
    const map = typeof tabId === "number" && tabId >= 0 ? blockedByTab.get(tabId) : null;
    const entry = map ? map.get(url) : null;
    return entry && typeof entry.sizeBytes === "number" ? entry.sizeBytes : null;
  }

  function countPrimaryBlocked(map) {
    if (!map || map.size === 0) return 0;
    let count = 0;
    for (const entry of map.values()) {
      if (!entry.isAlias) count++;
    }
    return count;
  }

  // What the popup shows as held back: counts per kind, and the sizes servers reported.
  function summarizeBlocked(map) {
    const summary = { images: 0, videos: 0, bytes: 0, unknown: 0 };
    if (!map) return summary;
    for (const entry of map.values()) {
      if (entry.isAlias) continue;
      if (entry.kind === "media") summary.videos++;
      else summary.images++;
      if (typeof entry.sizeBytes === "number" && entry.sizeBytes >= 0) {
        summary.bytes += entry.sizeBytes;
      } else {
        summary.unknown++;
      }
    }
    return summary;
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
      kind: meta.kind || "image",
      sizeBytes: meta.sizeBytes ?? null,
      contentType: meta.contentType || "",
      ts,
      aliasUrl: hasRedirectAlias ? url : null,
      isAlias: false
    });

    if (hasRedirectAlias) {
      map.set(url, {
        reason: meta.reason,
        kind: meta.kind || "image",
        sizeBytes: meta.sizeBytes ?? null,
        contentType: meta.contentType || "",
        ts,
        primaryUrl,
        isAlias: true
      });
    }

    updateTabBadge(tabId);
  }

  function quietly(maybePromise) {
    if (maybePromise && typeof maybePromise.catch === "function") maybePromise.catch(() => {});
  }

  function writeTabBadge(tabId) {
    if (!browser.browserAction || !browser.browserAction.setBadgeText) return;
    try {
      const host = tabHostMap.get(tabId) || "";
      const whitelisted = isHostWhitelisted(host, settings.whitelistedHosts);
      const count = countPrimaryBlocked(blockedByTab.get(tabId));
      const activeOnTab = settings.enabled && !whitelisted;
      const text = activeOnTab && count > 0 ? (count > 99 ? "99+" : String(count)) : "";
      if (badgeTextByTab.get(tabId) === text) return;
      badgeTextByTab.set(tabId, text);
      quietly(browser.browserAction.setBadgeText({ tabId, text }));
    } catch (_) {
      // Android Firefox may not implement badge APIs; ignore safely.
    }
  }

  function flushBadges() {
    badgeFlushTimer = 0;
    for (const tabId of pendingBadgeTabs) writeTabBadge(tabId);
    pendingBadgeTabs.clear();
  }

  // A page can block hundreds of images in a second; send the badge at most every 150 ms.
  function updateTabBadge(tabId) {
    if (typeof tabId !== "number" || tabId < 0) return;
    pendingBadgeTabs.add(tabId);
    if (!badgeFlushTimer) badgeFlushTimer = setTimeout(flushBadges, BADGE_FLUSH_MS);
  }

  function flushBlockedNotices() {
    blockedNoticeTimer = 0;
    for (const [tabId, frames] of pendingBlockedNotices) {
      for (const [frameId, urls] of frames) {
        try {
          quietly(
            browser.tabs.sendMessage(
              tabId,
              { type: "URLS_BLOCKED", urls: Array.from(urls) },
              { frameId }
            )
          );
        } catch (_) {}
      }
    }
    pendingBlockedNotices.clear();
  }

  // Lazy loaders fetch the real image in a detached `new Image()` and copy it into the page
  // only on load. Its error event never reaches the content script, so the frame is told which
  // images were blocked and puts the placeholder on the <img> that names the URL.
  function noticeBlockedImage(details, initialUrl) {
    if (details.type === "media" || typeof details.tabId !== "number" || details.tabId < 0) {
      return;
    }
    const frameId = typeof details.frameId === "number" && details.frameId >= 0 ? details.frameId : 0;
    let frames = pendingBlockedNotices.get(details.tabId);
    if (!frames) {
      frames = new Map();
      pendingBlockedNotices.set(details.tabId, frames);
    }
    let urls = frames.get(frameId);
    if (!urls) {
      urls = new Set();
      frames.set(frameId, urls);
    }
    urls.add(initialUrl || details.url);
    urls.add(details.url);
    if (!blockedNoticeTimer) {
      blockedNoticeTimer = setTimeout(flushBlockedNotices, BLOCKED_NOTICE_FLUSH_MS);
    }
  }

  if (browser.browserAction && browser.browserAction.setBadgeBackgroundColor) {
    try {
      quietly(browser.browserAction.setBadgeBackgroundColor({ color: BADGE_COLOR }));
    } catch (_) {}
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

  async function loadStoredSettings() {
    try {
      const stored = await browser.storage.local.get([SETTINGS_KEY, ALLOWED_URLS_KEY]);
      if (stored[SETTINGS_KEY]) {
        settings = normalizeSettings(stored[SETTINGS_KEY]);
      }
      if (Array.isArray(stored[ALLOWED_URLS_KEY])) {
        allowedFallbackUrls = new Set(stored[ALLOWED_URLS_KEY]);
      }
    } catch (_) {}
  }

  async function loadTabHosts() {
    try {
      const tabs = await browser.tabs.query({});
      for (const tab of tabs) {
        if (typeof tab.id === "number" && tab.url) {
          const host = extractHostname(tab.url);
          if (host) tabHostMap.set(tab.id, host);
        }
      }
    } catch (_) {}
  }

  // Image requests wait for this at browser start, so nothing here waits for anything else.
  function initState() {
    return Promise.all([loadStoredSettings(), loadTabHosts(), syncCacheMetadataFromDB()]);
  }

  const initPromise = initState().finally(() => {
    initCompleted = true;
  });

  browser.storage.onChanged.addListener((changes, area) => {
    if (area !== "local") return;
    if (changes[SETTINGS_KEY] && changes[SETTINGS_KEY].newValue) {
      settings = normalizeSettings(changes[SETTINGS_KEY].newValue);
      syncBlockingListeners();
      refreshAllTrackedBadges();
    }
  });

  // Track active tab hostnames & clean up per-tab maps.
  // Firefox clears a tab's own badge when it navigates, so forget what was last sent too.
  function resetTabForNavigation(tabId) {
    blockedByTab.delete(tabId);
    tabAllowedUrls.delete(tabId);
    pendingBlockedNotices.delete(tabId);
    badgeTextByTab.delete(tabId);
    updateTabBadge(tabId);
  }

  function onTabUpdated(tabId, changeInfo, tab) {
    const url = changeInfo.url || (tab && tab.url);
    if (url) {
      const host = extractHostname(url);
      if (host) tabHostMap.set(tabId, host);
    }
    if (changeInfo.status === "complete") {
      committedLoads.delete(tabId);
    } else if (changeInfo.status === "loading" && changeInfo.url) {
      // Firefox reports history.replaceState() during a load exactly like a new page. Only the
      // first URL after a navigation is one; later ones must not forget what was held back.
      if (committedLoads.has(tabId)) return;
      committedLoads.add(tabId);
      resetTabForNavigation(tabId);
    }
  }

  // Title and favicon changes are not interesting; skip them when the filter is supported.
  try {
    browser.tabs.onUpdated.addListener(onTabUpdated, { properties: ["url", "status"] });
  } catch (_) {
    browser.tabs.onUpdated.addListener(onTabUpdated);
  }

  browser.tabs.onRemoved.addListener((tabId) => {
    blockedByTab.delete(tabId);
    tabAllowedUrls.delete(tabId);
    tabHostMap.delete(tabId);
    committedLoads.delete(tabId);
    badgeTextByTab.delete(tabId);
    pendingBadgeTabs.delete(tabId);
    pendingBlockedNotices.delete(tabId);
    const sessionId = viewerTabToSessionId.get(tabId);
    if (sessionId) {
      viewerTabToSessionId.delete(tabId);
      viewerSessions.delete(sessionId);
    }
  });

  // Track top-level navigation early (before image requests start).
  browser.webRequest.onBeforeRequest.addListener(
    (details) => {
      if (details.tabId >= 0) {
        const host = extractHostname(details.url);
        if (host) tabHostMap.set(details.tabId, host);
        committedLoads.delete(details.tabId);
        resetTabForNavigation(details.tabId);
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
    const pageUrl =
      (entry && entry.referrer) || redirectFetchReferrers.get(details.requestId) || "";
    if (!pageUrl) return {};

    redirectFetchReferrers.set(details.requestId, pageUrl);
    // Worked out per hop: a redirect to another site must not carry the full address along.
    const referrer = referrerFor(details.url, pageUrl);
    if (!referrer) return {};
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

  // Only redirected requests need their first URL remembered (the page refers to that one),
  // so nothing is stored for the usual request that is never redirected.
  function onBeforeRedirect(details) {
    if (!details.requestId || initialUrlByRequestId.has(details.requestId)) return;
    if (initialUrlByRequestId.size >= MAX_TRACKED_REQUESTS) {
      const oldest = initialUrlByRequestId.keys().next().value;
      if (oldest !== undefined) initialUrlByRequestId.delete(oldest);
    }
    initialUrlByRequestId.set(details.requestId, details.url);
  }

  function initialUrlFor(details) {
    return initialUrlByRequestId.get(details.requestId) || details.url;
  }

  function evaluateBeforeRequest(details) {
    if (details.tabId === -1) return { cancel: false };
    if (details.originUrl && details.originUrl.startsWith(EXT_ORIGIN_PREFIX)) {
      return { cancel: false };
    }

    const initialUrl = initialUrlFor(details);
    const pageHost = getTabHost(details);
    const decision = decideOnBeforeRequest({
      url: details.url,
      resourceType: details.type,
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
          kind: details.type === "media" ? "media" : "image",
          sizeBytes: null,
          contentType: ""
        },
        initialUrl
      );
      noticeBlockedImage(details, initialUrl);
      return { cancel: true };
    }

    return { cancel: false };
  }

  function evaluateHeadersReceived(details) {
    if (details.tabId === -1) return { cancel: false };
    if (details.originUrl && details.originUrl.startsWith(EXT_ORIGIN_PREFIX)) {
      return { cancel: false };
    }

    const initialUrl = initialUrlFor(details);
    const pageHost = getTabHost(details);
    const decision = decideOnHeadersReceived({
      url: details.url,
      resourceType: details.type,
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
          kind: details.type === "media" ? "media" : "image",
          sizeBytes: decision.sizeBytes,
          contentType: decision.contentType
        },
        initialUrl
      );
      noticeBlockedImage(details, initialUrl);
      return { cancel: true };
    }

    return { cancel: false };
  }

  // Stage 1: onBeforeRequest — instant cancel for cached images or block-all mode (0 bytes).
  function onBeforeRequestBlocking(details) {
    if (!initCompleted) {
      return initPromise.then(() => evaluateBeforeRequest(details));
    }
    return evaluateBeforeRequest(details);
  }

  // Stage 2: onHeadersReceived — inspect Content-Length before body download.
  function onHeadersReceivedBlocking(details) {
    if (!initCompleted) {
      return initPromise.then(() => evaluateHeadersReceived(details));
    }
    return evaluateHeadersReceived(details);
  }

  // A blocking listener makes Firefox wait on this add-on for every image and video.
  // While paused there is nothing to decide, so the listeners are detached entirely.
  function syncBlockingListeners() {
    const want = !initCompleted || settings.enabled;
    if (want === blockingListenersAttached) return;
    blockingListenersAttached = want;
    const filter = { urls: ["<all_urls>"], types: BLOCKABLE_TYPES };
    if (want) {
      browser.webRequest.onBeforeRedirect.addListener(onBeforeRedirect, filter);
      browser.webRequest.onBeforeRequest.addListener(onBeforeRequestBlocking, filter, ["blocking"]);
      browser.webRequest.onHeadersReceived.addListener(onHeadersReceivedBlocking, filter, [
        "blocking",
        "responseHeaders"
      ]);
    } else {
      browser.webRequest.onBeforeRedirect.removeListener(onBeforeRedirect);
      browser.webRequest.onBeforeRequest.removeListener(onBeforeRequestBlocking);
      browser.webRequest.onHeadersReceived.removeListener(onHeadersReceivedBlocking);
      initialUrlByRequestId.clear();
    }
  }

  // Attached before settings load, so requests made during startup are still checked.
  syncBlockingListeners();
  initPromise.then(syncBlockingListeners);

  function responseTotalSize(response) {
    const range = response.headers.get("content-range");
    if (range !== null) {
      const m = /\/\s*(\d+)\s*$/.exec(range);
      return m ? parseInt(m[1], 10) : null;
    }
    const length = parseInt(response.headers.get("content-length") || "", 10);
    return Number.isFinite(length) && length >= 0 ? length : null;
  }

  async function performNetworkFetch(url, referrer, maxBytes) {
    const existingRef = pendingFetchReferrers.get(url);
    if (existingRef) {
      existingRef.count++;
    } else if (referrer) {
      pendingFetchReferrers.set(url, { referrer, count: 1 });
      ensureReferrerListener();
    }

    const controller = maxBytes ? new AbortController() : null;
    try {
      const response = await fetch(url, {
        credentials: "include",
        cache: "default",
        signal: controller ? controller.signal : undefined
      });

      if (!response.ok) {
        return {
          ok: false,
          error: `HTTP ${response.status}`,
          fallbackSuggested: true,
          temporary: response.status >= 500 || response.status === 429 || response.status === 408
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

      if (maxBytes) {
        const total = responseTotalSize(response);
        if (total === null || total > maxBytes) {
          // Too big (or unknown) to hold in memory and cache: let the page stream it instead.
          controller.abort();
          return { ok: false, error: "Too large to cache", direct: true };
        }
      }

      const contentDisposition = response.headers.get("content-disposition") || "";
      const finalUrl = response.url || url;
      const rawBlob = await response.blob();
      if (!rawBlob || rawBlob.size === 0) {
        return {
          ok: false,
          error: "Empty image response",
          fallbackSuggested: true
        };
      }

      const normalized = await normalizeMediaBlob(url, rawBlob, {
        headerType: contentType,
        contentDisposition,
        finalUrl
      });

      return {
        ok: true,
        blob: normalized.blob,
        size: normalized.blob.size,
        contentType: normalized.contentType,
        filename: normalized.filename,
        finalUrl,
        fromCache: false
      };
    } catch (err) {
      return {
        ok: false,
        error: err && err.message ? err.message : "Fetch failed",
        fallbackSuggested: true,
        temporary: true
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
    const maxBytes = (options && options.maxBytes) || 0;
    const cached = await getCachedImage(url, { touch: !isIncognito });
    if (cached && cached.blob) {
      return {
        ok: true,
        blob: cached.blob,
        size: cached.size,
        contentType: cached.contentType,
        filename: cached.filename,
        fromCache: true
      };
    }

    // Never persist private browsing images to permanent IndexedDB storage.
    if (isIncognito) {
      return performNetworkFetch(url, referrer, maxBytes);
    }

    const inflight = inFlightCachedFetches.get(url);
    if (inflight) return inflight;

    const task = (async () => {
      const res = await performNetworkFetch(url, referrer, maxBytes);
      if (res && res.ok && res.blob) {
        try {
          await saveImageToCache(url, res.blob, res.contentType, {
            filename: res.filename,
            finalUrl: res.finalUrl
          });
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

  function makeSessionId() {
    try {
      if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
        return crypto.randomUUID();
      }
    } catch (_) {}
    const bytes = new Uint8Array(16);
    crypto.getRandomValues(bytes);
    return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  }

  function isExtensionSender(sender) {
    return Boolean(sender && typeof sender.url === "string" && sender.url.startsWith(EXT_ORIGIN_PREFIX));
  }

  function storeViewerSession(session) {
    while (viewerSessions.size >= MAX_VIEWER_SESSIONS) {
      const oldest = viewerSessions.keys().next().value;
      if (oldest === undefined) break;
      viewerSessions.delete(oldest);
      for (const [tabId, sid] of viewerTabToSessionId.entries()) {
        if (sid === oldest) viewerTabToSessionId.delete(tabId);
      }
    }
    const id = makeSessionId();
    viewerSessions.set(id, session);
    return id;
  }

  async function openViewerTab(url, windowId) {
    if (typeof windowId === "number" && windowId >= 0) {
      try {
        return await browser.tabs.create({ url, windowId });
      } catch (_) {}
    }
    return browser.tabs.create({ url });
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
            maxAllowedSizeKB: settings.maxAllowedSizeKB,
            showViewAllButton: settings.showViewAllButton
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
                  sizeBytes: cached.size,
                  contentType: cached.contentType,
                  filename: cached.filename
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
                  kind: meta.kind || "image",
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
          const options = { incognito: isIncognito };
          if (message.kind === "video" && !cachedUrls.has(message.url)) {
            const limit = videoCacheLimitBytes();
            const knownSize = blockedSizeFor(tabId, message.url);
            // Private windows never cache, so there is nothing to gain from downloading first.
            if (isIncognito || (knownSize !== null && knownSize > limit)) {
              return { ok: false, direct: true };
            }
            options.maxBytes = limit;
          }
          const res = await fetchAndCacheImage(
            message.url,
            message.referrer || (sender && sender.url) || "",
            options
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
          const releasedVideoUrls = [];
          for (const [u, entry] of map.entries()) {
            set.add(u);
            if (entry.isAlias) continue;
            (entry.kind === "media" ? releasedVideoUrls : releasedPrimaryUrls).push(u);
          }
          blockedByTab.delete(targetTabId);
          updateTabBadge(targetTabId);
          return { ok: true, allowedUrls: releasedPrimaryUrls, videoUrls: releasedVideoUrls };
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
            tabBlocked: summarizeBlocked(tabMap)
          };
        }

        case "UPDATE_SETTINGS": {
          settings = normalizeSettings({ ...settings, ...(message.patch || {}) });
          syncBlockingListeners();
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

        case "OPEN_VIEWER_FOR_TAB": {
          // The popup names a tab; the button on a page can only open that page's own images.
          const fromPopup = isExtensionSender(sender);
          if (!fromPopup && (!sender || sender.frameId !== 0)) {
            return { ok: false, error: "Forbidden" };
          }
          const requestedTabId = fromPopup ? message.tabId : tabId;
          const targetTabId = typeof requestedTabId === "number" ? requestedTabId : -1;
          if (targetTabId < 0) return { ok: false, error: "Invalid tab" };

          let collected = null;
          try {
            collected = await browser.tabs.sendMessage(
              targetTabId,
              { type: "COLLECT_IMAGES" },
              { frameId: 0 }
            );
          } catch (_) {
            return { ok: false, error: "unreachable" };
          }

          const rawItems = collected && Array.isArray(collected.items) ? collected.items : [];
          if (rawItems.length === 0) {
            return { ok: false, empty: true };
          }

          const tabMap = blockedByTab.get(targetTabId) || null;
          const itemsByUrl = new Map();
          const items = [];
          for (const raw of rawItems) {
            if (!raw || typeof raw.url !== "string" || !/^https?:\/\//i.test(raw.url)) continue;
            if (itemsByUrl.has(raw.url)) continue;
            const blockedMeta = tabMap ? tabMap.get(raw.url) : null;
            const isCached = cachedUrls.has(raw.url);
            const sizeBytes =
              typeof raw.sizeBytes === "number" && raw.sizeBytes >= 0
                ? raw.sizeBytes
                : blockedMeta && typeof blockedMeta.sizeBytes === "number"
                  ? blockedMeta.sizeBytes
                  : isCached
                    ? cachedUrls.get(raw.url) ?? null
                    : null;
            const item = {
              url: raw.url,
              alt: typeof raw.alt === "string" ? raw.alt : "",
              width: typeof raw.width === "number" && raw.width > 0 ? raw.width : null,
              height: typeof raw.height === "number" && raw.height > 0 ? raw.height : null,
              sizeBytes,
              contentType: raw.contentType || (blockedMeta && blockedMeta.contentType) || "",
              filename: typeof raw.filename === "string" ? raw.filename : "",
              isBlocked: Boolean(raw.isBlocked || blockedMeta),
              isCached,
              isLazy: Boolean(raw.isLazy),
              isSmall: Boolean(raw.isSmall)
            };
            itemsByUrl.set(item.url, item);
            items.push(item);
          }

          if (items.length === 0) {
            return { ok: false, empty: true };
          }

          let tabIncognito = Boolean(message.incognito || isIncognito);
          let windowId = typeof message.windowId === "number" ? message.windowId : undefined;
          try {
            const tab = await browser.tabs.get(targetTabId);
            if (tab) {
              tabIncognito = tabIncognito || Boolean(tab.incognito);
              if (typeof tab.windowId === "number") windowId = tab.windowId;
            }
          } catch (_) {}

          const pageUrl = (collected && collected.url) || message.pageUrl || "";
          const pageTitle = (collected && collected.title) || message.pageTitle || "";
          const sessionId = storeViewerSession({
            sourceTabId: targetTabId,
            pageUrl,
            pageTitle,
            incognito: tabIncognito,
            items,
            itemsByUrl,
            createdAt: Date.now()
          });

          const viewerUrl = browser.runtime.getURL(
            `viewer/viewer.html?id=${encodeURIComponent(sessionId)}`
          );
          const created = await openViewerTab(viewerUrl, windowId);
          if (created && typeof created.id === "number") {
            viewerTabToSessionId.set(created.id, sessionId);
          }
          return { ok: true, count: items.length };
        }

        case "GET_VIEWER_SESSION": {
          if (!isExtensionSender(sender)) return { ok: false, error: "Forbidden" };
          const session = viewerSessions.get(message.sessionId);
          if (!session) return { ok: false, error: "not_found" };
          return {
            ok: true,
            pageUrl: session.pageUrl,
            pageTitle: session.pageTitle,
            incognito: session.incognito,
            items: session.items
          };
        }

        case "FETCH_VIEWER_IMAGE": {
          if (!isExtensionSender(sender)) return { ok: false, error: "Forbidden" };
          const session = viewerSessions.get(message.sessionId);
          if (!session) return { ok: false, error: "not_found" };
          const item = session.itemsByUrl.get(message.url);
          if (!item) return { ok: false, error: "Unknown URL" };

          const viewerIncognito = Boolean(isIncognito || session.incognito);
          const cached = await getCachedImage(item.url, { touch: !viewerIncognito });
          if (cached && cached.blob) {
            return {
              ok: true,
              blob: cached.blob,
              size: cached.size,
              contentType: cached.contentType,
              filename: cached.filename,
              fromCache: true
            };
          }

          if (item.isBlocked && !viewerIncognito) {
            return fetchAndCacheImage(item.url, session.pageUrl, { incognito: false });
          }

          const res = await performNetworkFetch(item.url, session.pageUrl, 0);
          if (
            res &&
            res.ok &&
            res.blob &&
            !viewerIncognito &&
            item.isLazy &&
            (settings.maxAllowedSizeKB === 0 || res.size > settings.maxAllowedSizeKB * 1024)
          ) {
            try {
              await saveImageToCache(item.url, res.blob, res.contentType, {
                filename: res.filename,
                finalUrl: res.finalUrl
              });
            } catch (_) {}
          }
          return res;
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
