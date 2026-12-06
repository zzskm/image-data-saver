(function () {
  "use strict";

  const { formatBytes } = globalThis.CTLSettings;
  const { parseSrcsetUrls } = globalThis.CTLFilter;

  const BLOCKED_ATTR = "data-ctl-blocked";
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
  const createdObjectUrls = new Set();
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
        -webkit-tap-highlight-color: rgba(37, 99, 235, 0.2) !important;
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

    if (img.dataset && img.dataset.ctlUrl) add(img.dataset.ctlUrl);
    add(img.currentSrc);
    add(img.getAttribute("src"));

    const origSrc = img.getAttribute(ORIG_SRC_ATTR);
    if (origSrc) add(origSrc);

    const srcset = img.getAttribute("srcset") || img.getAttribute(ORIG_SRCSET_ATTR);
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
          source.getAttribute("srcset") || source.getAttribute(ORIG_SOURCE_SRCSET_ATTR);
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
      img.setAttribute(ORIG_ALT_ATTR, img.hasAttribute("alt") ? img.getAttribute("alt") : "__NONE__");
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
    return sizeText ? `🖼 탭하여 이미지 보기 (${sizeText})` : "🖼 탭하여 이미지 보기";
  }

  function markAsBlocked(img, targetUrl, sizeBytes) {
    if (!img || img.tagName !== "IMG") return;
    injectStyles();
    saveOriginalAttributes(img);

    const label = buildPlaceholderLabel(sizeBytes);
    img.setAttribute(BLOCKED_ATTR, "true");
    img.removeAttribute(LOADING_ATTR);
    img.dataset.ctlUrl = targetUrl;
    if (sizeBytes !== null && sizeBytes !== undefined) {
      img.dataset.ctlSize = String(sizeBytes);
    }
    img.setAttribute("alt", label);
    img.setAttribute("title", label);
  }

  async function fallbackToDirectLoad(img, candidateUrls) {
    if (img.getAttribute(FALLBACK_ATTR) === "true") {
      img.removeAttribute(LOADING_ATTR);
      img.setAttribute("alt", "⚠️ 불러오기 실패 · 다시 탭");
      return;
    }

    img.setAttribute(FALLBACK_ATTR, "true");
    const urls = candidateUrls && candidateUrls.length > 0 ? candidateUrls : extractCandidateUrls(img);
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

    img.removeAttribute(BLOCKED_ATTR);
    img.removeAttribute(LOADING_ATTR);
    restoreAltAndTitle(img);
    restorePictureSources(img);

    const origSrcset = img.getAttribute(ORIG_SRCSET_ATTR) || img.getAttribute("srcset");
    const origSrc = img.getAttribute(ORIG_SRC_ATTR) || img.dataset.ctlUrl || urls[0];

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

    const objectUrl = URL.createObjectURL(blob);
    createdObjectUrls.add(objectUrl);

    const onLoad = () => {
      cleanup();
      img.removeAttribute(BLOCKED_ATTR);
      img.removeAttribute(LOADING_ATTR);
      restoreAltAndTitle(img);
    };

    const onError = (e) => {
      if (e && typeof e.stopImmediatePropagation === "function") {
        e.stopImmediatePropagation();
      }
      cleanup();
      try {
        URL.revokeObjectURL(objectUrl);
      } catch (_) {}
      createdObjectUrls.delete(objectUrl);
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
    const targetUrl = img.dataset.ctlUrl || candidateUrls[0];
    if (!targetUrl) return;

    img.setAttribute(LOADING_ATTR, "true");
    img.setAttribute("alt", "⏳ 이미지 불러오는 중...");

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
    img.setAttribute("alt", "⚠️ 불러오기 실패 · 다시 탭");
  }

  async function inspectFailedImage(img, fromErrorEvent) {
    if (!img || img.tagName !== "IMG") return;
    if (img.getAttribute(BLOCKED_ATTR) === "true") return;
    if (img.getAttribute(LOADING_ATTR) === "true") return;
    if (inFlightChecks.has(img)) return;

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
      // Re-dispatch error so the site's own error handlers (e.g. .webp -> .jpg fallback) still run.
      if (fromErrorEvent) {
        img.setAttribute(BYPASS_ERROR_ATTR, "true");
        try {
          img.dispatchEvent(new Event("error", { bubbles: false }));
        } finally {
          Promise.resolve().then(() => img.removeAttribute(BYPASS_ERROR_ATTR));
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
      if (state && typeof state.enabled === "boolean") {
        pageActive = state.enabled;
      }
    })
    .catch(() => {});

  // Handle commands from Popup ("Load all images on this page").
  browser.runtime.onMessage.addListener((message) => {
    if (!message || typeof message.type !== "string") return undefined;

    if (message.type === "LOAD_ALL_IMAGES") {
      return (async () => {
        const blockedImgs = Array.from(document.querySelectorAll(`img[${BLOCKED_ATTR}="true"]`));
        const BATCH_SIZE = 4;
        for (let i = 0; i < blockedImgs.length; i += BATCH_SIZE) {
          const batch = blockedImgs.slice(i, i + BATCH_SIZE);
          await Promise.all(batch.map((img) => loadBlockedImage(img)));
        }
        return { ok: true, count: blockedImgs.length };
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
