(function (root) {
  "use strict";

  const settingsLib =
    root.CTLSettings ||
    (typeof require === "function" ? require("./settings.js") : null);

  function matchesThumbnailPattern(url, patterns) {
    if (!url || !Array.isArray(patterns) || patterns.length === 0) return false;
    const lowerUrl = url.toLowerCase();

    for (const rawPattern of patterns) {
      if (typeof rawPattern !== "string") continue;
      const pattern = rawPattern.trim();
      if (!pattern) continue;

      if (pattern.startsWith("/") && pattern.endsWith("/") && pattern.length > 2) {
        const inner = pattern.slice(1, -1);
        // Treat simple path segments like "/mini/" or "/thumb/" as literal substring matches
        // unless the user prefixes with "re:" for explicit regex.
        if (lowerUrl.includes(pattern.toLowerCase())) {
          return true;
        }
        if (inner && lowerUrl.includes("/" + inner.toLowerCase() + "/")) {
          return true;
        }
      } else if (pattern.startsWith("re:") && pattern.length > 3) {
        try {
          const re = new RegExp(pattern.slice(3), "i");
          if (re.test(url)) return true;
        } catch (_) {
          // Ignore invalid user regex safely.
        }
      } else if (lowerUrl.includes(pattern.toLowerCase())) {
        return true;
      }
    }
    return false;
  }

  function parseContentLength(responseHeaders) {
    if (!Array.isArray(responseHeaders)) return null;
    for (const header of responseHeaders) {
      if (!header || typeof header.name !== "string") continue;
      if (header.name.toLowerCase() === "content-length") {
        const parsed = parseInt(String(header.value || "").trim(), 10);
        if (Number.isFinite(parsed) && parsed >= 0) {
          return parsed;
        }
      }
    }
    return null;
  }

  function findHeader(responseHeaders, name) {
    if (!Array.isArray(responseHeaders)) return null;
    for (const header of responseHeaders) {
      if (header && typeof header.name === "string" && header.name.toLowerCase() === name) {
        return String(header.value || "");
      }
    }
    return null;
  }

  /**
   * Full file size of a response. Media servers answer the browser's Range requests with
   * 206 + "Content-Range: bytes 0-1023/5242880", where Content-Length is only the chunk.
   * Returns null when the size is unknown (no headers, or "bytes 0-1023/*").
   */
  function parseTotalSize(responseHeaders) {
    const range = findHeader(responseHeaders, "content-range");
    if (range !== null) {
      const m = /\/\s*(\d+)\s*$/.exec(range);
      return m ? parseInt(m[1], 10) : null;
    }
    return parseContentLength(responseHeaders);
  }

  const VIDEO_EXTENSION_RE = /\.(mp4|m4v|webm|mov|mkv|ogv|3gp|avi|wmv|flv)$/i;

  function urlPath(url) {
    try {
      return new URL(url).pathname;
    } catch (_) {
      return "";
    }
  }

  /**
   * Whether a "media" response is a video we can put a placeholder on. Audio, subtitles and
   * playlists always pass; generic types (octet-stream, none) count only with a video extension.
   */
  function isVideoResponse(contentType, url) {
    const type = String(contentType || "").toLowerCase();
    if (type.startsWith("video/")) return true;
    if (type.startsWith("audio/") || type.startsWith("text/") || type.startsWith("image/")) {
      return false;
    }
    return VIDEO_EXTENSION_RE.test(urlPath(url));
  }

  function parseContentType(responseHeaders) {
    if (!Array.isArray(responseHeaders)) return "";
    for (const header of responseHeaders) {
      if (!header || typeof header.name !== "string") continue;
      if (header.name.toLowerCase() === "content-type") {
        return String(header.value || "").split(";")[0].trim().toLowerCase();
      }
    }
    return "";
  }

  function resolvePageHost(details) {
    if (!settingsLib || !details) return "";
    if (Array.isArray(details.frameAncestors) && details.frameAncestors.length > 0) {
      const topAncestor = details.frameAncestors[details.frameAncestors.length - 1];
      const topHost = topAncestor && settingsLib.extractHostname(topAncestor.url);
      if (topHost) return topHost;
    }
    // documentUrl is the frame URL; originUrl is the initiating page/script URL.
    return (
      settingsLib.extractHostname(details.documentUrl) ||
      settingsLib.extractHostname(details.originUrl) ||
      settingsLib.extractHostname(details.url)
    );
  }

  /**
   * Decision at webRequest.onBeforeRequest (before any network transfer).
   * Returns { action: "allow" | "cancel" | "defer", reason: string }
   */
  function decideOnBeforeRequest({
    url,
    resourceType,
    pageHost,
    settings,
    cachedUrls,
    allowedFallbackUrls,
    tabAllowedUrls
  }) {
    const isMedia = resourceType === "media";
    if (!settings || !settings.enabled) {
      return { action: "allow", reason: "disabled" };
    }
    if (!url || (!url.startsWith("http://") && !url.startsWith("https://"))) {
      return { action: "allow", reason: "non_http" };
    }
    if (isMedia && settings.blockVideos === false) {
      return { action: "allow", reason: "videos_not_blocked" };
    }
    if (settingsLib && settingsLib.isHostWhitelisted(pageHost, settings.whitelistedHosts)) {
      return { action: "allow", reason: "whitelisted_host" };
    }
    if (allowedFallbackUrls && allowedFallbackUrls.has(url)) {
      return { action: "allow", reason: "allowed_fallback" };
    }
    if (tabAllowedUrls && tabAllowedUrls.has(url)) {
      return { action: "allow", reason: "tab_allowed" };
    }
    // Cached in IndexedDB: cancel immediately so 0 bytes hit the network,
    // and content.js will render the Blob instantaneously from IndexedDB.
    if (cachedUrls && cachedUrls.has(url)) {
      return { action: "cancel", reason: "cached" };
    }
    // Media requests can be audio, which is never blocked: decide once the Content-Type is known.
    if (isMedia) {
      return { action: "defer", reason: "check_media" };
    }
    // If threshold is 0 KB (block everything), cancel right here at onBeforeRequest (0 bytes).
    if (settings.maxAllowedSizeKB === 0) {
      return { action: "cancel", reason: "block_all" };
    }
    // Thumbnail URL pattern bypass (active when threshold > 0 KB).
    if (
      settings.allowThumbnailPatterns &&
      matchesThumbnailPattern(url, settings.thumbnailPatterns)
    ) {
      return { action: "allow", reason: "thumbnail_pattern" };
    }
    // Otherwise defer to onHeadersReceived so we can inspect Content-Length
    // and let thumbnails / icons pass through while canceling large images before body download.
    return { action: "defer", reason: "check_size" };
  }

  /**
   * Decision at webRequest.onHeadersReceived (after response headers, before body download).
   * Returns { action: "allow" | "cancel", reason: string, sizeBytes: number | null, contentType: string }
   */
  function decideOnHeadersReceived({
    url,
    resourceType,
    pageHost,
    statusCode,
    responseHeaders,
    settings,
    allowedFallbackUrls,
    tabAllowedUrls
  }) {
    const isMedia = resourceType === "media";
    const sizeBytes = parseTotalSize(responseHeaders);
    const contentType = parseContentType(responseHeaders);

    if (!settings || !settings.enabled) {
      return { action: "allow", reason: "disabled", sizeBytes, contentType };
    }
    if (isMedia && settings.blockVideos === false) {
      return { action: "allow", reason: "videos_not_blocked", sizeBytes, contentType };
    }
    if (settingsLib && settingsLib.isHostWhitelisted(pageHost, settings.whitelistedHosts)) {
      return { action: "allow", reason: "whitelisted_host", sizeBytes, contentType };
    }
    if (allowedFallbackUrls && allowedFallbackUrls.has(url)) {
      return { action: "allow", reason: "allowed_fallback", sizeBytes, contentType };
    }
    if (tabAllowedUrls && tabAllowedUrls.has(url)) {
      return { action: "allow", reason: "tab_allowed", sizeBytes, contentType };
    }
    // Never treat redirects (3xx) or error responses (4xx/5xx) as blocked images.
    if (typeof statusCode === "number" && (statusCode < 200 || statusCode >= 300)) {
      return { action: "allow", reason: "non_2xx", sizeBytes, contentType };
    }
    if (isMedia && !isVideoResponse(contentType, url)) {
      return { action: "allow", reason: "not_video", sizeBytes, contentType };
    }
    // Always allow tiny SVG icons / vector graphics (typically UI icons).
    if (contentType === "image/svg+xml" && (sizeBytes === null || sizeBytes <= 65536)) {
      return { action: "allow", reason: "svg_icon", sizeBytes, contentType };
    }

    const maxBytes = Math.max(0, Number(settings.maxAllowedSizeKB) || 0) * 1024;
    if (maxBytes === 0) {
      return { action: "cancel", reason: "block_all", sizeBytes, contentType };
    }

    if (sizeBytes !== null) {
      if (sizeBytes <= maxBytes) {
        return { action: "allow", reason: "under_size_limit", sizeBytes, contentType };
      }
      return { action: "cancel", reason: "size_exceeded", sizeBytes, contentType };
    }

    // Content-Length missing (e.g. chunked transfer encoding).
    if (settings.blockUnknownSize) {
      return { action: "cancel", reason: "unknown_size", sizeBytes: null, contentType };
    }
    return { action: "allow", reason: "unknown_size_allowed", sizeBytes: null, contentType };
  }

  function parseSrcsetUrls(srcset, baseURI) {
    if (!srcset || typeof srcset !== "string") return [];
    const results = [];
    const seen = new Set();

    // Parse srcset per HTML spec rules so commas inside URLs (e.g. w_400,h_300) are preserved.
    let pos = 0;
    const len = srcset.length;

    while (pos < len) {
      // Skip leading whitespace and commas
      while (pos < len && (srcset[pos] === "," || /\s/.test(srcset[pos]))) {
        pos++;
      }
      if (pos >= len) break;

      // Read URL token (whitespace terminates URL; trailing comma terminates if no descriptor)
      const urlStart = pos;
      while (pos < len && !/\s/.test(srcset[pos])) {
        pos++;
      }
      let rawUrl = srcset.slice(urlStart, pos);

      if (rawUrl.endsWith(",")) {
        // Comma-terminated URL without descriptor
        rawUrl = rawUrl.replace(/,+$/, "");
      } else {
        // Skip optional descriptor up to the next comma (or end)
        while (pos < len && srcset[pos] !== ",") {
          pos++;
        }
        if (pos < len && srcset[pos] === ",") pos++;
      }

      if (!rawUrl || rawUrl.startsWith("data:") || rawUrl.startsWith("blob:")) continue;
      try {
        const resolved = new URL(rawUrl, baseURI).href;
        if (!seen.has(resolved)) {
          seen.add(resolved);
          results.push(resolved);
        }
      } catch (_) {}
    }

    return results;
  }

  // Where lazy loaders keep the real URL until they load it: data-original (jQuery Lazy Load),
  // data-src (jQuery Lazy, bLazy), data-srcset, and any *lazy* name (data-lazy-src, ...).
  // Zoom and lightbox attributes (data-zoom-image, data-large, ...) are left out on purpose:
  // their element already shows a real image that a placeholder must not replace.
  const LAZY_ATTR_RE = /^data-(?:original|src|srcset)$|lazy/;

  /**
   * URLs an <img> holds in lazy-loader attributes, resolved against baseURI. `attributes` is
   * the element's NamedNodeMap, or any list of { name, value }.
   */
  function lazySourceUrls(attributes, baseURI) {
    const urls = [];
    if (!attributes) return urls;
    for (let i = 0; i < attributes.length; i++) {
      const attr = attributes[i];
      const name = String((attr && attr.name) || "").toLowerCase();
      if (!LAZY_ATTR_RE.test(name) || name.startsWith("data-ctl-")) continue;
      const value = String(attr.value || "").trim();
      if (!value) continue;
      if (name.endsWith("srcset")) {
        urls.push(...parseSrcsetUrls(value, baseURI));
        continue;
      }
      if (/\s/.test(value)) continue;
      try {
        const resolved = new URL(value, baseURI);
        if (resolved.protocol === "http:" || resolved.protocol === "https:") {
          urls.push(resolved.href);
        }
      } catch (_) {}
    }
    return urls;
  }

  const api = {
    matchesThumbnailPattern,
    parseContentLength,
    parseTotalSize,
    parseContentType,
    isVideoResponse,
    resolvePageHost,
    decideOnBeforeRequest,
    decideOnHeadersReceived,
    parseSrcsetUrls,
    lazySourceUrls
  };

  root.CTLFilter = api;
  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
})(typeof globalThis !== "undefined" ? globalThis : self);
