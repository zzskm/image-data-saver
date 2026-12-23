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
const CTLPlaceholder = require("../src/lib/placeholder.js");

function mediaHeaders(decisionArgs) {
  const settings = CTLSettings.normalizeSettings(CTLSettings.DEFAULT_SETTINGS);
  return CTLFilter.decideOnHeadersReceived({
    resourceType: "media",
    pageHost: "aagag.com",
    statusCode: 206,
    settings,
    allowedFallbackUrls: new Set(),
    tabAllowedUrls: new Set(),
    ...decisionArgs
  });
}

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

test("lazySourceUrls finds the real URL behind a jQuery Lazy Load loading image (dcinside)", () => {
  // m.dcinside.com post image: loading GIF in src, real image in data-original.
  const real =
    "https://dcimg7.dcinside.co.kr/viewimage.php?id=20b2c528efd32aa965a8dfbe06d42a&no=24b0d769e1d32ca7";
  const attributes = [
    { name: "src", value: "https://nstatic.dcinside.com/dc/m/img/gallview_loading_ori.gif" },
    { name: "class", value: " lazy" },
    { name: "data-original", value: real },
    { name: "alt", value: "7decd174b38661f623bad7e7459c73694ae159d198c12e3410e635cc403f19c07b15e8b948fd" },
    { name: "data-nummark", value: "1" },
    { name: "zoom-number", value: "0" },
    { name: "data-fileno", value: "1472" },
    { name: "data-phash", value: "8018ff68fec1ff80" }
  ];
  const page = "https://m.dcinside.com/board/mounjarokwikpen/4101?page=2";
  assert.deepEqual(CTLFilter.lazySourceUrls(attributes, page), [real]);
});

test("lazySourceUrls reads common lazy attributes and skips src, zoom and own attributes", () => {
  const base = "https://example.com/post/1";
  const urls = CTLFilter.lazySourceUrls(
    [
      { name: "src", value: "/blank.gif" },
      { name: "srcset", value: "/live.jpg 1x" },
      { name: "data-src", value: "/a.jpg" },
      { name: "data-lazy-src", value: "//cdn.example.com/b.jpg" },
      { name: "data-srcset", value: "/c-400.jpg 400w, /c-800.jpg 800w" },
      { name: "data-zoom-image", value: "/zoom.jpg" },
      { name: "data-large", value: "/large.jpg" },
      { name: "data-ctl-orig-src", value: "/ours.jpg" },
      { name: "data-lazy", value: "data:image/gif;base64,R0lGOD" },
      { name: "data-original", value: "" }
    ],
    base
  );
  assert.deepEqual(urls, [
    "https://example.com/a.jpg",
    "https://cdn.example.com/b.jpg",
    "https://example.com/c-400.jpg",
    "https://example.com/c-800.jpg"
  ]);
  assert.deepEqual(CTLFilter.lazySourceUrls(null, base), []);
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

  assert.equal(CTLI18n.t("placeholderTapWithSize", ["167 KB"]), "Tap to view image (167 KB)");
});

test("video (media) requests defer to headers, even in block-all mode", () => {
  for (const maxAllowedSizeKB of [50, 0]) {
    const settings = CTLSettings.normalizeSettings({ maxAllowedSizeKB });
    const before = CTLFilter.decideOnBeforeRequest({
      url: "https://i.aagag.com/o/clip.mp4",
      resourceType: "media",
      pageHost: "aagag.com",
      settings,
      cachedUrls: new Set(),
      allowedFallbackUrls: new Set(),
      tabAllowedUrls: new Set()
    });
    assert.equal(before.action, "defer");
    assert.equal(before.reason, "check_media");
  }
});

test("cached video is canceled at onBeforeRequest so the local copy is used", () => {
  const settings = CTLSettings.normalizeSettings(CTLSettings.DEFAULT_SETTINGS);
  const url = "https://i.aagag.com/o/clip.mp4";
  const before = CTLFilter.decideOnBeforeRequest({
    url,
    resourceType: "media",
    pageHost: "aagag.com",
    settings,
    cachedUrls: new Set([url]),
    allowedFallbackUrls: new Set(),
    tabAllowedUrls: new Set()
  });
  assert.equal(before.action, "cancel");
  assert.equal(before.reason, "cached");
});

test("206 video response is sized by Content-Range total, not the chunk length", () => {
  const res = mediaHeaders({
    url: "https://i.aagag.com/o/clip.mp4",
    responseHeaders: [
      { name: "Content-Type", value: "video/mp4" },
      { name: "Content-Length", value: "1024" },
      { name: "Content-Range", value: "bytes 0-1023/5242880" }
    ]
  });
  assert.equal(res.action, "cancel");
  assert.equal(res.reason, "size_exceeded");
  assert.equal(res.sizeBytes, 5242880);

  const small = mediaHeaders({
    url: "https://i.aagag.com/o/tiny.webm",
    responseHeaders: [
      { name: "Content-Type", value: "video/webm" },
      { name: "Content-Range", value: "bytes 0-30000/30001" }
    ]
  });
  assert.equal(small.action, "allow");
  assert.equal(small.reason, "under_size_limit");
});

test("audio, subtitles and generic files without a video extension are never blocked", () => {
  const big = [{ name: "Content-Length", value: "9000000" }];
  const audio = mediaHeaders({
    url: "https://cdn.example.com/podcast.mp3",
    responseHeaders: [{ name: "Content-Type", value: "audio/mpeg" }, ...big]
  });
  assert.equal(audio.action, "allow");
  assert.equal(audio.reason, "not_video");

  const vtt = mediaHeaders({
    url: "https://cdn.example.com/subs.vtt",
    responseHeaders: [{ name: "Content-Type", value: "text/vtt" }, ...big]
  });
  assert.equal(vtt.action, "allow");

  const octetAudio = mediaHeaders({
    url: "https://cdn.example.com/stream/12345",
    responseHeaders: [{ name: "Content-Type", value: "application/octet-stream" }, ...big]
  });
  assert.equal(octetAudio.action, "allow");

  const octetVideo = mediaHeaders({
    url: "https://cdn.example.com/files/clip.MP4?token=abc",
    responseHeaders: [{ name: "Content-Type", value: "application/octet-stream" }, ...big]
  });
  assert.equal(octetVideo.action, "cancel");
  assert.equal(octetVideo.reason, "size_exceeded");
});

test("blockVideos=false lets every media request through", () => {
  const settings = CTLSettings.normalizeSettings({ blockVideos: false });
  assert.equal(settings.blockVideos, false);
  assert.equal(CTLSettings.normalizeSettings({}).blockVideos, true);

  const before = CTLFilter.decideOnBeforeRequest({
    url: "https://i.aagag.com/o/clip.mp4",
    resourceType: "media",
    pageHost: "aagag.com",
    settings,
    cachedUrls: new Set(),
    allowedFallbackUrls: new Set(),
    tabAllowedUrls: new Set()
  });
  assert.equal(before.action, "allow");
  assert.equal(before.reason, "videos_not_blocked");

  const headers = mediaHeaders({
    url: "https://i.aagag.com/o/clip.mp4",
    settings,
    responseHeaders: [
      { name: "Content-Type", value: "video/mp4" },
      { name: "Content-Length", value: "9000000" }
    ]
  });
  assert.equal(headers.action, "allow");
});

test("parseTotalSize handles Content-Range with unknown total", () => {
  assert.equal(
    CTLFilter.parseTotalSize([{ name: "Content-Range", value: "bytes 0-1023/*" }]),
    null
  );
  assert.equal(CTLFilter.parseTotalSize([{ name: "content-length", value: "2048" }]), 2048);
  assert.equal(CTLFilter.parseTotalSize([]), null);
});

test("placeholder natural size: square by default, declared ratio when both sides are known", () => {
  assert.deepEqual(CTLPlaceholder.resolveIntrinsicSize("image", null, null), {
    width: 320,
    height: 320,
    known: false
  });
  assert.deepEqual(CTLPlaceholder.resolveIntrinsicSize("image", 600, null), {
    width: 600,
    height: 600,
    known: false
  });
  assert.deepEqual(CTLPlaceholder.resolveIntrinsicSize("image", 800, 450), {
    width: 800,
    height: 450,
    known: true
  });
  assert.deepEqual(CTLPlaceholder.resolveIntrinsicSize("video", null, null), {
    width: 640,
    height: 360,
    known: false
  });
  assert.equal(CTLPlaceholder.parseDimension("640"), 640);
  assert.equal(CTLPlaceholder.parseDimension("640px"), 640);
  assert.equal(CTLPlaceholder.parseDimension("100%"), null);
  assert.equal(CTLPlaceholder.parseDimension("auto"), null);
});

test("placeholder SVG: natural size for layout, measured box as viewBox, escaped labels", () => {
  const svg = CTLPlaceholder.buildPlaceholderSvg({
    kind: "image",
    width: 800,
    height: 450,
    boxWidth: 360,
    boxHeight: 202.5,
    text: { size: "167 KB · JPG", short: "167 KB", action: "<Tap & load>" }
  });
  assert.match(svg, /width="800" height="450" viewBox="0 0 360 202.5"/);
  assert.match(svg, /167 KB · JPG/);
  assert.match(svg, /&lt;Tap &amp; load&gt;/);
  assert.doesNotMatch(svg, /<Tap/);

  const { url } = CTLPlaceholder.buildPlaceholder({ kind: "video", text: {} });
  assert.equal(CTLPlaceholder.isPlaceholderUrl(url), true);
  assert.equal(CTLPlaceholder.isPlaceholderUrl("data:image/svg+xml,<svg/>"), false);
  assert.equal(CTLPlaceholder.isPlaceholderUrl("https://example.com/a.svg"), false);
});

test("placeholder SVG drops text that does not fit small boxes", () => {
  const text = { size: "167 KB · JPG", short: "167 KB", action: "Tap to load image" };
  const tiny = CTLPlaceholder.buildPlaceholderSvg({ boxWidth: 30, boxHeight: 30, text });
  assert.doesNotMatch(tiny, /<text/);
  const compact = CTLPlaceholder.buildPlaceholderSvg({ boxWidth: 90, boxHeight: 70, text });
  assert.match(compact, />167 KB</);
  assert.doesNotMatch(compact, /Tap to load image/);
  const full = CTLPlaceholder.buildPlaceholderSvg({ boxWidth: 320, boxHeight: 320, text });
  assert.match(full, /Tap to load image/);
});

test("tall placeholders repeat the label once per screen, never two on one screen", () => {
  const text = { size: "1.8 MB · JPG", short: "1.8 MB", action: "Tap to load image" };
  const labelYs = (boxHeight, viewportHeight, boxWidth = 360) => {
    const svg = CTLPlaceholder.buildPlaceholderSvg({ boxWidth, boxHeight, viewportHeight, text });
    const label = boxWidth >= 120 ? "Tap to load image" : "1.8 MB";
    return [...svg.matchAll(/<text x="[^"]*" y="([^"]+)"[^>]*>([^<]*)</g)]
      .filter((m) => m[2] === label)
      .map((m) => Number(m[1]));
  };

  // Up to about a screen and a half: one centered block.
  for (const h of [480, 800, 1200]) assert.equal(labelYs(h, 800).length, 1);
  assert.equal(labelYs(2000, 800).length, 2);

  for (const viewport of [360, 700, 800, 1300]) {
    for (const width of [360, 80]) {
      for (let h = 300; h <= viewport * 19; h += 170) {
        const ys = labelYs(h, viewport, width);
        assert.ok(ys.length >= 1);
        for (let i = 1; i < ys.length; i++) assert.ok(ys[i] - ys[i - 1] > viewport);
        // Neither end leaves a full screen without a label.
        assert.ok(ys[0] > 0 && ys[0] < viewport);
        assert.ok(ys.at(-1) < h && h - ys.at(-1) < viewport);
      }
    }
  }

  // Extremely tall images cap the repeats and spread them out; no viewport uses a default.
  assert.equal(labelYs(100000, 800).length, 20);
  assert.equal(labelYs(2000, undefined).length, 2);
});

test("image placeholders carry an all-images button below the tap label", () => {
  const text = {
    size: "1.8 MB · JPG",
    short: "1.8 MB",
    action: "Tap to load image",
    loading: "Loading",
    retry: "Retry",
    all: "Load all images on this page",
    allShort: "Load all"
  };
  const draw = (opts) => {
    const { url, allAreas } = CTLPlaceholder.buildPlaceholder({ text, viewportHeight: 800, ...opts });
    const svg = decodeURIComponent(url.slice(url.indexOf(",") + 1));
    const texts = [...svg.matchAll(/<text x="[^"]*" y="([^"]+)"[^>]*>([^<]*)</g)].map((m) => ({
      y: Number(m[1]),
      label: m[2]
    }));
    return { texts, allAreas, labels: texts.map((t) => t.label) };
  };

  const full = draw({ boxWidth: 360, boxHeight: 240 });
  assert.deepEqual(full.labels, [text.size, text.action, text.all]);
  assert.equal(full.allAreas.length, 1);
  const [area] = full.allAreas;
  const yOf = (label) => full.texts.find((t) => t.label === label).y;
  assert.ok(area.top < yOf(text.all) && yOf(text.all) < area.bottom);
  // The single-image label above stays outside the button, whose target is finger sized.
  assert.ok(yOf(text.action) + 6 < area.top);
  assert.ok(area.bottom - area.top >= 44);
  assert.ok(area.left >= 0 && area.right <= 360 && area.bottom <= 240);
  // The single-image label is the one that stands out.
  const { url } = CTLPlaceholder.buildPlaceholder({ text, boxWidth: 360, boxHeight: 240 });
  const fontOf = (label) => {
    const m = decodeURIComponent(url).match(
      new RegExp(`font-size="(\\d+)" font-weight="(\\d+)"[^>]*>${label}<`)
    );
    return { size: Number(m[1]), weight: Number(m[2]) };
  };
  for (const other of [text.size, text.all]) {
    assert.ok(fontOf(text.action).size > fontOf(other).size);
    assert.ok(fontOf(text.action).weight > fontOf(other).weight);
  }

  // Narrow boxes get the short label; boxes too low for it keep the tap label alone.
  assert.ok(draw({ boxWidth: 150, boxHeight: 200 }).labels.includes(text.allShort));
  const low = draw({ boxWidth: 360, boxHeight: 110 });
  assert.deepEqual(low.labels, [text.size, text.action]);
  assert.deepEqual(low.allAreas, []);

  // A failed image can still start the rest; a loading one and videos have no button.
  assert.equal(draw({ boxWidth: 360, boxHeight: 240, state: "error" }).allAreas.length, 1);
  assert.equal(draw({ boxWidth: 360, boxHeight: 240, state: "loading" }).allAreas.length, 0);
  assert.equal(draw({ boxWidth: 360, boxHeight: 240, kind: "video" }).allAreas.length, 0);

  // Tall images repeat the button with the label, still never two on one screen.
  const tall = draw({ boxWidth: 360, boxHeight: 4000 });
  assert.equal(tall.allAreas.length, tall.labels.filter((l) => l === text.action).length);
  assert.ok(tall.allAreas.length > 1);
  for (let i = 1; i < tall.allAreas.length; i++) {
    assert.ok(tall.allAreas[i].top - tall.allAreas[i - 1].top > 800);
  }
});

test("referrerFor sends the full page address only to the page's own site", () => {
  const { referrerFor } = CTLFilter;
  const page = "https://user:pw@news.com/a/b?token=1#frag";
  assert.equal(referrerFor("https://news.com/i.jpg", page), "https://news.com/a/b?token=1");
  assert.equal(referrerFor("https://img.news.com/i.jpg", page), "https://news.com/");
  assert.equal(referrerFor("https://cdn.net/i.jpg", page), "https://news.com/");
  assert.equal(referrerFor("http://cdn.net/i.jpg", page), "");
  assert.equal(referrerFor("http://cdn.net/i.jpg", "http://news.com/x"), "http://news.com/");
  assert.equal(referrerFor("https://cdn.net/i.jpg", "about:blank"), "");
  assert.equal(referrerFor("https://cdn.net/i.jpg", ""), "");
});

test("describeFormat and background color helpers", () => {
  assert.equal(CTLPlaceholder.describeFormat("image/jpeg", "https://x/a"), "JPG");
  assert.equal(CTLPlaceholder.describeFormat("", "https://x/clip.webm?x=1"), "WEBM");
  assert.equal(CTLPlaceholder.describeFormat("application/octet-stream", "https://x/blob"), "");
  assert.deepEqual(CTLPlaceholder.parseCssColor("rgba(0, 0, 0, 0)"), { r: 0, g: 0, b: 0, a: 0 });
  assert.equal(CTLPlaceholder.isDarkColor(CTLPlaceholder.parseCssColor("rgb(18, 18, 18)")), true);
  assert.equal(CTLPlaceholder.isDarkColor(CTLPlaceholder.parseCssColor("rgb(255, 255, 255)")), false);
});
