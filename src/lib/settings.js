(function (root) {
  "use strict";

  const SETTINGS_KEY = "ctlSettings";
  const ALLOWED_URLS_KEY = "ctlAllowedFallbackUrls";

  const DEFAULT_THUMBNAIL_PATTERNS = [
    "/mini/",
    "/thumb/",
    "/thumbs/",
    "/thumbnail/",
    "/thumbnails/",
    "_thumb",
    "-thumb",
    "/avatar/",
    "/avatars/",
    "/icon/",
    "/icons/",
    "favicon",
    "/emoji/",
    "/emojis/",
    "/emoticon/",
    "/emoticons/"
  ];

  const DEFAULT_SETTINGS = Object.freeze({
    enabled: true,
    // Images <= maxAllowedSizeKB are loaded automatically (thumbnails, icons, avatars).
    // Set to 0 to block all images regardless of size.
    maxAllowedSizeKB: 50,
    // Block images when server omits Content-Length (unless matched as thumbnail URL).
    blockUnknownSize: true,
    // Apply the same size limit to <video> files (mp4, webm...). Audio is never blocked.
    blockVideos: true,
    // Show the "View all images" button on pages that have held-back images.
    showViewAllButton: true,
    // Allow images matching thumbnail URL patterns without blocking.
    allowThumbnailPatterns: true,
    thumbnailPatterns: DEFAULT_THUMBNAIL_PATTERNS.slice(),
    // Hostnames where image blocking is completely disabled (e.g. "maps.google.com").
    whitelistedHosts: [],
    // IndexedDB cache limits (LRU eviction).
    cacheMaxItems: 300,
    cacheMaxMB: 100
  });

  function sanitizeHost(input) {
    if (!input || typeof input !== "string") return "";
    let trimmed = input.trim().toLowerCase();
    if (!trimmed || /\s/.test(trimmed)) return "";

    if (!trimmed.includes("://")) {
      trimmed = trimmed.replace(/^\*\./, "").replace(/^\.+/, "");
      if (!trimmed || trimmed === "*") return "";
      trimmed = "https://" + trimmed;
    }

    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return "";
      const host = parsed.hostname.toLowerCase().replace(/^\*\./, "").replace(/^\.+|\.+$/g, "");
      if (!host) return "";
      if (host.startsWith("[") && host.endsWith("]")) return host;
      if (/[^a-z0-9.-]/.test(host)) return "";
      if (host !== "localhost" && !host.includes(".")) return "";
      return host;
    } catch (_) {
      return "";
    }
  }

  function normalizePatterns(list) {
    if (!Array.isArray(list)) return DEFAULT_THUMBNAIL_PATTERNS.slice();
    const out = [];
    const seen = new Set();
    for (const item of list) {
      if (typeof item !== "string") continue;
      const v = item.trim();
      if (!v) continue;
      const key = v.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        out.push(v);
      }
    }
    return out;
  }

  function normalizeHosts(list) {
    if (!Array.isArray(list)) return [];
    const out = [];
    const seen = new Set();
    for (const item of list) {
      const host = sanitizeHost(item);
      if (host && !seen.has(host)) {
        seen.add(host);
        out.push(host);
      }
    }
    return out;
  }

  function clampNumber(value, fallback, min, max) {
    const num = Number(value);
    if (!Number.isFinite(num)) return fallback;
    return Math.min(max, Math.max(min, Math.round(num)));
  }

  function normalizeSettings(raw) {
    const src = raw && typeof raw === "object" ? raw : {};
    return {
      enabled: typeof src.enabled === "boolean" ? src.enabled : DEFAULT_SETTINGS.enabled,
      maxAllowedSizeKB: clampNumber(
        src.maxAllowedSizeKB,
        DEFAULT_SETTINGS.maxAllowedSizeKB,
        0,
        51200
      ),
      blockUnknownSize:
        typeof src.blockUnknownSize === "boolean"
          ? src.blockUnknownSize
          : DEFAULT_SETTINGS.blockUnknownSize,
      blockVideos:
        typeof src.blockVideos === "boolean" ? src.blockVideos : DEFAULT_SETTINGS.blockVideos,
      showViewAllButton:
        typeof src.showViewAllButton === "boolean"
          ? src.showViewAllButton
          : DEFAULT_SETTINGS.showViewAllButton,
      allowThumbnailPatterns:
        typeof src.allowThumbnailPatterns === "boolean"
          ? src.allowThumbnailPatterns
          : DEFAULT_SETTINGS.allowThumbnailPatterns,
      thumbnailPatterns:
        src.thumbnailPatterns !== undefined
          ? normalizePatterns(src.thumbnailPatterns)
          : DEFAULT_THUMBNAIL_PATTERNS.slice(),
      whitelistedHosts:
        src.whitelistedHosts !== undefined ? normalizeHosts(src.whitelistedHosts) : [],
      cacheMaxItems: clampNumber(src.cacheMaxItems, DEFAULT_SETTINGS.cacheMaxItems, 10, 5000),
      cacheMaxMB: clampNumber(src.cacheMaxMB, DEFAULT_SETTINGS.cacheMaxMB, 5, 2048)
    };
  }

  function extractHostname(url) {
    if (!url || typeof url !== "string") return "";
    try {
      const parsed = new URL(url);
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return "";
      return parsed.hostname.toLowerCase();
    } catch (_) {
      return "";
    }
  }

  function isHostWhitelisted(hostname, whitelistedHosts) {
    if (!hostname || !Array.isArray(whitelistedHosts) || whitelistedHosts.length === 0) {
      return false;
    }
    const target = hostname.toLowerCase();
    for (const entry of whitelistedHosts) {
      const rule = String(entry || "").toLowerCase();
      if (!rule) continue;
      if (target === rule || target.endsWith("." + rule)) {
        return true;
      }
    }
    return false;
  }

  function formatBytes(bytes) {
    const n = Number(bytes);
    if (!Number.isFinite(n) || n <= 0) return "";
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) {
      const kb = n / 1024;
      return kb >= 100 ? `${Math.round(kb)} KB` : `${kb.toFixed(1).replace(/\.0$/, "")} KB`;
    }
    const mb = n / (1024 * 1024);
    return `${mb.toFixed(mb >= 10 ? 1 : 2).replace(/(\.\d*?[1-9])0+$|\.0+$/, "$1")} MB`;
  }

  const api = {
    SETTINGS_KEY,
    ALLOWED_URLS_KEY,
    DEFAULT_THUMBNAIL_PATTERNS,
    DEFAULT_SETTINGS,
    sanitizeHost,
    normalizePatterns,
    normalizeHosts,
    normalizeSettings,
    extractHostname,
    isHostWhitelisted,
    formatBytes
  };

  root.CTLSettings = api;
  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
})(typeof globalThis !== "undefined" ? globalThis : self);
