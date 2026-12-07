(function () {
  "use strict";

  const {
    SETTINGS_KEY,
    normalizeSettings,
    extractHostname,
    isHostWhitelisted,
    formatBytes
  } = globalThis.CTLSettings;
  const { parseSrcsetUrls } = globalThis.CTLFilter;
  const { t } = globalThis.CTLI18n;

  const BLOCKED_ATTR = "data-ctl-blocked";
  const COMPACT_ATTR = "data-ctl-compact";
  const LOADING_ATTR = "data-ctl-loading";
  const BYPASS_ERROR_ATTR = "data-ctl-bypass-error";
  const FALLBACK_ATTR = "data-ctl-fallback";
  const ORIG_ALT_ATTR = "data-ctl-orig-alt";
  const ORIG_TITLE_ATTR = "data-ctl-orig-title";
  const ORIG_SRC_ATTR = "data-ctl-orig-src";
  const ORIG_SRCSET_ATTR = "data-ctl-orig-srcset";
  const ORIG_SOURCE_SRCSET_ATTR = "data-ctl-orig-source-srcset";
  const STYLE_ID = "ctl-click-to-load-style";

  let pageActive = true;
  let pageHost = extractHostname(document.location ? document.location.href : "");
  const createdObjectUrls = new Set();
  const imgObjectUrlMap = new WeakMap();
  const inFlightChecks = new WeakSet();

  function injectStyles() {
    if (document.getElementById(STYLE_ID)) return;
    const target = document.head || document.documentElement;
    if (!target) return;

    const style = document.createElement("style");
    style.id = STYLE_ID;
    style.textContent = `
      img[${BLOCKED_ATTR}="true"] {
        min-width: 96px !important;
        min-height: 64px !important;
        max-width: 100% !important;
        padding: 10px 12px !important;
        background-color: #f1f3f5 !important;
        border: 2px dashed #868e96 !important;
        border-radius: 8px !important;
        box-sizing: border-box !important;
        cursor: pointer !important;
        color: #343a40 !important;
        font-family: system-ui, -apple-system, sans-serif !important;
        font-size: 13px !important;
        font-weight: 500 !important;
        line-height: 1.4 !important;
        text-align: center !important;
        display: inline-block !important;
        vertical-align: middle !important;
        overflow-wrap: anywhere !important;
        -webkit-tap-highlight-color: rgba(37, 99, 235, 0.2) !important;
      }
      img[${BLOCKED_ATTR}="true"][${COMPACT_ATTR}="true"] {
        min-width: 28px !important;
        min-height: 28px !important;
        padding: 2px 4px !important;
        border-width: 1.5px !important;
        border-radius: 6px !important;
        font-size: 11px !important;
        line-height: 1.2 !important;
      }
      img[${BLOCKED_ATTR}="true"][${LOADING_ATTR}="true"] {
        opacity: 0.7 !important;
        border-color: #2563eb !important;
        background-color: #eff6ff !important;
        color: #1d4ed8 !important;
      }
      @media (prefers-color-scheme: dark) {
        img[${BLOCKED_ATTR}="true"] {
          background-color: #212529 !important;
          border-color: #6c757d !important;
          color: #e9ecef !important;
        }
        img[${BLOCKED_ATTR}="true"][${LOADING_ATTR}="true"] {
          background-color: #1e293b !important;
          border-color: #60a5fa !important;
          color: #93c5fd !important;
        }
      }
    `;
    target.appendChild(style);
  }

  function revokeImageObjectUrl(img) {
    if (!img) return;
    const prev = imgObjectUrlMap.get(img);
    if (!prev) return;
    imgObjectUrlMap.delete(img);
    createdObjectUrls.delete(prev);
    try {
      URL.revokeObjectURL(prev);
    } catch (_) {}
  }

  function isCompactImage(img) {
    const parsePx = (val) => {
      if (!val) return null;
      const trimmed = String(val).trim();
      if (trimmed.endsWith("%")) return null;
      const n = parseFloat(trimmed);
      return Number.isFinite(n) && n > 0 ? n : null;
    };

    const attrW = parsePx(img.getAttribute("width"));
    const attrH = parsePx(img.getAttribute("height"));
    const styleW = img.style ? parsePx(img.style.width) : null;
    const styleH = img.style ? parsePx(img.style.height) : null;

    const w = styleW ?? attrW;
    const h = styleH ?? attrH;
    return (w !== null && w <= 64) || (h !== null && h <= 64);
  }

  function resolveHttpUrl(raw) {
    if (!raw || typeof raw !== "string") return null;
    const trimmed = raw.trim();
    if (!trimmed || trimmed.startsWith("blob:") || trimmed.startsWith("data:")) return null;
    try {
      const resolved = new URL(trimmed, document.baseURI);
      if (resolved.protocol !== "http:" && resolved.protocol !== "https:") return null;
      return resolved.href;
    } catch (_) {
      return null;
    }
  }

  function extractCandidateUrls(img) {
    const urls = [];
    const seen = new Set();
    const add = (raw) => {
      const resolved = resolveHttpUrl(raw);
      if (resolved && !seen.has(resolved)) {
        seen.add(resolved);
        urls.push(resolved);
      }
    };

    const isCurrentlyBlocked = img.getAttribute(BLOCKED_ATTR) === "true";

    // Only prioritize ctlUrl when the element is actively in a blocked placeholder state.
    // Otherwise (e.g. SPA recycling an <img> with a new src), prefer live currentSrc/src.
    if (isCurrentlyBlocked && img.dataset && img.dataset.ctlUrl) {
      add(img.dataset.ctlUrl);
    }

    add(img.currentSrc);
    add(img.getAttribute("src"));

    if (isCurrentlyBlocked) {
      const origSrc = img.getAttribute(ORIG_SRC_ATTR);
      if (origSrc) add(origSrc);
    }

    const srcset =
      img.getAttribute("srcset") || (isCurrentlyBlocked ? img.getAttribute(ORIG_SRCSET_ATTR) : "");
    if (srcset) {
      for (const u of parseSrcsetUrls(srcset, document.baseURI)) {
        add(u);
      }
    }

    const parent = img.parentElement;
    if (parent && parent.tagName === "PICTURE") {
      const sources = parent.querySelectorAll("source");
      for (const source of sources) {
        const sSrcset =
          source.getAttribute("srcset") ||
          (isCurrentlyBlocked ? source.getAttribute(ORIG_SOURCE_SRCSET_ATTR) : "");
        if (sSrcset) {
          for (const u of parseSrcsetUrls(sSrcset, document.baseURI)) {
            add(u);
          }
        }
      }
    }

    return urls;
  }

  function saveOriginalAttributes(img) {
    if (!img.hasAttribute(ORIG_ALT_ATTR)) {
      img.setAttribute(
        ORIG_ALT_ATTR,
        img.hasAttribute("alt") ? img.getAttribute("alt") : "__NONE__"
      );
    }
    if (!img.hasAttribute(ORIG_TITLE_ATTR)) {
      img.setAttribute(
        ORIG_TITLE_ATTR,
        img.hasAttribute("title") ? img.getAttribute("title") : "__NONE__"
      );
    }
    if (!img.hasAttribute(ORIG_SRC_ATTR) && img.hasAttribute("src")) {
      const rawSrc = img.getAttribute("src");
      if (rawSrc && !rawSrc.startsWith("blob:")) {
        img.setAttribute(ORIG_SRC_ATTR, rawSrc);
      }
    }
    if (!img.hasAttribute(ORIG_SRCSET_ATTR) && img.hasAttribute("srcset")) {
      img.setAttribute(ORIG_SRCSET_ATTR, img.getAttribute("srcset"));
    }
  }

  function restoreAltAndTitle(img) {
    if (img.hasAttribute(ORIG_ALT_ATTR)) {
      const origAlt = img.getAttribute(ORIG_ALT_ATTR);
      img.removeAttribute(ORIG_ALT_ATTR);
      if (origAlt === "__NONE__") {
        img.removeAttribute("alt");
      } else {
        img.setAttribute("alt", origAlt);
      }
    }
    if (img.hasAttribute(ORIG_TITLE_ATTR)) {
      const origTitle = img.getAttribute(ORIG_TITLE_ATTR);
      img.removeAttribute(ORIG_TITLE_ATTR);
      if (origTitle === "__NONE__") {
        img.removeAttribute("title");
      } else {
        img.setAttribute("title", origTitle);
      }
    }
  }

  function clearCtlTrackingAttributes(img) {
    img.removeAttribute(BLOCKED_ATTR);
    img.removeAttribute(COMPACT_ATTR);
    img.removeAttribute(LOADING_ATTR);
    img.removeAttribute(FALLBACK_ATTR);
    img.removeAttribute(ORIG_SRC_ATTR);
    img.removeAttribute(ORIG_SRCSET_ATTR);
    if (img.dataset) {
      delete img.dataset.ctlUrl;
      delete img.dataset.ctlSize;
    }
    restoreAltAndTitle(img);
  }

  function disablePictureSources(img) {
    const parent = img.parentElement;
    if (!parent || parent.tagName !== "PICTURE") return;
    parent.querySelectorAll("source").forEach((source) => {
      if (source.hasAttribute("srcset") && !source.hasAttribute(ORIG_SOURCE_SRCSET_ATTR)) {
        source.setAttribute(ORIG_SOURCE_SRCSET_ATTR, source.getAttribute("srcset"));
      }
      source.removeAttribute("srcset");
    });
  }

  function restorePictureSources(img) {
    const parent = img.parentElement;
    if (!parent || parent.tagName !== "PICTURE") return;
    parent.querySelectorAll("source").forEach((source) => {
      if (source.hasAttribute(ORIG_SOURCE_SRCSET_ATTR)) {
        const orig = source.getAttribute(ORIG_SOURCE_SRCSET_ATTR);
        source.removeAttribute(ORIG_SOURCE_SRCSET_ATTR);
        source.setAttribute("srcset", orig);
      }
    });
  }

  function buildPlaceholderLabel(sizeBytes) {
    const sizeText = formatBytes(sizeBytes);
    return sizeText ? t("placeholderTapWithSize", [sizeText]) : t("placeholderTap");
  }

  function markAsBlocked(img, targetUrl, sizeBytes) {
    if (!img || img.tagName !== "IMG") return;
    injectStyles();
    saveOriginalAttributes(img);

    const fullLabel = buildPlaceholderLabel(sizeBytes);
    const compact = isCompactImage(img);

    img.setAttribute(BLOCKED_ATTR, "true");
    if (compact) {
      img.setAttribute(COMPACT_ATTR, "true");
    } else {
      img.removeAttribute(COMPACT_ATTR);
    }
    img.removeAttribute(LOADING_ATTR);
    img.dataset.ctlUrl = targetUrl;
    if (sizeBytes !== null && sizeBytes !== undefined) {
      img.dataset.ctlSize = String(sizeBytes);
    }
    img.setAttribute("alt", compact ? "🖼" : fullLabel);
    img.setAttribute("title", fullLabel);
  }

  async function fallbackToDirectLoad(img, candidateUrls) {
    if (img.getAttribute(FALLBACK_ATTR) === "true") {
      img.removeAttribute(LOADING_ATTR);
      img.setAttribute("alt", t("placeholderRetry"));
      return;
    }

    img.setAttribute(FALLBACK_ATTR, "true");
    const urls =
      candidateUrls && candidateUrls.length > 0 ? candidateUrls : extractCandidateUrls(img);
    if (urls.length === 0) {
      img.removeAttribute(LOADING_ATTR);
      return;
    }

    try {
      await browser.runtime.sendMessage({
        type: "ALLOW_IMAGE_FALLBACK",
        urls
      });
    } catch (_) {
      img.removeAttribute(LOADING_ATTR);
      img.removeAttribute(FALLBACK_ATTR);
      return;
    }

    const origSrcset = img.getAttribute(ORIG_SRCSET_ATTR) || img.getAttribute("srcset");
    const origSrc = img.getAttribute(ORIG_SRC_ATTR) || img.dataset.ctlUrl || urls[0];

    restorePictureSources(img);
    clearCtlTrackingAttributes(img);

    if (origSrcset) {
      img.removeAttribute("srcset");
      img.setAttribute("srcset", origSrcset);
    }
    if (origSrc) {
      img.removeAttribute("src");
      img.setAttribute("src", origSrc);
    }
  }

  function applyBlobWithFallback(img, blob, targetUrl, candidateUrls) {
    saveOriginalAttributes(img);
    disablePictureSources(img);
    revokeImageObjectUrl(img);

    const objectUrl = URL.createObjectURL(blob);
    createdObjectUrls.add(objectUrl);
    imgObjectUrlMap.set(img, objectUrl);

    const onLoad = () => {
      cleanup();
      clearCtlTrackingAttributes(img);
    };

    const onError = (e) => {
      if (e && typeof e.stopImmediatePropagation === "function") {
        e.stopImmediatePropagation();
      }
      cleanup();
      revokeImageObjectUrl(img);
      // Likely blocked by strict site CSP (img-src without blob:). Fall back to Way A cleanly.
      fallbackToDirectLoad(img, candidateUrls);
    };

    const cleanup = () => {
      img.removeEventListener("load", onLoad);
      img.removeEventListener("error", onError);
    };

    img.addEventListener("load", onLoad, { once: true });
    img.addEventListener("error", onError, { once: true });

    img.setAttribute(LOADING_ATTR, "true");
    img.removeAttribute("srcset");
    img.src = objectUrl;
  }

  async function loadBlockedImage(img) {
    if (!img || img.getAttribute(LOADING_ATTR) === "true") return;

    const candidateUrls = extractCandidateUrls(img);
    const targetUrl = (img.dataset && img.dataset.ctlUrl) || candidateUrls[0];
    if (!targetUrl) return;

    img.setAttribute(LOADING_ATTR, "true");
    if (img.getAttribute(COMPACT_ATTR) !== "true") {
      img.setAttribute("alt", t("placeholderLoading"));
    }

    try {
      const res = await browser.runtime.sendMessage({
        type: "FETCH_AND_CACHE_IMAGE",
        url: targetUrl,
        referrer: document.location.href
      });

      if (res && res.ok && res.blob) {
        applyBlobWithFallback(img, res.blob, targetUrl, candidateUrls);
        return;
      }

      if (res && res.fallbackSuggested) {
        await fallbackToDirectLoad(img, candidateUrls);
        return;
      }
    } catch (_) {
      // Fall through to retryable error state.
    }

    img.removeAttribute(LOADING_ATTR);
    const retryText = t("placeholderRetry");
    img.setAttribute("alt", img.getAttribute(COMPACT_ATTR) === "true" ? "⚠️" : retryText);
    img.setAttribute("title", retryText);
  }

  async function inspectFailedImage(img, fromErrorEvent) {
    if (!img || img.tagName !== "IMG") return;
    if (img.getAttribute(BLOCKED_ATTR) === "true") return;
    if (img.getAttribute(LOADING_ATTR) === "true") return;
    if (inFlightChecks.has(img)) return;

    // Clean up any stale object URL if this <img> was recycled by an SPA with a new HTTP src.
    revokeImageObjectUrl(img);

    const candidateUrls = extractCandidateUrls(img);
    if (candidateUrls.length === 0) return;

    inFlightChecks.add(img);
    try {
      const res = await browser.runtime.sendMessage({
        type: "CHECK_BLOCKED",
        url: candidateUrls[0],
        candidateUrls
      });

      if (res && res.blocked) {
        if (res.reason === "cached" && res.blob) {
          applyBlobWithFallback(img, res.blob, res.url || candidateUrls[0], candidateUrls);
        } else {
          markAsBlocked(img, res.url || candidateUrls[0], res.sizeBytes);
        }
        return;
      }

      // Not blocked by our extension (genuine 404/network error).
      // Re-dispatch error synchronously so site fallbacks (e.g. .webp -> .jpg) still run.
      if (fromErrorEvent) {
        img.setAttribute(BYPASS_ERROR_ATTR, "true");
        try {
          img.dispatchEvent(new Event("error", { bubbles: false }));
        } finally {
          img.removeAttribute(BYPASS_ERROR_ATTR);
        }
      }
    } catch (_) {
      // Ignore messaging failures during page teardown.
    } finally {
      inFlightChecks.delete(img);
    }
  }

  // Capture-phase error listener intercepts blocked <img> errors before site scripts rewrite src.
  document.addEventListener(
    "error",
    (e) => {
      if (!pageActive) return;
      const img = e.target;
      if (!img || img.tagName !== "IMG") return;
      if (img.getAttribute(BYPASS_ERROR_ATTR) === "true") return;
      if (img.getAttribute(LOADING_ATTR) === "true") return;
      if (img.getAttribute(BLOCKED_ATTR) === "true") {
        e.stopImmediatePropagation();
        return;
      }

      const rawSrc = img.currentSrc || img.getAttribute("src") || "";
      if (rawSrc.startsWith("blob:") || rawSrc.startsWith("data:")) return;

      const candidates = extractCandidateUrls(img);
      if (candidates.length === 0) return;

      // Pause site error handlers while we check whether our extension blocked this URL.
      e.stopImmediatePropagation();
      inspectFailedImage(img, true);
    },
    true
  );

  // Tap/click on a blocked placeholder loads the image instead of navigating parent links.
  document.addEventListener(
    "click",
    (e) => {
      const target = e.target;
      if (!target || typeof target.closest !== "function") return;
      const img = target.closest(`img[${BLOCKED_ATTR}="true"]`);
      if (!img) return;

      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();

      loadBlockedImage(img);
    },
    true
  );

  function scanAlreadyFailedImages() {
    if (!pageActive) return;
    document.querySelectorAll("img").forEach((img) => {
      if (
        img.complete &&
        img.naturalWidth === 0 &&
        img.getAttribute(BLOCKED_ATTR) !== "true" &&
        img.getAttribute(LOADING_ATTR) !== "true"
      ) {
        inspectFailedImage(img, false);
      }
    });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", scanAlreadyFailedImages, { once: true });
  } else {
    scanAlreadyFailedImages();
  }

  // Query initial page state (enabled + whitelist) from background.
  browser.runtime
    .sendMessage({ type: "GET_PAGE_STATE" })
    .then((state) => {
      if (!state) return;
      if (state.host) pageHost = state.host;
      if (typeof state.enabled === "boolean") {
        pageActive = state.enabled;
      }
    })
    .catch(() => {});

  // Keep pageActive synchronized if the user toggles the master switch or whitelist in Popup/Options.
  if (browser.storage && browser.storage.onChanged) {
    browser.storage.onChanged.addListener((changes, area) => {
      if (area !== "local" || !changes[SETTINGS_KEY] || !changes[SETTINGS_KEY].newValue) return;
      const next = normalizeSettings(changes[SETTINGS_KEY].newValue);
      pageActive = next.enabled && !isHostWhitelisted(pageHost, next.whitelistedHosts);
    });
  }

  function refreshInlineBackgroundImages() {
    document.querySelectorAll('[style*="background"]').forEach((el) => {
      const bg = el.style && el.style.backgroundImage;
      if (bg && bg.includes("url(")) {
        el.style.backgroundImage = "none";
        // Force style recalculation so Gecko re-fetches the now-allowed background image.
        void el.offsetHeight;
        el.style.backgroundImage = bg;
      }
    });
  }

  async function loadAllBlockedInDocument() {
    const blockedImgs = Array.from(document.querySelectorAll(`img[${BLOCKED_ATTR}="true"]`));
    const BATCH_SIZE = 4;
    for (let i = 0; i < blockedImgs.length; i += BATCH_SIZE) {
      const batch = blockedImgs.slice(i, i + BATCH_SIZE);
      await Promise.all(batch.map((img) => loadBlockedImage(img)));
    }
    return blockedImgs.length;
  }

  // Handle commands from Popup ("Load all images on this page").
  browser.runtime.onMessage.addListener((message) => {
    if (!message || typeof message.type !== "string") return undefined;

    if (message.type === "LOAD_ALL_IMAGES") {
      // Subframes also load their blocked images, without racing the top-frame response.
      if (window !== window.top) {
        loadAllBlockedInDocument().then(() => refreshInlineBackgroundImages());
        return undefined;
      }

      return (async () => {
        const imgCount = await loadAllBlockedInDocument();
        let extraCount = 0;
        try {
          const releaseRes = await browser.runtime.sendMessage({
            type: "ALLOW_TAB_BLOCKED_URLS"
          });
          if (releaseRes && Array.isArray(releaseRes.allowedUrls) && releaseRes.allowedUrls.length > 0) {
            extraCount = releaseRes.allowedUrls.length;
            refreshInlineBackgroundImages();
          }
        } catch (_) {}
        return { ok: true, count: imgCount + extraCount };
      })();
    }

    return undefined;
  });

  // Clean up object URLs on page unload.
  window.addEventListener("pagehide", () => {
    for (const url of createdObjectUrls) {
      try {
        URL.revokeObjectURL(url);
      } catch (_) {}
    }
    createdObjectUrls.clear();
  });
})();
