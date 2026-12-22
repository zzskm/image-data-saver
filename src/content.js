(function () {
  "use strict";

  const {
    SETTINGS_KEY,
    normalizeSettings,
    extractHostname,
    isHostWhitelisted,
    formatBytes
  } = globalThis.CTLSettings;
  const { parseSrcsetUrls, largestSrcsetUrl, lazySourceUrls } = globalThis.CTLFilter;
  const { t } = globalThis.CTLI18n;
  const PH = globalThis.CTLPlaceholder;

  const BLOCKED_ATTR = "data-ctl-blocked";
  const COMPACT_ATTR = "data-ctl-compact";
  const LOADING_ATTR = "data-ctl-loading";
  const PLAIN_ATTR = "data-ctl-plain";
  const BYPASS_ERROR_ATTR = "data-ctl-bypass-error";
  const FALLBACK_ATTR = "data-ctl-fallback";
  const ORIG_ALT_ATTR = "data-ctl-orig-alt";
  const ORIG_TITLE_ATTR = "data-ctl-orig-title";
  const ORIG_SRC_ATTR = "data-ctl-orig-src";
  const ORIG_SRCSET_ATTR = "data-ctl-orig-srcset";
  const ORIG_SOURCE_SRCSET_ATTR = "data-ctl-orig-source-srcset";
  const ORIG_SOURCE_SRC_ATTR = "data-ctl-orig-source-src";
  const ORIG_POSTER_ATTR = "data-ctl-orig-poster";
  const ORIG_CONTROLS_ATTR = "data-ctl-orig-controls";
  const SIZING_ATTR = "data-ctl-sizing";
  const VIEW_ALL_ATTR = "data-ctl-view-all";
  const NONE = "__NONE__";
  const STYLE_ID = "ctl-click-to-load-style";
  const AR_PROP = "--ctl-ar";
  const BG_PROP = "--ctl-bg";
  const SIZING_AR_PROP = "--ctl-sizing-ar";
  const NETWORK_NO_SOURCE = 3;
  // A tap this recent on a player counts as asking for the video its load then turns out to be.
  const TAP_INTENT_MS = 5000;

  let pageActive = true;
  let lastTap = null; // { target, at }
  let pageHost = extractHostname(document.location ? document.location.href : "");
  const createdObjectUrls = new Set();
  const objectUrlByElement = new WeakMap();
  const loadedMetaByElement = new WeakMap(); // element -> { url, contentType, sizeBytes, filename }
  const inFlightChecks = new WeakSet();
  const placeholders = new WeakMap(); // element -> placeholder state
  let resizeObserver = null;
  let viewAllAllowed = false; // the setting, once the background has answered
  let viewAllWanted = false; // this page has had an image held back
  let viewAllHost = null;

  function injectStyles() {
    if (document.getElementById(STYLE_ID)) return;
    const target = document.head || document.documentElement;
    if (!target) return;

    const blocked = `[${BLOCKED_ATTR}="true"]`;
    const plain = `img${blocked}[${PLAIN_ATTR}="true"]`;
    const style = document.createElement("style");
    style.id = STYLE_ID;
    style.textContent = `
      video[${SIZING_ATTR}="true"] {
        aspect-ratio: var(${SIZING_AR_PROP}) !important;
      }
      img${blocked}, video${blocked} {
        cursor: pointer !important;
        max-width: 100% !important;
        object-fit: fill !important;
        object-position: 50% 50% !important;
        -webkit-tap-highlight-color: rgba(61, 102, 144, 0.2) !important;
      }
      video${blocked} {
        aspect-ratio: var(${AR_PROP}, 16 / 9) !important;
        background-color: var(${BG_PROP}, #eef2f5) !important;
      }
      ${plain} {
        aspect-ratio: var(${AR_PROP}, 1 / 1) !important;
        min-width: 96px !important;
        min-height: 64px !important;
        padding: 10px 12px !important;
        background-color: #eef2f5 !important;
        border: 2px dashed #4f7193 !important;
        border-radius: 8px !important;
        box-sizing: border-box !important;
        color: #17232e !important;
        font-family: system-ui, -apple-system, sans-serif !important;
        font-size: 13px !important;
        font-weight: 500 !important;
        line-height: 1.4 !important;
        text-align: center !important;
        display: inline-block !important;
        vertical-align: middle !important;
        overflow-wrap: anywhere !important;
      }
      ${plain}[${COMPACT_ATTR}="true"] {
        min-width: 28px !important;
        min-height: 28px !important;
        padding: 2px 4px !important;
        border-width: 1.5px !important;
        border-radius: 6px !important;
        font-size: 11px !important;
        line-height: 1.2 !important;
      }
      ${plain}[${LOADING_ATTR}="true"] {
        border-style: solid !important;
        border-color: #3d6690 !important;
        color: #2f5478 !important;
      }
      @media (prefers-color-scheme: dark) {
        ${plain} {
          background-color: #1a2229 !important;
          border-color: #8fa9c2 !important;
          color: #e7edf1 !important;
        }
        ${plain}[${LOADING_ATTR}="true"] {
          border-color: #93b8dc !important;
          color: #b3cde8 !important;
        }
      }
    `;
    target.appendChild(style);
  }

  // ---------------------------------------------------------------------------
  // Small helpers
  // ---------------------------------------------------------------------------

  function isRealUrl(raw) {
    if (!raw || typeof raw !== "string") return false;
    const trimmed = raw.trim();
    return Boolean(trimmed) && !/^(blob|data):/i.test(trimmed);
  }

  function resolveHttpUrl(raw) {
    if (!isRealUrl(raw)) return null;
    try {
      const resolved = new URL(raw.trim(), document.baseURI);
      if (resolved.protocol !== "http:" && resolved.protocol !== "https:") return null;
      return resolved.href;
    } catch (_) {
      return null;
    }
  }

  function childSources(media) {
    return Array.from(media.children).filter((child) => child.tagName === "SOURCE");
  }

  function revokeObjectUrlFor(el) {
    if (!el) return;
    loadedMetaByElement.delete(el);
    const prev = objectUrlByElement.get(el);
    if (!prev) return;
    objectUrlByElement.delete(el);
    createdObjectUrls.delete(prev);
    try {
      URL.revokeObjectURL(prev);
    } catch (_) {}
  }

  function ensureBlobType(blob, contentType) {
    if (!blob || !contentType || blob.type === contentType) return blob;
    try {
      return blob.slice(0, blob.size, contentType);
    } catch (_) {
      return blob;
    }
  }

  function createObjectUrlFor(el, blob, meta) {
    revokeObjectUrlFor(el);
    const typedBlob = ensureBlobType(blob, meta && meta.contentType);
    const objectUrl = URL.createObjectURL(typedBlob);
    createdObjectUrls.add(objectUrl);
    objectUrlByElement.set(el, objectUrl);
    if (meta && meta.url) {
      loadedMetaByElement.set(el, {
        url: meta.url,
        contentType: meta.contentType || typedBlob.type || "",
        sizeBytes: typeof meta.sizeBytes === "number" ? meta.sizeBytes : typedBlob.size || null,
        filename: meta.filename || ""
      });
    }
    return objectUrl;
  }

  function redispatchError(target) {
    target.setAttribute(BYPASS_ERROR_ATTR, "true");
    try {
      target.dispatchEvent(new Event("error", { bubbles: false }));
    } finally {
      target.removeAttribute(BYPASS_ERROR_ATTR);
    }
  }

  function hasTransientUserActivation() {
    try {
      const activation = navigator.userActivation;
      return Boolean(activation && activation.isActive);
    } catch (_) {
      return false;
    }
  }

  function playQuietly(video) {
    try {
      const p = video.play();
      if (p && typeof p.catch === "function") p.catch(() => {});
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

  // The placeholder is drawn to match what is behind it: the first ancestor with an
  // opaque background decides, then the page's own color-scheme.
  const darkByParent = new WeakMap(); // parent -> { dark, at }
  const DARK_CACHE_MS = 2000;

  function isDarkContext(el) {
    const parent = el.parentElement;
    const hit = parent ? darkByParent.get(parent) : null;
    if (hit && Date.now() - hit.at < DARK_CACHE_MS) return hit.dark;
    const dark = readDarkContext(el);
    if (parent) darkByParent.set(parent, { dark, at: Date.now() });
    return dark;
  }

  // Walking ancestors costs a style lookup each; a gallery of 100 images shares one parent.
  function readDarkContext(el) {
    try {
      let node = el.parentElement;
      for (let depth = 0; node && depth < 32; depth++, node = node.parentElement) {
        const color = PH.parseCssColor(getComputedStyle(node).backgroundColor);
        if (color && color.a >= 0.5) return PH.isDarkColor(color);
      }
      const rootEl = document.documentElement;
      const scheme = rootEl ? getComputedStyle(rootEl).colorScheme || "" : "";
      return /\bdark\b/.test(scheme) && window.matchMedia("(prefers-color-scheme: dark)").matches;
    } catch (_) {
      return false;
    }
  }

  // Dimensions the page declared for the element (attributes only; CSS sizes apply on their own).
  function readDeclaredSize(el) {
    const width =
      PH.parseDimension(el.getAttribute("width")) ?? PH.parseDimension(el.getAttribute("data-width"));
    const height =
      PH.parseDimension(el.getAttribute("height")) ??
      PH.parseDimension(el.getAttribute("data-height"));
    return { width, height };
  }

  // ---------------------------------------------------------------------------
  // Original attribute bookkeeping
  // ---------------------------------------------------------------------------

  function saveOriginalAttributes(el) {
    if (el.tagName === "IMG" && !el.hasAttribute(ORIG_ALT_ATTR)) {
      el.setAttribute(ORIG_ALT_ATTR, el.hasAttribute("alt") ? el.getAttribute("alt") : NONE);
    }
    if (!el.hasAttribute(ORIG_TITLE_ATTR)) {
      el.setAttribute(ORIG_TITLE_ATTR, el.hasAttribute("title") ? el.getAttribute("title") : NONE);
    }
    // Always keep the newest real URL: the page may have swapped it since we last saw it.
    const rawSrc = el.getAttribute("src");
    if (isRealUrl(rawSrc)) {
      el.setAttribute(ORIG_SRC_ATTR, rawSrc);
    }
    if (el.tagName === "IMG" && el.hasAttribute("srcset")) {
      el.setAttribute(ORIG_SRCSET_ATTR, el.getAttribute("srcset"));
    }
  }

  function restoreAltAndTitle(el) {
    for (const [attr, orig] of [
      ["alt", ORIG_ALT_ATTR],
      ["title", ORIG_TITLE_ATTR]
    ]) {
      if (!el.hasAttribute(orig)) continue;
      const value = el.getAttribute(orig);
      el.removeAttribute(orig);
      if (value === NONE) {
        el.removeAttribute(attr);
      } else {
        el.setAttribute(attr, value);
      }
    }
  }

  function clearCtlTrackingAttributes(el) {
    teardownPlaceholder(el);
    el.removeAttribute(BLOCKED_ATTR);
    el.removeAttribute(LOADING_ATTR);
    el.removeAttribute(FALLBACK_ATTR);
    el.removeAttribute(ORIG_SRC_ATTR);
    el.removeAttribute(ORIG_SRCSET_ATTR);
    if (el.dataset) {
      delete el.dataset.ctlUrl;
      delete el.dataset.ctlSize;
    }
    restoreAltAndTitle(el);
  }

  function disablePictureSources(img) {
    const parent = img.parentElement;
    if (!parent || parent.tagName !== "PICTURE") return;
    parent.querySelectorAll("source").forEach((source) => {
      if (source.hasAttribute("srcset")) {
        source.setAttribute(ORIG_SOURCE_SRCSET_ATTR, source.getAttribute("srcset"));
        source.removeAttribute("srcset");
      }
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

  // ---------------------------------------------------------------------------
  // Placeholder rendering
  //
  // A blocked <img> gets a generated SVG as its src; a blocked <video> gets it as its
  // poster. The SVG's natural size is the element's declared size (or square / 16:9),
  // so the page's own CSS lays it out like the real media. Once the box is measured,
  // the SVG is redrawn at that size so text stays crisp and readable.
  // ---------------------------------------------------------------------------

  function placeholderLabels(ph) {
    const size = formatBytes(ph.sizeBytes);
    const format = PH.describeFormat(ph.contentType, ph.url);
    return {
      size: [size, format].filter(Boolean).join(" · "),
      short: size || format,
      action: t(ph.kind === "video" ? "phTapVideo" : "phTapImage"),
      loading: t("phLoading"),
      retry: t("phRetry")
    };
  }

  function updateA11yText(el, ph) {
    const size = formatBytes(ph.sizeBytes);
    let text;
    if (ph.state === "loading") {
      text = t("placeholderLoading");
    } else if (ph.state === "error") {
      text = t("placeholderRetry");
    } else if (ph.kind === "video") {
      text = size ? t("placeholderVideoTapWithSize", [size]) : t("placeholderVideoTap");
    } else {
      text = size ? t("placeholderTapWithSize", [size]) : t("placeholderTap");
    }

    if (el.tagName === "IMG") {
      const compactPlain = ph.plain && el.getAttribute(COMPACT_ATTR) === "true";
      // A tiny box only fits a word, like the compact SVG: the size, else the format.
      const short = size || PH.describeFormat(ph.contentType, ph.url) || "IMG";
      el.setAttribute("alt", compactPlain ? (ph.state === "error" ? "!" : short) : text);
    }
    el.setAttribute("title", text);
  }

  // An iframe sized to its content is as tall as the image itself; the screen is the limit there.
  function visibleHeight() {
    const inner = window.innerHeight;
    if (window === window.top) return inner;
    const screenHeight = window.screen ? window.screen.availHeight : 0;
    return screenHeight > 0 ? Math.min(inner, screenHeight) : inner;
  }

  function renderPlaceholder(el, ph, force) {
    if (ph.plain) return;
    const attr = ph.kind === "video" ? "poster" : "src";
    const current = el.getAttribute(attr);
    // Only redraw over our own placeholder unless the caller owns the element right now.
    if (!force && (!PH.isPlaceholderUrl(current) || (attr === "src" && el.hasAttribute("srcset")))) {
      return;
    }
    const box = ph.box || { w: ph.intrinsic.width, h: ph.intrinsic.height };
    const viewportHeight = visibleHeight();
    const url = PH.buildPlaceholderDataUrl({
      kind: ph.kind,
      state: ph.state,
      dark: ph.dark,
      width: ph.intrinsic.width,
      height: ph.intrinsic.height,
      boxWidth: box.w,
      boxHeight: box.h,
      viewportHeight,
      text: placeholderLabels(ph)
    });
    ph.rendered = { w: box.w, h: box.h, viewportHeight };
    if (current !== url) el.setAttribute(attr, url);
  }

  function onPlaceholderResize(entries) {
    for (const entry of entries) {
      const el = entry.target;
      const ph = placeholders.get(el);
      if (!ph || ph.plain || !el.isConnected) {
        resizeObserver.unobserve(el);
        continue;
      }
      const w = entry.contentRect.width;
      const h = entry.contentRect.height;
      if (w < 1 || h < 1) continue;
      ph.box = { w, h };
      if (ph.rendered && Math.abs(ph.rendered.w - w) < 0.75 && Math.abs(ph.rendered.h - h) < 0.75) {
        continue;
      }
      renderPlaceholder(el, ph, false);
    }
  }

  // Labels on tall placeholders are one screen apart, so a rotated phone or a resized window
  // needs them redrawn. Mobile toolbars sliding in and out change the height too little to matter.
  let respaceTimer = 0;
  window.addEventListener("resize", () => {
    clearTimeout(respaceTimer);
    respaceTimer = setTimeout(() => {
      const height = visibleHeight();
      document.querySelectorAll(`[${BLOCKED_ATTR}="true"]`).forEach((el) => {
        const ph = placeholders.get(el);
        if (!ph || !ph.rendered) return;
        const before = ph.rendered.viewportHeight;
        if (Math.abs(height - before) >= before * 0.15) renderPlaceholder(el, ph, false);
      });
    }, 200);
  });

  function observePlaceholderSize(el) {
    if (typeof ResizeObserver !== "function") return;
    if (!resizeObserver) resizeObserver = new ResizeObserver(onPlaceholderResize);
    try {
      resizeObserver.observe(el);
    } catch (_) {}
  }

  function showPlaceholder(el, { kind, url, sizeBytes, contentType, state }) {
    injectStyles();
    let ph = placeholders.get(el);
    if (!ph) {
      ph = {
        kind,
        url: "",
        sizeBytes: null,
        contentType: "",
        state: "blocked",
        intrinsic: null,
        box: null,
        rendered: null,
        dark: false,
        plain: false
      };
      placeholders.set(el, ph);
    }
    if (url && url !== ph.url) {
      ph.url = url;
      ph.sizeBytes = null;
      ph.contentType = "";
    }
    if (sizeBytes !== null && sizeBytes !== undefined) ph.sizeBytes = sizeBytes;
    if (contentType) ph.contentType = contentType;
    ph.kind = kind;
    ph.state = state || "blocked";
    const declared = readDeclaredSize(el);
    ph.intrinsic = PH.resolveIntrinsicSize(kind, declared.width, declared.height);
    ph.dark = isDarkContext(el);

    el.setAttribute(BLOCKED_ATTR, "true");
    if (ph.url) el.dataset.ctlUrl = ph.url;
    if (ph.sizeBytes !== null) el.dataset.ctlSize = String(ph.sizeBytes);

    if (kind === "video" && el.style) {
      el.style.setProperty(AR_PROP, `${ph.intrinsic.width} / ${ph.intrinsic.height}`);
      el.style.setProperty(BG_PROP, PH.PALETTES[ph.dark ? "dark" : "light"].bg);
    }

    if (ph.plain) {
      el.setAttribute(COMPACT_ATTR, isCompactImage(el) ? "true" : "false");
    }
    updateA11yText(el, ph);
    renderPlaceholder(el, ph, true);
    if (!ph.plain) observePlaceholderSize(el);
  }

  function setPlaceholderState(el, state) {
    const ph = placeholders.get(el);
    if (!ph) return;
    ph.state = state;
    updateA11yText(el, ph);
    renderPlaceholder(el, ph, true);
  }

  // The page's CSP refused our data: image. Fall back to the styled alt-text box.
  function switchToPlainPlaceholder(img, ph) {
    ph.plain = true;
    if (resizeObserver) resizeObserver.unobserve(img);
    img.setAttribute(PLAIN_ATTR, "true");
    img.setAttribute(COMPACT_ATTR, isCompactImage(img) ? "true" : "false");
    if (img.style) {
      img.style.setProperty(AR_PROP, `${ph.intrinsic.width} / ${ph.intrinsic.height}`);
    }
    img.removeAttribute("src");
    updateA11yText(img, ph);
  }

  function teardownPlaceholder(el) {
    if (!placeholders.has(el)) return;
    placeholders.delete(el);
    if (resizeObserver) resizeObserver.unobserve(el);
    el.removeAttribute(PLAIN_ATTR);
    el.removeAttribute(COMPACT_ATTR);
    if (el.style) {
      el.style.removeProperty(AR_PROP);
      el.style.removeProperty(BG_PROP);
    }
  }

  // ---------------------------------------------------------------------------
  // Images
  // ---------------------------------------------------------------------------

  function extractCandidateUrls(img) {
    const urls = new Set();
    const add = (raw) => {
      const resolved = resolveHttpUrl(raw);
      if (resolved) urls.add(resolved);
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
      add(img.getAttribute(ORIG_SRC_ATTR));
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

    return Array.from(urls);
  }

  function markImageBlocked(img, targetUrl, sizeBytes, contentType, state) {
    if (!img || img.tagName !== "IMG") return;
    saveOriginalAttributes(img);
    // srcset and <picture> sources would win over our placeholder src.
    disablePictureSources(img);
    img.removeAttribute("srcset");
    img.removeAttribute(LOADING_ATTR);
    showPlaceholder(img, {
      kind: "image",
      url: targetUrl,
      sizeBytes,
      contentType,
      state: state || "blocked"
    });
    wantViewAllButton();
  }

  // `temporary` is for a download that failed for now (offline, server busy): the URL is let
  // through for this page only, not on every later visit.
  async function fallbackToDirectLoad(img, candidateUrls, temporary) {
    if (img.getAttribute(FALLBACK_ATTR) === "true") {
      markImageBlocked(img, img.dataset.ctlUrl || (candidateUrls && candidateUrls[0]), null, "", "error");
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
        urls,
        temporary: Boolean(temporary)
      });
    } catch (_) {
      img.removeAttribute(FALLBACK_ATTR);
      img.removeAttribute(LOADING_ATTR);
      setPlaceholderState(img, "error");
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

  function applyBlobWithFallback(img, blob, candidateUrls, meta) {
    saveOriginalAttributes(img);
    disablePictureSources(img);

    const objectUrl = createObjectUrlFor(img, blob, meta);
    const isCurrent = () => img.getAttribute("src") === objectUrl;

    const onLoad = () => {
      if (!isCurrent()) return;
      cleanup();
      clearCtlTrackingAttributes(img);
    };

    const onError = (e) => {
      if (!isCurrent()) return;
      if (e && typeof e.stopImmediatePropagation === "function") {
        e.stopImmediatePropagation();
      }
      cleanup();
      revokeObjectUrlFor(img);
      // Likely blocked by strict site CSP (img-src without blob:). Fall back to Way A cleanly.
      fallbackToDirectLoad(img, candidateUrls);
    };

    const cleanup = () => {
      img.removeEventListener("load", onLoad);
      img.removeEventListener("error", onError);
    };

    img.addEventListener("load", onLoad);
    img.addEventListener("error", onError);

    img.setAttribute(LOADING_ATTR, "true");
    img.removeAttribute("srcset");
    img.src = objectUrl;
    wantViewAllButton();
  }

  async function loadBlockedImage(img) {
    if (!img || img.getAttribute(LOADING_ATTR) === "true") return;

    const candidateUrls = extractCandidateUrls(img);
    const targetUrl = (img.dataset && img.dataset.ctlUrl) || candidateUrls[0];
    if (!targetUrl) return;

    img.setAttribute(LOADING_ATTR, "true");
    setPlaceholderState(img, "loading");

    try {
      const res = await browser.runtime.sendMessage({
        type: "FETCH_AND_CACHE_IMAGE",
        url: targetUrl,
        referrer: document.location.href
      });

      if (res && res.ok && res.blob) {
        applyBlobWithFallback(img, res.blob, candidateUrls, {
          url: targetUrl,
          contentType: res.contentType,
          sizeBytes: res.size,
          filename: res.filename
        });
        return;
      }

      if (res && res.fallbackSuggested) {
        await fallbackToDirectLoad(img, candidateUrls, res.temporary);
        return;
      }
    } catch (_) {
      // Fall through to retryable error state.
    }

    img.removeAttribute(LOADING_ATTR);
    setPlaceholderState(img, "error");
  }

  async function inspectFailedImage(img, fromErrorEvent) {
    if (!img || img.tagName !== "IMG") return;
    if (img.getAttribute(BLOCKED_ATTR) === "true") return;
    if (img.getAttribute(LOADING_ATTR) === "true") return;
    if (inFlightChecks.has(img)) return;

    // Clean up any stale object URL if this <img> was recycled by an SPA with a new HTTP src.
    revokeObjectUrlFor(img);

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
          applyBlobWithFallback(img, res.blob, candidateUrls, {
            url: res.url || candidateUrls[0],
            contentType: res.contentType,
            sizeBytes: res.sizeBytes,
            filename: res.filename
          });
        } else {
          markImageBlocked(img, res.url || candidateUrls[0], res.sizeBytes, res.contentType);
        }
        return;
      }

      // Not blocked by our extension (genuine 404/network error).
      if (placeholders.has(img)) clearCtlTrackingAttributes(img);
      // Re-dispatch error synchronously so site fallbacks (e.g. .webp -> .jpg) still run.
      if (fromErrorEvent) redispatchError(img);
    } catch (_) {
      // Ignore messaging failures during page teardown.
    } finally {
      inFlightChecks.delete(img);
    }
  }

  // Lazy loaders such as jQuery Lazy Load show a loading image, keep the real URL in
  // data-original, and fetch it in a detached `new Image()` that is copied in only on load.
  // When that fetch is blocked nothing ever reaches this <img>, so the background reports the
  // blocked URLs and the <img> naming one in a lazy attribute gets the placeholder.
  function onUrlsBlocked(urls) {
    if (!pageActive || !Array.isArray(urls) || urls.length === 0) return;
    const blocked = new Set(urls);
    for (const img of Array.from(document.images)) {
      if (img.getAttribute(BLOCKED_ATTR) === "true" || img.getAttribute(LOADING_ATTR) === "true") {
        continue;
      }
      if (inFlightChecks.has(img)) continue;
      const lazyUrl = lazySourceUrls(img.attributes, document.baseURI).find((u) => blocked.has(u));
      if (!lazyUrl) continue;
      // The page put the URL in src/srcset itself: its own error event covers it.
      if (extractCandidateUrls(img).some((u) => blocked.has(u))) continue;
      adoptLazyImage(img, lazyUrl);
    }
  }

  async function adoptLazyImage(img, lazyUrl) {
    inFlightChecks.add(img);
    try {
      const res = await browser.runtime.sendMessage({
        type: "CHECK_BLOCKED",
        url: lazyUrl,
        candidateUrls: [lazyUrl]
      });
      if (!res || !res.blocked) return;
      if (img.getAttribute(BLOCKED_ATTR) === "true" || img.getAttribute(LOADING_ATTR) === "true") {
        return;
      }
      if (extractCandidateUrls(img).includes(lazyUrl)) return;

      const target = res.url || lazyUrl;
      if (res.reason === "cached" && res.blob) {
        applyBlobWithFallback(img, res.blob, [target], {
          url: target,
          contentType: res.contentType,
          sizeBytes: res.sizeBytes,
          filename: res.filename
        });
      } else {
        markImageBlocked(img, target, res.sizeBytes, res.contentType);
      }
      // The src saved so far is the page's loading image; a fallback load needs the real one.
      img.setAttribute(ORIG_SRC_ATTR, target);
    } catch (_) {
      // Ignore messaging failures during page teardown.
    } finally {
      inFlightChecks.delete(img);
    }
  }

  // The page assigned a new URL to an image we were showing a placeholder for.
  function reinspectBlockedElement(el, target) {
    el.removeAttribute(BLOCKED_ATTR);
    if (el.dataset) {
      delete el.dataset.ctlUrl;
      delete el.dataset.ctlSize;
    }
    if (el.tagName === "IMG") {
      inspectFailedImage(el, true);
    } else {
      inspectFailedMedia(el, target, true);
    }
  }

  function onImageError(e, img) {
    if (img.getAttribute(BYPASS_ERROR_ATTR) === "true") return;
    if (img.getAttribute(LOADING_ATTR) === "true") return;

    const rawSrc = img.getAttribute("src") || "";
    if (img.getAttribute(BLOCKED_ATTR) === "true") {
      e.stopImmediatePropagation();
      const ph = placeholders.get(img);
      if (ph && !ph.plain && PH.isPlaceholderUrl(rawSrc)) {
        switchToPlainPlaceholder(img, ph);
      } else if (pageActive && isRealUrl(img.currentSrc || rawSrc)) {
        reinspectBlockedElement(img, img);
      }
      return;
    }

    if (!pageActive) return;
    const liveSrc = img.currentSrc || rawSrc;
    if (!isRealUrl(liveSrc)) return;
    if (extractCandidateUrls(img).length === 0) return;

    // Pause site error handlers while we check whether our extension blocked this URL.
    e.stopImmediatePropagation();
    inspectFailedImage(img, true);
  }

  // ---------------------------------------------------------------------------
  // Video (and audio, which is never left blocked)
  // ---------------------------------------------------------------------------

  function extractMediaCandidateUrls(media) {
    const urls = new Set();
    const add = (raw) => {
      const resolved = resolveHttpUrl(raw);
      if (resolved) urls.add(resolved);
    };

    // Saved originals only count while the placeholder is up; otherwise the live URLs win.
    const isCurrentlyBlocked = media.getAttribute(BLOCKED_ATTR) === "true";
    if (isCurrentlyBlocked && media.dataset && media.dataset.ctlUrl) {
      add(media.dataset.ctlUrl);
    }
    add(media.currentSrc);
    add(media.getAttribute("src"));
    if (isCurrentlyBlocked) add(media.getAttribute(ORIG_SRC_ATTR));
    for (const source of childSources(media)) {
      add(source.getAttribute("src"));
      if (isCurrentlyBlocked) add(source.getAttribute(ORIG_SOURCE_SRC_ATTR));
    }
    return Array.from(urls);
  }

  function markVideoBlocked(video, targetUrl, sizeBytes, contentType) {
    saveOriginalAttributes(video);
    if (!video.hasAttribute(ORIG_POSTER_ATTR)) {
      const poster = video.getAttribute("poster");
      video.setAttribute(
        ORIG_POSTER_ATTR,
        poster !== null && !PH.isPlaceholderUrl(poster) ? poster : NONE
      );
    }
    if (!video.hasAttribute(ORIG_CONTROLS_ATTR)) {
      video.setAttribute(ORIG_CONTROLS_ATTR, video.hasAttribute("controls") ? "1" : "0");
    }

    // Detach every source so neither the browser nor a player retries the blocked file,
    // and hide native controls, which would draw an error message over the placeholder.
    video.removeAttribute("src");
    for (const source of childSources(video)) {
      if (source.hasAttribute("src")) {
        source.setAttribute(ORIG_SOURCE_SRC_ATTR, source.getAttribute("src"));
        source.removeAttribute("src");
      }
    }
    video.removeAttribute("controls");
    video.removeAttribute(LOADING_ATTR);
    // A play() the blocked load cut short leaves the element unpaused with nothing to play,
    // and players keep their loading spinner over the placeholder until they see it pause.
    if (!video.paused) {
      try {
        video.pause();
      } catch (_) {}
    }

    showPlaceholder(video, { kind: "video", url: targetUrl, sizeBytes, contentType, state: "blocked" });
  }

  // Custom players lay their own buttons, spinners and controls over the <video>, so taps land
  // on those. The player is the smallest ancestor holding both, and is about the video's size.
  function isInPlayerBox(video, node) {
    if (!node || !node.isConnected) return false;
    if (video.contains(node)) return true;
    let box = video.parentElement;
    while (box && !box.contains(node)) box = box.parentElement;
    if (!box || box === document.body || box === document.documentElement) return false;
    const v = video.getBoundingClientRect();
    const b = box.getBoundingClientRect();
    return v.width > 0 && v.height > 0 && b.width * b.height <= v.width * v.height * 2;
  }

  function blockedVideoUnderTap(target, x, y) {
    for (const video of document.querySelectorAll(`video[${BLOCKED_ATTR}="true"]`)) {
      const r = video.getBoundingClientRect();
      if (x < r.left || x > r.right || y < r.top || y > r.bottom) continue;
      if (isInPlayerBox(video, target)) return video;
    }
    return null;
  }

  function wasJustTapped(video) {
    return Boolean(
      lastTap && Date.now() - lastTap.at < TAP_INTENT_MS && isInPlayerBox(video, lastTap.target)
    );
  }

  function restoreVideoSetup(video) {
    if (video.hasAttribute(ORIG_POSTER_ATTR)) {
      const poster = video.getAttribute(ORIG_POSTER_ATTR);
      video.removeAttribute(ORIG_POSTER_ATTR);
      if (poster === NONE) {
        video.removeAttribute("poster");
      } else {
        video.setAttribute("poster", poster);
      }
    }
    if (video.hasAttribute(ORIG_CONTROLS_ATTR)) {
      if (video.getAttribute(ORIG_CONTROLS_ATTR) === "1") video.setAttribute("controls", "");
      video.removeAttribute(ORIG_CONTROLS_ATTR);
    }
    for (const source of childSources(video)) {
      if (source.hasAttribute(ORIG_SOURCE_SRC_ATTR)) {
        source.setAttribute("src", source.getAttribute(ORIG_SOURCE_SRC_ATTR));
        source.removeAttribute(ORIG_SOURCE_SRC_ATTR);
      }
    }
  }

  function finishVideo(video) {
    restoreVideoSetup(video);
    clearCtlTrackingAttributes(video);
  }

  // A video without a loaded file falls back to the browser's 300x150 box. Keep the
  // placeholder's shape until the file reports its own size, so the page does not jump twice.
  function holdVideoShape(video, ratio) {
    if (!ratio || !video.style) return;
    video.setAttribute(SIZING_ATTR, "true");
    video.style.setProperty(SIZING_AR_PROP, ratio);
    let timer = 0;
    const release = () => {
      clearTimeout(timer);
      video.removeEventListener("loadedmetadata", release);
      video.removeEventListener("error", release);
      video.removeAttribute(SIZING_ATTR);
      video.style.removeProperty(SIZING_AR_PROP);
    };
    video.addEventListener("loadedmetadata", release);
    video.addEventListener("error", release);
    timer = setTimeout(release, 20000);
  }

  // Stream the file from the network (too big to cache, private window, or blob refused).
  async function streamVideoDirectly(video, candidateUrls, autoplay) {
    try {
      await browser.runtime.sendMessage({
        type: "ALLOW_IMAGE_FALLBACK",
        urls: candidateUrls,
        temporary: true
      });
    } catch (_) {
      video.removeAttribute(LOADING_ATTR);
      setPlaceholderState(video, "error");
      return;
    }

    const origSrc = video.getAttribute(ORIG_SRC_ATTR);
    const hasSources = childSources(video).some((s) => s.hasAttribute(ORIG_SOURCE_SRC_ATTR));
    const fallbackSrc = !origSrc && !hasSources ? video.dataset.ctlUrl || candidateUrls[0] : "";
    const ratio = video.style ? video.style.getPropertyValue(AR_PROP) : "";

    finishVideo(video);
    holdVideoShape(video, ratio);
    if (video.preload === "none") video.preload = "metadata";
    if (origSrc || fallbackSrc) {
      video.setAttribute("src", origSrc || fallbackSrc);
    } else {
      video.load();
    }
    if (autoplay) playQuietly(video);
  }

  function applyBlobToVideo(video, blob, candidateUrls, userInitiated, autoplay, meta) {
    saveOriginalAttributes(video);
    const objectUrl = createObjectUrlFor(video, blob, meta);
    const isCurrent = () => video.getAttribute("src") === objectUrl;

    const onReady = () => {
      if (!isCurrent()) return;
      cleanup();
      finishVideo(video);
      if (autoplay) playQuietly(video);
    };

    const onError = (e) => {
      if (!isCurrent()) return;
      if (e && typeof e.stopImmediatePropagation === "function") {
        e.stopImmediatePropagation();
      }
      cleanup();
      revokeObjectUrlFor(video);
      video.removeAttribute("src");
      video.removeAttribute(LOADING_ATTR);
      // Likely a strict media-src CSP without blob:. Stream it only when the user asked.
      if (userInitiated) {
        video.setAttribute(LOADING_ATTR, "true");
        streamVideoDirectly(video, candidateUrls, autoplay);
      } else {
        markVideoBlocked(video, candidateUrls[0], null, "");
      }
    };

    const cleanup = () => {
      video.removeEventListener("loadedmetadata", onReady);
      video.removeEventListener("error", onError);
    };

    video.addEventListener("loadedmetadata", onReady);
    video.addEventListener("error", onError);

    video.setAttribute(LOADING_ATTR, "true");
    if (userInitiated && video.preload === "none") video.preload = "metadata";
    video.src = objectUrl;
    if (autoplay) playQuietly(video);
  }

  // A tap plays the video; "load all" only makes it ready, so a page of videos stays quiet.
  async function loadBlockedVideo(video, autoplay = true) {
    if (!video || video.getAttribute(LOADING_ATTR) === "true") return;

    const candidateUrls = extractMediaCandidateUrls(video);
    const targetUrl = (video.dataset && video.dataset.ctlUrl) || candidateUrls[0];
    if (!targetUrl) return;

    video.setAttribute(LOADING_ATTR, "true");
    setPlaceholderState(video, "loading");

    try {
      const res = await browser.runtime.sendMessage({
        type: "FETCH_AND_CACHE_IMAGE",
        kind: "video",
        url: targetUrl,
        referrer: document.location.href
      });

      if (res && res.ok && res.blob) {
        applyBlobToVideo(video, res.blob, candidateUrls, true, autoplay, {
          url: targetUrl,
          contentType: res.contentType,
          sizeBytes: res.size,
          filename: res.filename
        });
        return;
      }

      if (res && (res.direct || res.fallbackSuggested)) {
        await streamVideoDirectly(video, candidateUrls, autoplay);
        return;
      }
    } catch (_) {
      // Fall through to retryable error state.
    }

    video.removeAttribute(LOADING_ATTR);
    setPlaceholderState(video, "error");
  }

  async function releaseBlockedAudio(audio, candidateUrls) {
    // There is nowhere to draw a placeholder on <audio>, so a misdetected audio file
    // is let through rather than left silently broken.
    try {
      await browser.runtime.sendMessage({
        type: "ALLOW_IMAGE_FALLBACK",
        urls: candidateUrls,
        temporary: true
      });
      audio.load();
    } catch (_) {}
  }

  async function inspectFailedMedia(media, target, fromErrorEvent) {
    if (media.getAttribute(BLOCKED_ATTR) === "true") return;
    if (media.getAttribute(LOADING_ATTR) === "true") return;
    if (inFlightChecks.has(media)) return;

    const candidateUrls = extractMediaCandidateUrls(media);
    if (candidateUrls.length === 0) return;

    inFlightChecks.add(media);
    try {
      const res = await browser.runtime.sendMessage({
        type: "CHECK_BLOCKED",
        url: candidateUrls[0],
        candidateUrls
      });

      if (res && res.blocked) {
        if (media.tagName === "AUDIO") {
          await releaseBlockedAudio(media, candidateUrls);
        } else if (res.reason === "cached" && res.blob) {
          applyBlobToVideo(media, res.blob, candidateUrls, false, false, {
            url: res.url || candidateUrls[0],
            contentType: res.contentType,
            sizeBytes: res.sizeBytes,
            filename: res.filename
          });
        } else {
          markVideoBlocked(media, res.url || candidateUrls[0], res.sizeBytes, res.contentType);
          // A player with preload="none" only asks for the file when its play button is
          // tapped: that tap was already the one for this video.
          if (wasJustTapped(media)) loadBlockedVideo(media);
        }
        return;
      }

      if (placeholders.has(media)) finishVideo(media);
      if (fromErrorEvent) redispatchError(target);
    } catch (_) {
      // Ignore messaging failures during page teardown.
    } finally {
      inFlightChecks.delete(media);
    }
  }

  function onMediaError(e, media, target) {
    if (target.getAttribute(BYPASS_ERROR_ATTR) === "true") return;
    if (media.getAttribute(LOADING_ATTR) === "true") return;

    if (media.getAttribute(BLOCKED_ATTR) === "true") {
      e.stopImmediatePropagation();
      // A source the page (re)assigned while the placeholder is up.
      const live = target.getAttribute("src");
      if (pageActive && isRealUrl(live)) reinspectBlockedElement(media, target);
      return;
    }

    if (!pageActive) return;
    if (extractMediaCandidateUrls(media).length === 0) return;

    e.stopImmediatePropagation();
    inspectFailedMedia(media, target, true);
  }

  // ---------------------------------------------------------------------------
  // Page-level listeners
  // ---------------------------------------------------------------------------

  // Capture-phase error listener intercepts blocked errors before site scripts rewrite src.
  document.addEventListener(
    "error",
    (e) => {
      const el = e.target;
      if (!el || typeof el.tagName !== "string") return;
      const tag = el.tagName;
      if (tag === "IMG") {
        onImageError(e, el);
      } else if (tag === "VIDEO" || tag === "AUDIO") {
        onMediaError(e, el, el);
      } else if (tag === "SOURCE") {
        const parent = el.parentElement;
        if (parent && (parent.tagName === "VIDEO" || parent.tagName === "AUDIO")) {
          onMediaError(e, parent, el);
        }
      }
    },
    true
  );

  // Our placeholder's own load event is not the page's image loading: keep it from site handlers.
  // A different image loading into a placeholder means the page replaced it; drop our state.
  document.addEventListener(
    "load",
    (e) => {
      const img = e.target;
      if (!img || img.tagName !== "IMG") return;
      if (!placeholders.has(img)) {
        const ourBlob = objectUrlByElement.get(img);
        if (ourBlob && img.getAttribute("src") !== ourBlob && img.currentSrc !== ourBlob) {
          revokeObjectUrlFor(img);
        }
        return;
      }
      if (PH.isPlaceholderUrl(img.currentSrc || img.getAttribute("src"))) {
        e.stopImmediatePropagation();
        return;
      }
      if (img.getAttribute(LOADING_ATTR) === "true") return;
      clearCtlTrackingAttributes(img);
    },
    true
  );

  // The page gave a blocked <video> a source that loads normally.
  document.addEventListener(
    "loadedmetadata",
    (e) => {
      const video = e.target;
      if (!video || video.tagName !== "VIDEO") return;
      if (video.getAttribute(BLOCKED_ATTR) !== "true") return;
      if (video.getAttribute(LOADING_ATTR) === "true") return;
      finishVideo(video);
    },
    true
  );

  // A play() the user just triggered on a blocked video counts as a tap on the placeholder, for
  // play buttons outside the player's box. Only when the load failed on <source> children: a
  // failed src makes play() refuse at once, with no play event.
  document.addEventListener(
    "play",
    (e) => {
      const video = e.target;
      if (!video || video.tagName !== "VIDEO") return;
      if (video.getAttribute(BLOCKED_ATTR) !== "true") return;
      if (video.getAttribute(LOADING_ATTR) === "true") return;
      if (!hasTransientUserActivation()) return;
      loadBlockedVideo(video);
    },
    true
  );

  // Tap/click on a blocked placeholder loads it instead of navigating parent links.
  // On a blocked video, a tap on the player's own layers over it counts too.
  document.addEventListener(
    "click",
    (e) => {
      const target = e.target;
      if (!target || typeof target.closest !== "function") return;
      if (e.isTrusted) lastTap = { target, at: Date.now() };
      let el = target.closest(`img[${BLOCKED_ATTR}="true"], video[${BLOCKED_ATTR}="true"]`);
      if (!el && e.isTrusted) el = blockedVideoUnderTap(target, e.clientX, e.clientY);
      if (!el) return;

      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();

      if (el.tagName === "VIDEO") {
        loadBlockedVideo(el);
      } else {
        loadBlockedImage(el);
      }
    },
    true
  );

  function scanAlreadyFailedMedia() {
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
    document.querySelectorAll("video").forEach((video) => {
      if (video.error || video.networkState === NETWORK_NO_SOURCE) {
        inspectFailedMedia(video, video, false);
      }
    });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", scanAlreadyFailedMedia, { once: true });
  } else {
    scanAlreadyFailedMedia();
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
      viewAllAllowed = state.showViewAllButton === true;
      syncViewAllButton();
    })
    .catch(() => {});

  // Keep pageActive synchronized if the user toggles the master switch or whitelist in Popup/Options.
  if (browser.storage && browser.storage.onChanged) {
    browser.storage.onChanged.addListener((changes, area) => {
      if (area !== "local" || !changes[SETTINGS_KEY] || !changes[SETTINGS_KEY].newValue) return;
      const next = normalizeSettings(changes[SETTINGS_KEY].newValue);
      pageActive = next.enabled && !isHostWhitelisted(pageHost, next.whitelistedHosts);
      viewAllAllowed = next.showViewAllButton;
      syncViewAllButton();
    });
  }

  function refreshInlineBackgroundImages() {
    const restore = [];
    document.querySelectorAll('[style*="background"]').forEach((el) => {
      const bg = el.style && el.style.backgroundImage;
      if (bg && bg.includes("url(")) {
        el.style.backgroundImage = "none";
        restore.push([el, bg]);
      }
    });
    if (restore.length === 0) return;
    // One forced style flush for all of them (not one per element), so Gecko re-fetches
    // the now-allowed background images.
    void document.documentElement.offsetHeight;
    for (const [el, bg] of restore) el.style.backgroundImage = bg;
  }

  async function inBatches(items, size, run) {
    for (let i = 0; i < items.length; i += size) {
      await Promise.all(items.slice(i, i + size).map(run));
    }
  }

  // "Load all" loads images first, then makes videos ready without playing them.
  async function loadAllBlockedInDocument() {
    const imgs = Array.from(document.querySelectorAll(`img[${BLOCKED_ATTR}="true"]`));
    const videos = Array.from(document.querySelectorAll(`video[${BLOCKED_ATTR}="true"]`));
    const urls = new Set();
    for (const el of imgs.concat(videos)) {
      if (el.dataset && el.dataset.ctlUrl) urls.add(el.dataset.ctlUrl);
    }
    await inBatches(imgs, 4, (img) => loadBlockedImage(img));
    await inBatches(videos, 2, (video) => loadBlockedVideo(video, false));
    return { images: imgs.length, videos: videos.length, urls };
  }

  function pickLargestSrcsetUrl(srcset) {
    return largestSrcsetUrl(srcset, document.baseURI);
  }

  function bestPictureSourceUrl(img, isBlocked) {
    const parent = img.parentElement;
    if (!parent || parent.tagName !== "PICTURE") return "";
    const sources = parent.querySelectorAll("source");
    for (const source of sources) {
      const sSrcset =
        source.getAttribute("srcset") ||
        (isBlocked ? source.getAttribute(ORIG_SOURCE_SRCSET_ATTR) : "");
      const picked = pickLargestSrcsetUrl(sSrcset);
      if (picked) return picked;
    }
    return "";
  }

  function readOriginalAlt(img) {
    if (img.hasAttribute(ORIG_ALT_ATTR)) {
      const v = img.getAttribute(ORIG_ALT_ATTR);
      return v === NONE ? "" : v || "";
    }
    return img.getAttribute("alt") || "";
  }

  function readLazySrcsetUrl(img) {
    for (let i = 0; i < img.attributes.length; i++) {
      const attr = img.attributes[i];
      const name = String((attr && attr.name) || "").toLowerCase();
      if (!name.startsWith("data-") || name.startsWith("data-ctl-")) continue;
      if ((name === "data-srcset" || name.includes("lazy")) && name.endsWith("srcset")) {
        const best = pickLargestSrcsetUrl(attr.value);
        if (best) return best;
      }
    }
    return "";
  }

  function collectImagesInDocument() {
    const items = [];
    const byUrl = new Map();

    document.querySelectorAll("img").forEach((img) => {
      const isBlocked = img.getAttribute(BLOCKED_ATTR) === "true";
      const ph = placeholders.get(img) || null;
      const loadedMeta = loadedMetaByElement.get(img) || null;
      const rawSrc = img.getAttribute("src") || "";
      const liveSrc = img.currentSrc || rawSrc;
      const lazyUrls = lazySourceUrls(img.attributes, document.baseURI);
      const lazyBest = readLazySrcsetUrl(img) || lazyUrls[0] || "";
      const isPlaceholderLive = PH.isPlaceholderUrl(rawSrc) || PH.isPlaceholderUrl(liveSrc);

      let url = "";
      let isLazy = false;

      if (isBlocked) {
        url =
          resolveHttpUrl(img.dataset && img.dataset.ctlUrl) ||
          resolveHttpUrl(img.getAttribute(ORIG_SRC_ATTR)) ||
          pickLargestSrcsetUrl(img.getAttribute(ORIG_SRCSET_ATTR)) ||
          bestPictureSourceUrl(img, true) ||
          lazyBest ||
          extractCandidateUrls(img)[0] ||
          "";
      } else if (loadedMeta && loadedMeta.url) {
        url = loadedMeta.url;
      } else if (lazyBest) {
        url = lazyBest;
        const liveResolved = !isPlaceholderLive ? resolveHttpUrl(liveSrc) : "";
        isLazy = liveResolved !== lazyBest;
      } else {
        const srcsetBest = pickLargestSrcsetUrl(img.getAttribute("srcset"));
        const pictureBest = bestPictureSourceUrl(img, false);
        url =
          pictureBest ||
          srcsetBest ||
          (!isPlaceholderLive ? resolveHttpUrl(liveSrc) : "") ||
          (!isPlaceholderLive ? resolveHttpUrl(rawSrc) : "") ||
          "";
      }

      if (!url) return;

      const declared = readDeclaredSize(img);
      const hasRealNatural = !isBlocked && !isPlaceholderLive && img.complete && img.naturalWidth > 0;
      const width = hasRealNatural ? img.naturalWidth : declared.width;
      const height = hasRealNatural ? img.naturalHeight : declared.height;
      const isSmall = Boolean(
        !isBlocked && !isLazy && !loadedMeta && width && height && width <= 64 && height <= 64
      );
      const sizeBytes =
        (loadedMeta && typeof loadedMeta.sizeBytes === "number" ? loadedMeta.sizeBytes : null) ??
        (ph && typeof ph.sizeBytes === "number" ? ph.sizeBytes : null) ??
        (img.dataset && img.dataset.ctlSize ? Number(img.dataset.ctlSize) || null : null);
      const contentType =
        (loadedMeta && loadedMeta.contentType) || (ph && ph.contentType) || "";
      const filename = (loadedMeta && loadedMeta.filename) || "";
      const alt = readOriginalAlt(img);

      const existing = byUrl.get(url);
      if (existing) {
        if (existing.sizeBytes === null && sizeBytes !== null) existing.sizeBytes = sizeBytes;
        if (!existing.contentType && contentType) existing.contentType = contentType;
        if (!existing.filename && filename) existing.filename = filename;
        if (!existing.alt && alt) existing.alt = alt;
        if (!existing.width && width) existing.width = width;
        if (!existing.height && height) existing.height = height;
        if (isBlocked) existing.isBlocked = true;
        if (!isSmall) existing.isSmall = false;
        return;
      }

      const item = {
        url,
        alt,
        width: width || null,
        height: height || null,
        sizeBytes,
        contentType,
        filename,
        isBlocked,
        isLazy,
        isSmall
      };
      byUrl.set(url, item);
      items.push(item);
    });

    return {
      url: document.location ? document.location.href : "",
      title: document.title || "",
      items
    };
  }

  // ---------------------------------------------------------------------------
  // "View all images" button on the page
  //
  // Shown in the top document once an image there was held back (or came from the cache). It
  // lives in a closed shadow root outside <body>, so page styles and scripts leave it alone.
  // ---------------------------------------------------------------------------

  function wantViewAllButton() {
    viewAllWanted = true;
    syncViewAllButton();
  }

  function syncViewAllButton() {
    if (window !== window.top) return;
    if (!viewAllAllowed || !viewAllWanted || !pageActive) {
      if (viewAllHost) viewAllHost.remove();
      return;
    }
    const root = document.documentElement;
    if (document.readyState === "loading" || !(root instanceof HTMLElement)) return;
    if (!viewAllHost) {
      // Firefox runs a fresh copy of this script in open tabs after an update.
      document.querySelectorAll(`[${VIEW_ALL_ATTR}]`).forEach((el) => el.remove());
      viewAllHost = buildViewAllButton();
    }
    if (!viewAllHost.isConnected) root.appendChild(viewAllHost);
  }

  function buildViewAllButton() {
    const host = document.createElement("div");
    host.setAttribute(VIEW_ALL_ATTR, "true");
    for (const [name, value] of [
      ["all", "initial"],
      ["position", "fixed"],
      ["left", "12px"],
      // Clears the tab bars many mobile sites pin to the bottom.
      ["bottom", "calc(72px + env(safe-area-inset-bottom, 0px))"],
      ["z-index", "2147483646"]
    ]) {
      host.style.setProperty(name, value, "important");
    }

    const pal = PH.PALETTES.light;
    const style = document.createElement("style");
    style.textContent = `
      button {
        min-height: 40px;
        max-width: calc(100vw - 24px);
        padding: 8px 16px;
        border: 1px solid rgba(255, 255, 255, 0.55);
        border-radius: 20px;
        background: ${pal.accent};
        color: #ffffff;
        font: 600 14px/1.4 system-ui, -apple-system, "Segoe UI", Roboto, "Noto Sans", sans-serif;
        box-shadow: 0 2px 8px rgba(0, 0, 0, 0.3);
        cursor: pointer;
      }
      button:hover:not(:disabled) { background: #2f5478; }
      button:focus-visible { outline: 2px solid ${pal.accent}; outline-offset: 2px; }
      button:disabled { cursor: default; }
      @media print { button { display: none; } }
    `;

    const button = document.createElement("button");
    button.type = "button";
    button.textContent = t("popupViewAll");
    button.addEventListener("click", (e) => {
      e.stopPropagation();
      if (e.isTrusted) openViewAll(button);
    });

    host.attachShadow({ mode: "closed" }).append(style, button);
    return host;
  }

  async function openViewAll(button) {
    button.disabled = true;
    let problem = "";
    try {
      const res = await browser.runtime.sendMessage({ type: "OPEN_VIEWER_FOR_TAB" });
      if (!res || !res.ok) problem = res && res.empty ? "viewerEmptyShort" : "popupReloadToRetry";
    } catch (_) {
      problem = "popupReloadToRetry";
    }
    if (problem) {
      button.textContent = t(problem);
      await new Promise((resolve) => setTimeout(resolve, 1800));
      button.textContent = t("popupViewAll");
    }
    button.disabled = false;
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", syncViewAllButton, { once: true });
  }

  // Handle commands from Popup ("Load all images on this page", "View all images").
  browser.runtime.onMessage.addListener((message) => {
    if (!message || typeof message.type !== "string") return undefined;

    if (message.type === "URLS_BLOCKED") {
      onUrlsBlocked(message.urls);
      return undefined;
    }

    if (message.type === "COLLECT_IMAGES") {
      if (window !== window.top) return undefined;
      return Promise.resolve(collectImagesInDocument());
    }

    if (message.type === "LOAD_ALL_IMAGES") {
      // Subframes also load their blocked images, without racing the top-frame response.
      if (window !== window.top) {
        loadAllBlockedInDocument().then(() => refreshInlineBackgroundImages());
        return undefined;
      }

      return (async () => {
        const done = await loadAllBlockedInDocument();
        let extraImages = 0;
        let extraVideos = 0;
        try {
          const res = await browser.runtime.sendMessage({ type: "ALLOW_TAB_BLOCKED_URLS" });
          const list = (key) => (res && Array.isArray(res[key]) ? res[key] : []);
          // Anything this document did not already load itself, such as CSS backgrounds
          // or media in subframes, counts once here.
          const notHere = (u) => !done.urls.has(u);
          extraImages = list("allowedUrls").filter(notHere).length;
          extraVideos = list("videoUrls").filter(notHere).length;
          if (list("allowedUrls").length > 0) refreshInlineBackgroundImages();
        } catch (_) {}
        return { ok: true, images: done.images + extraImages, videos: done.videos + extraVideos };
      })();
    }

    return undefined;
  });

  // Clean up object URLs when the page goes away for good (keep them for back/forward cache).
  window.addEventListener("pagehide", (e) => {
    if (e.persisted) return;
    for (const url of createdObjectUrls) {
      try {
        URL.revokeObjectURL(url);
      } catch (_) {}
    }
    createdObjectUrls.clear();
  });
})();
