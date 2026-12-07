import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CTLSettings = require("../src/lib/settings.js");
const CTLFilter = require("../src/lib/filter.js");
const CTLI18n = require("../src/lib/i18n.js");

test("aagag.com mobile thumbnail (/mini/, ~2.9 KB) is allowed without blocking", () => {
  const settings = CTLSettings.normalizeSettings(CTLSettings.DEFAULT_SETTINGS);
  const thumbUrl = "https://i.aagag.com/mini/Jj2nc.jpg";

  const before = CTLFilter.decideOnBeforeRequest({
    url: thumbUrl,
    pageHost: "aagag.com",
    settings,
    cachedUrls: new Set(),
    allowedFallbackUrls: new Set(),
    tabAllowedUrls: new Set()
  });
  assert.equal(before.action, "allow");
  assert.equal(before.reason, "thumbnail_pattern");

  // Even if thumbnail URL pattern matching is disabled, 2.9 KB <= 50 KB allows it at onHeadersReceived.
  const sizeOnlySettings = CTLSettings.normalizeSettings({
    ...settings,
    allowThumbnailPatterns: false
  });
  const beforeSizeOnly = CTLFilter.decideOnBeforeRequest({
    url: thumbUrl,
    pageHost: "aagag.com",
    settings: sizeOnlySettings,
    cachedUrls: new Set(),
    allowedFallbackUrls: new Set(),
    tabAllowedUrls: new Set()
  });
  assert.equal(beforeSizeOnly.action, "defer");

  const headersDecision = CTLFilter.decideOnHeadersReceived({
    url: thumbUrl,
    pageHost: "aagag.com",
    statusCode: 200,
    responseHeaders: [
      { name: "Content-Type", value: "image/jpg" },
      { name: "Content-Length", value: "2924" }
    ],
    settings: sizeOnlySettings,
    allowedFallbackUrls: new Set(),
    tabAllowedUrls: new Set()
  });
  assert.equal(headersDecision.action, "allow");
  assert.equal(headersDecision.reason, "under_size_limit");
  assert.equal(headersDecision.sizeBytes, 2924);
});

test("aagag.com post large image (/o/L9Rik.jpg, 171 KB) is deferred then canceled by size threshold", () => {
  const settings = CTLSettings.normalizeSettings(CTLSettings.DEFAULT_SETTINGS);
  const largeUrl = "https://i.aagag.com/o/L9Rik.jpg";

  const before = CTLFilter.decideOnBeforeRequest({
    url: largeUrl,
    pageHost: "aagag.com",
    settings,
    cachedUrls: new Set(),
    allowedFallbackUrls: new Set(),
    tabAllowedUrls: new Set()
  });
  assert.equal(before.action, "defer");

  const headersDecision = CTLFilter.decideOnHeadersReceived({
    url: largeUrl,
    pageHost: "aagag.com",
    statusCode: 200,
    responseHeaders: [
      { name: "Content-Type", value: "image/jpeg" },
      { name: "Content-Length", value: "171390" }
    ],
    settings,
    allowedFallbackUrls: new Set(),
    tabAllowedUrls: new Set()
  });
  assert.equal(headersDecision.action, "cancel");
  assert.equal(headersDecision.reason, "size_exceeded");
  assert.equal(headersDecision.sizeBytes, 171390);
});

test("already cached image is canceled at onBeforeRequest (0 network bytes)", () => {
  const settings = CTLSettings.normalizeSettings(CTLSettings.DEFAULT_SETTINGS);
  const cachedUrl = "https://i.aagag.com/o/L9Rik.webp";

  const before = CTLFilter.decideOnBeforeRequest({
    url: cachedUrl,
    pageHost: "aagag.com",
    settings,
    cachedUrls: new Set([cachedUrl]),
    allowedFallbackUrls: new Set(),
    tabAllowedUrls: new Set()
  });
  assert.equal(before.action, "cancel");
  assert.equal(before.reason, "cached");
});

test("CSP fallback allowed URL bypasses both stages", () => {
  const settings = CTLSettings.normalizeSettings(CTLSettings.DEFAULT_SETTINGS);
  const url = "https://cdn.strict-site.example/photo.jpg";
  const allowedFallbackUrls = new Set([url]);

  const before = CTLFilter.decideOnBeforeRequest({
    url,
    pageHost: "strict-site.example",
    settings,
    cachedUrls: new Set([url]),
    allowedFallbackUrls,
    tabAllowedUrls: new Set()
  });
  assert.equal(before.action, "allow");
  assert.equal(before.reason, "allowed_fallback");
});

test("maxAllowedSizeKB = 0 blocks ALL images immediately even if thumbnail pattern matches", () => {
  const settings = CTLSettings.normalizeSettings({
    maxAllowedSizeKB: 0,
    allowThumbnailPatterns: true
  });
  const before = CTLFilter.decideOnBeforeRequest({
    url: "https://i.aagag.com/mini/Jj2nc.jpg",
    pageHost: "aagag.com",
    settings,
    cachedUrls: new Set(),
    allowedFallbackUrls: new Set(),
    tabAllowedUrls: new Set()
  });
  assert.equal(before.action, "cancel");
  assert.equal(before.reason, "block_all");
});

test("default thumbnail patterns avoid false positives on /iconic- or /avatar- filenames", () => {
  const patterns = CTLSettings.DEFAULT_THUMBNAIL_PATTERNS;
  assert.equal(
    CTLFilter.matchesThumbnailPattern("https://cdn.example.com/iconic-scene-4k.jpg", patterns),
    false
  );
  assert.equal(
    CTLFilter.matchesThumbnailPattern("https://cdn.example.com/avatar-movie-poster.jpg", patterns),
    false
  );
  assert.equal(
    CTLFilter.matchesThumbnailPattern("https://cdn.example.com/emoji-wallpaper.png", patterns),
    false
  );
  assert.equal(
    CTLFilter.matchesThumbnailPattern("https://cdn.example.com/icons/menu.png", patterns),
    true
  );
  assert.equal(
    CTLFilter.matchesThumbnailPattern("https://cdn.example.com/avatar/u123.jpg", patterns),
    true
  );
  assert.equal(
    CTLFilter.matchesThumbnailPattern("https://cdn.example.com/photo_thumb.webp", patterns),
    true
  );
});

test("whitelisted host (including subdomains and iframe ancestors) allows all images", () => {
  const settings = CTLSettings.normalizeSettings({
    whitelistedHosts: ["aagag.com"]
  });
  assert.equal(CTLSettings.isHostWhitelisted("aagag.com", settings.whitelistedHosts), true);
  assert.equal(CTLSettings.isHostWhitelisted("m.aagag.com", settings.whitelistedHosts), true);
  assert.equal(CTLSettings.isHostWhitelisted("notaagag.com", settings.whitelistedHosts), false);

  const pageHost = CTLFilter.resolvePageHost({
    url: "https://cdn.embed.example/heavy.jpg",
    documentUrl: "https://embed.example/frame.html",
    frameAncestors: [
      { url: "https://sub.embed.example/inner.html", frameId: 2 },
      { url: "https://m.aagag.com/issue/?idx=1", frameId: 0 }
    ]
  });
  assert.equal(pageHost, "m.aagag.com");

  const before = CTLFilter.decideOnBeforeRequest({
    url: "https://i.aagag.com/o/L9Rik.jpg",
    pageHost,
    settings,
    cachedUrls: new Set(),
    allowedFallbackUrls: new Set(),
    tabAllowedUrls: new Set()
  });
  assert.equal(before.action, "allow");
  assert.equal(before.reason, "whitelisted_host");
});

test("sanitizeHost normalizes ports, wildcards, URLs, and rejects invalid inputs", () => {
  assert.equal(CTLSettings.sanitizeHost("https://M.AAGAG.com:8443/issue/?idx=1"), "m.aagag.com");
  assert.equal(CTLSettings.sanitizeHost("*.maps.google.com"), "maps.google.com");
  assert.equal(CTLSettings.sanitizeHost("example.com:8080/path"), "example.com");
  assert.equal(CTLSettings.sanitizeHost("localhost:3000"), "localhost");
  assert.equal(CTLSettings.sanitizeHost("not a domain!!!"), "");
  assert.equal(CTLSettings.sanitizeHost("javascript:alert(1)"), "");
  assert.equal(CTLSettings.sanitizeHost("*"), "");
});

test("non-2xx responses (404 / 302) are not treated as blocked by extension", () => {
  const settings = CTLSettings.normalizeSettings(CTLSettings.DEFAULT_SETTINGS);
  const res404 = CTLFilter.decideOnHeadersReceived({
    url: "https://i.aagag.com/o/missing.webp",
    pageHost: "aagag.com",
    statusCode: 404,
    responseHeaders: [{ name: "Content-Length", value: "200000" }],
    settings,
    allowedFallbackUrls: new Set(),
    tabAllowedUrls: new Set()
  });
  assert.equal(res404.action, "allow");
  assert.equal(res404.reason, "non_2xx");
});

test("parseSrcsetUrls handles standard descriptors and commas inside CDN URLs", () => {
  const srcset =
    "https://res.cloudinary.com/demo/image/upload/w_400,h_300/sample.jpg 400w, /img/large.webp 2x, //i.aagag.com/o/L9Rik.jpg";
  const urls = CTLFilter.parseSrcsetUrls(srcset, "https://aagag.com/issue/?idx=1");
  assert.deepEqual(urls, [
    "https://res.cloudinary.com/demo/image/upload/w_400,h_300/sample.jpg",
    "https://aagag.com/img/large.webp",
    "https://i.aagag.com/o/L9Rik.jpg"
  ]);
});

test("formatBytes formats B, KB, and MB cleanly", () => {
  assert.equal(CTLSettings.formatBytes(0), "");
  assert.equal(CTLSettings.formatBytes(512), "512 B");
  assert.equal(CTLSettings.formatBytes(2924), "2.9 KB");
  assert.equal(CTLSettings.formatBytes(171390), "167 KB");
  assert.equal(CTLSettings.formatBytes(2.5 * 1024 * 1024), "2.5 MB");
});

test("all _locales (en, ko, ja) define identical message keys and i18n fallback works", () => {
  const localesDir = path.resolve(__dirname, "..", "src", "_locales");
  const en = JSON.parse(fs.readFileSync(path.join(localesDir, "en", "messages.json"), "utf8"));
  const ko = JSON.parse(fs.readFileSync(path.join(localesDir, "ko", "messages.json"), "utf8"));
  const ja = JSON.parse(fs.readFileSync(path.join(localesDir, "ja", "messages.json"), "utf8"));

  const enKeys = Object.keys(en).sort();
  assert.deepEqual(Object.keys(ko).sort(), enKeys);
  assert.deepEqual(Object.keys(ja).sort(), enKeys);

  assert.equal(CTLI18n.t("placeholderTapWithSize", ["167 KB"]), "🖼 Tap to view image (167 KB)");
});
