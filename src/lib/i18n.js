(function (root) {
  "use strict";

  const FALLBACK_MESSAGES = {
    placeholderTapWithSize: "Tap to view image ($1)",
    placeholderTap: "Tap to view image",
    placeholderLoading: "Loading image…",
    placeholderRetry: "Couldn't load. Tap to retry.",
    placeholderVideoTapWithSize: "Tap to play video ($1)",
    placeholderVideoTap: "Tap to play video",
    phTapImage: "Tap to load image",
    phTapVideo: "Tap to play video",
    phLoading: "Loading…",
    phRetry: "Couldn't load. Tap to retry",
    phAllImages: "Load all images on this page",
    phAllImagesShort: "Load all"
  };

  function t(key, substitutions) {
    try {
      if (
        typeof browser !== "undefined" &&
        browser &&
        browser.i18n &&
        typeof browser.i18n.getMessage === "function"
      ) {
        const subs =
          substitutions === undefined
            ? undefined
            : Array.isArray(substitutions)
              ? substitutions.map((v) => String(v))
              : [String(substitutions)];
        const msg = browser.i18n.getMessage(key, subs);
        if (msg) return msg;
      }
    } catch (_) {}

    const fallback = FALLBACK_MESSAGES[key];
    if (!fallback) return key;
    const list =
      substitutions === undefined
        ? []
        : Array.isArray(substitutions)
          ? substitutions
          : [substitutions];
    return fallback.replace(/\$(\d+)/g, (_, idx) => {
      const i = Number(idx) - 1;
      return list[i] !== undefined ? String(list[i]) : "";
    });
  }

  function applyI18n(doc) {
    const targetDoc = doc || (typeof document !== "undefined" ? document : null);
    if (!targetDoc) return;

    try {
      if (
        typeof browser !== "undefined" &&
        browser &&
        browser.i18n &&
        typeof browser.i18n.getUILanguage === "function"
      ) {
        const lang = browser.i18n.getUILanguage();
        if (lang && targetDoc.documentElement) {
          targetDoc.documentElement.lang = lang;
        }
      }
    } catch (_) {}

    const titleKey =
      targetDoc.documentElement && targetDoc.documentElement.getAttribute("data-i18n-doc-title");
    if (titleKey) {
      targetDoc.title = t(titleKey);
    }

    targetDoc.querySelectorAll("[data-i18n]").forEach((el) => {
      const key = el.getAttribute("data-i18n");
      if (key) el.textContent = t(key);
    });

    targetDoc.querySelectorAll("[data-i18n-placeholder]").forEach((el) => {
      const key = el.getAttribute("data-i18n-placeholder");
      if (key) el.setAttribute("placeholder", t(key));
    });

    targetDoc.querySelectorAll("[data-i18n-aria-label]").forEach((el) => {
      const key = el.getAttribute("data-i18n-aria-label");
      if (key) el.setAttribute("aria-label", t(key));
    });
  }

  const api = { t, applyI18n };
  root.CTLI18n = api;
  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
})(typeof globalThis !== "undefined" ? globalThis : self);
