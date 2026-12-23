(function (root) {
  "use strict";

  // Every placeholder starts with this exact markup, so its data: URL has a fixed prefix
  // that tells our own placeholders apart from anything the page puts in src/poster.
  const SVG_HEAD = '<svg xmlns="http://www.w3.org/2000/svg" data-ctl-ph="1"';
  const DATA_URL_PREFIX = "data:image/svg+xml;charset=utf-8,";
  const PLACEHOLDER_URL_PREFIX = DATA_URL_PREFIX + encodeURIComponent(SVG_HEAD);

  // Natural size used when the page declares no dimensions: square for images, 16:9 for video.
  const DEFAULT_SIZE = Object.freeze({
    image: Object.freeze({ width: 320, height: 320 }),
    video: Object.freeze({ width: 640, height: 360 })
  });

  const FONT_STACK =
    "system-ui, -apple-system, 'Segoe UI', Roboto, 'Noto Sans', 'Apple SD Gothic Neo', 'Malgun Gothic', 'Hiragino Sans', sans-serif";

  const PALETTES = Object.freeze({
    // Neutrals and the accent are steps of the toolbar icon's slate-blue frame.
    light: Object.freeze({
      bg: "#eef2f5",
      stripe: "rgba(79,113,147,0.07)",
      border: "rgba(79,113,147,0.30)",
      icon: "#4f7193",
      text: "#17232e",
      sub: "#536474",
      accent: "#3d6690",
      track: "rgba(61,102,144,0.18)",
      danger: "#b42318",
      play: "rgba(23,35,46,0.72)",
      playGlyph: "#ffffff"
    }),
    dark: Object.freeze({
      bg: "#1a2229",
      stripe: "rgba(143,169,194,0.06)",
      border: "rgba(143,169,194,0.28)",
      icon: "#8fa9c2",
      text: "#e7edf1",
      sub: "#9cadbb",
      accent: "#93b8dc",
      track: "rgba(147,184,220,0.22)",
      danger: "#f2877e",
      play: "rgba(231,237,241,0.86)",
      playGlyph: "#12181d"
    })
  });

  const FORMAT_BY_TYPE = {
    "image/jpeg": "JPG",
    "image/jpg": "JPG",
    "image/pjpeg": "JPG",
    "image/png": "PNG",
    "image/apng": "APNG",
    "image/gif": "GIF",
    "image/webp": "WEBP",
    "image/avif": "AVIF",
    "image/heic": "HEIC",
    "image/bmp": "BMP",
    "image/svg+xml": "SVG",
    "video/mp4": "MP4",
    "video/webm": "WEBM",
    "video/quicktime": "MOV",
    "video/ogg": "OGV",
    "video/x-matroska": "MKV",
    "video/3gpp": "3GP"
  };

  const FORMAT_BY_EXT = {
    jpg: "JPG",
    jpeg: "JPG",
    png: "PNG",
    apng: "APNG",
    gif: "GIF",
    webp: "WEBP",
    avif: "AVIF",
    heic: "HEIC",
    bmp: "BMP",
    mp4: "MP4",
    m4v: "MP4",
    webm: "WEBM",
    mov: "MOV",
    ogv: "OGV",
    mkv: "MKV",
    "3gp": "3GP"
  };

  function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
  }

  function num(value) {
    return String(Math.round(value * 100) / 100);
  }

  function positiveOr(value, fallback) {
    const n = Number(value);
    return Number.isFinite(n) && n >= 1 ? n : fallback;
  }

  /** Parses an HTML width/height attribute ("640", "640px"); percentages and keywords give null. */
  function parseDimension(value) {
    if (value === null || value === undefined) return null;
    const s = String(value).trim().toLowerCase();
    if (!s || s.endsWith("%")) return null;
    const m = /^(\d+(?:\.\d+)?)(?:px)?\b/.exec(s);
    if (!m) return null;
    const n = parseFloat(m[1]);
    return n >= 1 && n <= 20000 ? n : null;
  }

  /**
   * Natural size of the placeholder. Both dimensions known: use them as is.
   * One known: keep the default shape (square / 16:9) at that size. None: the default.
   */
  function resolveIntrinsicSize(kind, width, height) {
    const def = DEFAULT_SIZE[kind === "video" ? "video" : "image"];
    const w = Number(width) >= 1 ? Number(width) : null;
    const h = Number(height) >= 1 ? Number(height) : null;
    if (w && h) return { width: w, height: h, known: true };
    const ratio = def.height / def.width;
    if (w) return { width: w, height: Math.round(w * ratio * 100) / 100, known: false };
    if (h) return { width: Math.round((h / ratio) * 100) / 100, height: h, known: false };
    return { width: def.width, height: def.height, known: false };
  }

  /** Short format tag ("JPG", "MP4") from the response Content-Type, or else the URL extension. */
  function describeFormat(contentType, url) {
    const type = String(contentType || "").split(";")[0].trim().toLowerCase();
    if (FORMAT_BY_TYPE[type]) return FORMAT_BY_TYPE[type];
    try {
      const m = /\.([a-z0-9]{2,5})$/i.exec(new URL(url).pathname);
      if (m) return FORMAT_BY_EXT[m[1].toLowerCase()] || "";
    } catch (_) {}
    return "";
  }

  /** Parses a computed rgb()/rgba() color; other syntaxes give null. */
  function parseCssColor(value) {
    const m =
      /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:\s*[,/]\s*([\d.]+)(%)?)?\s*\)$/i.exec(
        String(value || "").trim()
      );
    if (!m) return null;
    let a = m[4] === undefined ? 1 : parseFloat(m[4]);
    if (m[5]) a /= 100;
    return { r: Number(m[1]), g: Number(m[2]), b: Number(m[3]), a };
  }

  function isDarkColor(color) {
    if (!color) return false;
    return (0.2126 * color.r + 0.7152 * color.g + 0.0722 * color.b) / 255 < 0.45;
  }

  function isWideChar(cp) {
    return (
      (cp >= 0x1100 && cp <= 0x115f) ||
      (cp >= 0x2e80 && cp <= 0xa4cf) ||
      (cp >= 0xac00 && cp <= 0xd7a3) ||
      (cp >= 0xf900 && cp <= 0xfaff) ||
      (cp >= 0xfe30 && cp <= 0xfe4f) ||
      (cp >= 0xff00 && cp <= 0xff60) ||
      (cp >= 0xffe0 && cp <= 0xffe6) ||
      cp >= 0x1f300
    );
  }

  /** Rough rendered width of a text run; errs wide so labels that would clip get dropped. */
  function estimateTextWidth(text, fontSize) {
    let units = 0;
    for (const ch of String(text || "")) {
      const cp = ch.codePointAt(0);
      if (cp === 0x20) units += 0.3;
      else if (isWideChar(cp)) units += 1;
      else if (cp === 0x2026) units += 0.9;
      else if (cp >= 0x41 && cp <= 0x5a) units += 0.68;
      else units += 0.58;
    }
    return units * fontSize;
  }

  function escapeXml(text) {
    return String(text)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function iconImage(cx, cy, s, pal) {
    return (
      `<g transform="translate(${num(cx - s / 2)} ${num(cy - s / 2)}) scale(${num(s / 24)})" ` +
      `fill="none" stroke="${pal.icon}" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">` +
      `<rect x="3" y="4" width="18" height="16" rx="3"/><circle cx="9" cy="9.5" r="1.7"/>` +
      `<path d="M4 17l5-5 4 4 2.5-2.5L20 18"/></g>`
    );
  }

  function iconPlay(cx, cy, s, pal) {
    const r = s / 2;
    return (
      `<circle cx="${num(cx)}" cy="${num(cy)}" r="${num(r)}" fill="${pal.play}"/>` +
      `<path d="M${num(cx - r * 0.26)} ${num(cy - r * 0.38)}L${num(cx + r * 0.4)} ${num(cy)}` +
      `L${num(cx - r * 0.26)} ${num(cy + r * 0.38)}Z" fill="${pal.playGlyph}"/>`
    );
  }

  function iconSpinner(cx, cy, s, pal) {
    const sw = Math.max(1.5, s / 9);
    const r = Math.max(1, s / 2 - sw / 2);
    const circ = 2 * Math.PI * r;
    return (
      `<g transform="translate(${num(cx)} ${num(cy)})">` +
      `<circle r="${num(r)}" fill="none" stroke="${pal.track}" stroke-width="${num(sw)}"/>` +
      `<circle r="${num(r)}" fill="none" stroke="${pal.accent}" stroke-width="${num(sw)}" ` +
      `stroke-linecap="round" stroke-dasharray="${num(circ * 0.28)} ${num(circ)}">` +
      `<animateTransform attributeName="transform" type="rotate" from="0" to="360" dur="0.9s" repeatCount="indefinite"/>` +
      `</circle></g>`
    );
  }

  function iconError(cx, cy, s, pal) {
    return (
      `<g transform="translate(${num(cx - s / 2)} ${num(cy - s / 2)}) scale(${num(s / 24)})" ` +
      `fill="none" stroke="${pal.danger}" stroke-width="1.9" stroke-linecap="round">` +
      `<circle cx="12" cy="12" r="9"/><path d="M12 7.5v5.5"/>` +
      `<circle cx="12" cy="16.4" r="0.6" fill="${pal.danger}"/></g>`
    );
  }

  function drawIcon(kind, state, cx, cy, s, pal) {
    if (state === "loading") return iconSpinner(cx, cy, s * 0.9, pal);
    if (state === "error") return iconError(cx, cy, s, pal);
    return kind === "video" ? iconPlay(cx, cy, s, pal) : iconImage(cx, cy, s, pal);
  }

  function drawText(text, size, weight, color, cx, cy) {
    return (
      `<text x="${num(cx)}" y="${num(cy)}" text-anchor="middle" dominant-baseline="central" ` +
      `font-family="${FONT_STACK}" font-size="${size}" font-weight="${weight}" fill="${color}">` +
      `${escapeXml(text)}</text>`
    );
  }

  function fitFontSize(text, sizes, maxWidth) {
    if (!text) return 0;
    for (const size of sizes) {
      if (estimateTextWidth(text, size) <= maxWidth) return size;
    }
    return 0;
  }

  // Tall placeholders repeat their label block so the tap hint stays in reach anywhere inside a
  // long image (webtoons, screenshots, infographics). Blocks sit one screen plus their own
  // height apart, so two never share the screen.
  const DEFAULT_VIEWPORT_HEIGHT = 800;
  const TALL_MAX_REPEATS = 20;

  function repeatCenters(h, viewportHeight, blockHeight) {
    const screen = positiveOr(viewportHeight, DEFAULT_VIEWPORT_HEIGHT) + blockHeight;
    // The first and last blocks stay at least a quarter screen away from the edges.
    const count = clamp(1 + Math.floor(h / screen - 0.5), 1, TALL_MAX_REPEATS);
    const step = Math.max(screen, h / TALL_MAX_REPEATS);
    const first = (h - step * (count - 1)) / 2;
    return Array.from({ length: count }, (_, i) => first + step * i);
  }

  // Kept quiet, so the tap label above it stays the first thing to read.
  const BUTTON_HEIGHT = 30;
  const BUTTON_PADDING = 12;
  // A tap this close around the button still counts as one on it, for a finger-sized target.
  const BUTTON_SLOP = 8;

  // The longest of the labels that fits the width, as a button.
  function fitButton(labels, maxWidth) {
    for (const text of labels) {
      const size = fitFontSize(text, [12, 11], maxWidth - BUTTON_PADDING * 2);
      if (size) return { text, size, width: estimateTextWidth(text, size) + BUTTON_PADDING * 2 };
    }
    return null;
  }

  function drawButton(button, cx, cy, pal) {
    return (
      `<rect x="${num(cx - button.width / 2)}" y="${num(cy - BUTTON_HEIGHT / 2)}" ` +
      `width="${num(button.width)}" height="${BUTTON_HEIGHT}" rx="${BUTTON_HEIGHT / 2}" ` +
      `fill="${pal.bg}" stroke="${pal.border}"/>` +
      drawText(button.text, button.size, 400, pal.sub, cx, cy)
    );
  }

  // Icon with up to two text lines and the "all images" button, centered (or repeated
  // vertically on tall boxes). Returns "" when even the icon does not fit.
  function layoutFull(ctx) {
    const { w, h, cx, kind, state, pal, lines, buttonLabels, viewportHeight } = ctx;
    const iconSize = state === "blocked" && kind === "video" ? 44 : 30;
    const maxTextWidth = w - 20;
    const rows = [{ icon: true, gap: 0, height: iconSize }];

    for (const { text, strong } of lines) {
      const size = fitFontSize(text, strong ? [16, 15, 13, 12, 11] : [13, 12, 11], maxTextWidth);
      if (!size) continue;
      rows.push({
        text,
        size,
        weight: strong ? 600 : 400,
        color: strong ? pal.text : pal.sub,
        gap: rows.length > 1 ? 3 : 10,
        height: Math.ceil(size * 1.3)
      });
    }
    const button = fitButton(buttonLabels, maxTextWidth);
    if (button) rows.push({ button, gap: 12, height: BUTTON_HEIGHT });

    const totalOf = () => rows.reduce((sum, row) => sum + row.gap + row.height, 0);
    while (rows.length > 1 && totalOf() > h - 16) rows.pop();
    const blockHeight = totalOf();
    if (blockHeight > h - 12) return "";

    let out = "";
    for (const cy of repeatCenters(h, viewportHeight, blockHeight)) {
      let y = cy - blockHeight / 2;
      for (const row of rows) {
        y += row.gap;
        const mid = y + row.height / 2;
        if (row.icon) {
          out += drawIcon(kind, state, cx, mid, iconSize, pal);
        } else if (row.button) {
          out += drawButton(row.button, cx, mid, pal);
          ctx.allAreas.push({
            left: cx - row.button.width / 2 - BUTTON_SLOP,
            right: cx + row.button.width / 2 + BUTTON_SLOP,
            top: y - BUTTON_SLOP,
            bottom: y + row.height + BUTTON_SLOP
          });
        } else {
          out += drawText(row.text, row.size, row.weight, row.color, cx, mid);
        }
        y += row.height;
      }
    }
    return out;
  }

  // Smaller boxes: icon plus, if room, the file size.
  function layoutCompact(ctx) {
    const { w, h, cx, kind, state, pal, shortText, viewportHeight } = ctx;
    const minSide = Math.min(w, h);
    const iconSize = clamp(minSide * (state === "blocked" && kind === "video" ? 0.5 : 0.42), 14, 28);
    const text = state === "error" ? "" : shortText;
    const textSize = 11;
    const lineHeight = 14;
    const fits =
      text &&
      estimateTextWidth(text, textSize) <= w - 8 &&
      h >= iconSize + 4 + lineHeight + 6;
    const blockHeight = fits ? iconSize + 4 + lineHeight : iconSize;
    let out = "";
    for (const cy of repeatCenters(h, viewportHeight, blockHeight)) {
      if (!fits) {
        out += drawIcon(kind, state, cx, cy, iconSize, pal);
      } else {
        const top = cy - blockHeight / 2;
        out +=
          drawIcon(kind, state, cx, top + iconSize / 2, iconSize, pal) +
          drawText(text, textSize, 600, pal.text, cx, top + iconSize + 4 + lineHeight / 2);
      }
    }
    return out;
  }

  /**
   * Draws the placeholder. Returns its SVG markup and `allAreas`, the boxes (in viewBox units)
   * where a tap means the "all images" button; empty when the button is not shown.
   *  - width/height: natural size, which drives layout wherever the page leaves a dimension auto.
   *  - boxWidth/boxHeight: the size the element is actually drawn at. It becomes the viewBox, so
   *    text and icons are drawn at 1:1 CSS pixels instead of being scaled with the box.
   *  - viewportHeight: the visible screen height, which spaces the labels of a tall box.
   *  - text: { size, short, action, loading, retry, all, allShort } labels, already localized.
   */
  function drawPlaceholder(opts) {
    const o = opts || {};
    const kind = o.kind === "video" ? "video" : "image";
    const state = o.state === "loading" || o.state === "error" ? o.state : "blocked";
    const pal = o.dark ? PALETTES.dark : PALETTES.light;
    const def = DEFAULT_SIZE[kind];
    const iw = positiveOr(o.width, def.width);
    const ih = positiveOr(o.height, def.height);
    const w = positiveOr(o.boxWidth, iw);
    const h = positiveOr(o.boxHeight, ih);
    const cx = w / 2;
    const radius = kind === "video" ? 0 : Math.min(8, w / 8, h / 8);
    const labels = o.text || {};

    // What a tap does (or what is going on) is the strong line; the size is a detail beside it.
    const size = { text: labels.size, strong: false };
    const lines =
      state === "error"
        ? [{ text: labels.retry, strong: true }, size]
        : [size, { text: state === "loading" ? labels.loading : labels.action, strong: true }];

    const ctx = {
      w,
      h,
      cx,
      kind,
      state,
      pal,
      lines,
      shortText: labels.short || "",
      buttonLabels:
        kind === "image" && state !== "loading" ? [labels.all, labels.allShort].filter(Boolean) : [],
      allAreas: [],
      viewportHeight: o.viewportHeight
    };
    let content = "";
    if (w >= 120 && h >= 96) content = layoutFull(ctx);
    if (!content && w >= 44 && h >= 36) content = layoutCompact(ctx);
    if (!content) content = drawIcon(kind, state, cx, h / 2, clamp(Math.min(w, h) * 0.6, 6, 20), pal);

    const svg =
      `${SVG_HEAD} width="${num(iw)}" height="${num(ih)}" viewBox="0 0 ${num(w)} ${num(h)}" ` +
      `preserveAspectRatio="xMidYMid slice">` +
      `<defs><pattern id="s" width="12" height="12" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">` +
      `<rect width="6" height="12" fill="${pal.stripe}"/></pattern></defs>` +
      `<rect width="${num(w)}" height="${num(h)}" rx="${num(radius)}" fill="${pal.bg}"/>` +
      `<rect x="0.5" y="0.5" width="${num(Math.max(0, w - 1))}" height="${num(Math.max(0, h - 1))}" ` +
      `rx="${num(Math.max(0, radius - 0.5))}" fill="url(#s)" ` +
      `stroke="${state === "loading" ? pal.accent : pal.border}"/>` +
      content +
      `</svg>`;
    return { svg, allAreas: ctx.allAreas };
  }

  function buildPlaceholderSvg(opts) {
    return drawPlaceholder(opts).svg;
  }

  /** The placeholder as a data: URL, with the button areas of drawPlaceholder(). */
  function buildPlaceholder(opts) {
    const { svg, allAreas } = drawPlaceholder(opts);
    return { url: DATA_URL_PREFIX + encodeURIComponent(svg), allAreas };
  }

  function isPlaceholderUrl(url) {
    return typeof url === "string" && url.startsWith(PLACEHOLDER_URL_PREFIX);
  }

  const api = {
    PLACEHOLDER_URL_PREFIX,
    DEFAULT_SIZE,
    PALETTES,
    parseDimension,
    resolveIntrinsicSize,
    describeFormat,
    parseCssColor,
    isDarkColor,
    estimateTextWidth,
    buildPlaceholderSvg,
    buildPlaceholder,
    isPlaceholderUrl
  };

  root.CTLPlaceholder = api;
  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
})(typeof globalThis !== "undefined" ? globalThis : self);
