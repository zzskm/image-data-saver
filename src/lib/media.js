(function (root) {
  "use strict";

  const MIME_ALIASES = {
    "image/jpg": "image/jpeg",
    "image/pjpeg": "image/jpeg",
    "image/x-jpeg": "image/jpeg",
    "image/x-jpg": "image/jpeg",
    "image/x-png": "image/png",
    "image/x-webp": "image/webp",
    "image/x-gif": "image/gif",
    "image/x-ms-bmp": "image/bmp",
    "image/x-bmp": "image/bmp",
    "image/bmp": "image/bmp",
    "image/vnd.microsoft.icon": "image/x-icon",
    "image/ico": "image/x-icon",
    "image/svg": "image/svg+xml",
    "image/heif": "image/heic",
    "image/heic-sequence": "image/heic",
    "image/heif-sequence": "image/heic",
    "video/x-mp4": "video/mp4",
    "video/x-m4v": "video/mp4",
    "video/x-webm": "video/webm",
    "video/x-quicktime": "video/quicktime"
  };

  const GENERIC_TYPES = new Set([
    "",
    "application/octet-stream",
    "binary/octet-stream",
    "application/binary",
    "application/download",
    "application/force-download",
    "unknown/unknown",
    "text/plain",
    "text/html"
  ]);

  const MIME_BY_EXT = {
    jpg: "image/jpeg",
    jpeg: "image/jpeg",
    jpe: "image/jpeg",
    jfif: "image/jpeg",
    pjpeg: "image/jpeg",
    png: "image/png",
    apng: "image/apng",
    gif: "image/gif",
    webp: "image/webp",
    avif: "image/avif",
    heic: "image/heic",
    heif: "image/heic",
    bmp: "image/bmp",
    svg: "image/svg+xml",
    ico: "image/x-icon",
    jxl: "image/jxl",
    mp4: "video/mp4",
    m4v: "video/mp4",
    webm: "video/webm",
    mov: "video/quicktime",
    ogv: "video/ogg",
    mkv: "video/x-matroska",
    "3gp": "video/3gpp"
  };

  const EXT_BY_MIME = {
    "image/jpeg": "jpg",
    "image/png": "png",
    "image/apng": "png",
    "image/gif": "gif",
    "image/webp": "webp",
    "image/avif": "avif",
    "image/heic": "heic",
    "image/bmp": "bmp",
    "image/svg+xml": "svg",
    "image/x-icon": "ico",
    "image/jxl": "jxl",
    "video/mp4": "mp4",
    "video/webm": "webm",
    "video/quicktime": "mov",
    "video/ogg": "ogv",
    "video/x-matroska": "mkv",
    "video/3gpp": "3gp"
  };

  const EQUIVALENT_EXTS = {
    "image/jpeg": new Set(["jpg", "jpeg", "jpe", "jfif"]),
    "image/png": new Set(["png", "apng"]),
    "image/apng": new Set(["png", "apng"]),
    "image/heic": new Set(["heic", "heif"]),
    "video/mp4": new Set(["mp4", "m4v"])
  };

  const SERVER_SCRIPT_EXT_RE = /\.(php|phtml|asp|aspx|jsp|jspx|cgi|pl|do|action|ashx|axd|cfm)$/i;
  const GENERIC_STEM_RE = /^(?:viewimage|getimage|getimg|image|img|photo|pic|file|download|proxy|attachment|media|showimage|fetch|index|default)$/i;

  function normalizeMimeType(rawMime) {
    if (!rawMime || typeof rawMime !== "string") return "";
    const cleaned = rawMime.split(";")[0].trim().toLowerCase();
    if (GENERIC_TYPES.has(cleaned)) return "";
    if (MIME_ALIASES[cleaned]) return MIME_ALIASES[cleaned];
    if (cleaned.startsWith("image/") || cleaned.startsWith("video/")) {
      return cleaned;
    }
    return "";
  }

  function toUint8Array(input) {
    if (!input) return null;
    if (input instanceof Uint8Array) return input;
    if (input instanceof ArrayBuffer) return new Uint8Array(input);
    if (ArrayBuffer.isView(input)) {
      return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
    }
    return null;
  }

  function asciiSlice(bytes, start, end) {
    let out = "";
    const limit = Math.min(bytes.length, end);
    for (let i = start; i < limit; i++) {
      out += String.fromCharCode(bytes[i]);
    }
    return out;
  }

  function sniffFtypMime(bytes) {
    if (bytes.length < 12 || asciiSlice(bytes, 4, 8) !== "ftyp") return "";
    const major = asciiSlice(bytes, 8, 12).toLowerCase();
    const boxSize =
      ((bytes[0] << 24) >>> 0) + (bytes[1] << 16) + (bytes[2] << 8) + bytes[3];
    const compatEnd = Math.min(bytes.length, boxSize >= 16 ? boxSize : bytes.length);
    const brands = [major];
    for (let i = 16; i + 4 <= compatEnd; i += 4) {
      brands.push(asciiSlice(bytes, i, i + 4).toLowerCase());
    }

    if (brands.some((b) => b === "avif" || b === "avis")) return "image/avif";
    if (
      brands.some(
        (b) =>
          b === "heic" ||
          b === "heix" ||
          b === "hevc" ||
          b === "hevx" ||
          b === "heim" ||
          b === "heis" ||
          b === "hevm" ||
          b === "hevs"
      )
    ) {
      return "image/heic";
    }
    if (major === "mif1" || major === "msf1") return "image/heic";
    if (major === "qt  ") return "video/quicktime";
    if (major.startsWith("3gp")) return "video/3gpp";
    if (
      brands.some(
        (b) =>
          b === "isom" ||
          b === "iso2" ||
          b === "iso3" ||
          b === "iso4" ||
          b === "iso5" ||
          b === "iso6" ||
          b === "mp41" ||
          b === "mp42" ||
          b === "avc1" ||
          b === "m4v " ||
          b === "m4b " ||
          b === "dash" ||
          b === "f4v "
      )
    ) {
      return "video/mp4";
    }
    return "";
  }

  function sniffMimeType(input) {
    const bytes = toUint8Array(input);
    if (!bytes || bytes.length < 2) return "";

    // JPEG: FF D8 FF
    if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
      return "image/jpeg";
    }
    // PNG: 89 50 4E 47 0D 0A 1A 0A
    if (
      bytes.length >= 8 &&
      bytes[0] === 0x89 &&
      bytes[1] === 0x50 &&
      bytes[2] === 0x4e &&
      bytes[3] === 0x47 &&
      bytes[4] === 0x0d &&
      bytes[5] === 0x0a &&
      bytes[6] === 0x1a &&
      bytes[7] === 0x0a
    ) {
      return "image/png";
    }
    // GIF: GIF87a / GIF89a
    if (bytes.length >= 6) {
      const sig6 = asciiSlice(bytes, 0, 6);
      if (sig6 === "GIF87a" || sig6 === "GIF89a") return "image/gif";
    }
    // WEBP: RIFF....WEBP
    if (
      bytes.length >= 12 &&
      asciiSlice(bytes, 0, 4) === "RIFF" &&
      asciiSlice(bytes, 8, 12) === "WEBP"
    ) {
      return "image/webp";
    }
    // JPEG XL
    if (bytes[0] === 0xff && bytes[1] === 0x0a) {
      return "image/jxl";
    }
    if (
      bytes.length >= 12 &&
      bytes[0] === 0x00 &&
      bytes[1] === 0x00 &&
      bytes[2] === 0x00 &&
      bytes[3] === 0x0c &&
      bytes[4] === 0x4a &&
      bytes[5] === 0x58 &&
      bytes[6] === 0x4c &&
      bytes[7] === 0x20 &&
      bytes[8] === 0x0d &&
      bytes[9] === 0x0a &&
      bytes[10] === 0x87 &&
      bytes[11] === 0x0a
    ) {
      return "image/jxl";
    }
    // ISO BMFF (AVIF, HEIC, MP4, MOV, 3GP)
    const ftyp = sniffFtypMime(bytes);
    if (ftyp) return ftyp;

    // WebM / Matroska (EBML header)
    if (
      bytes.length >= 4 &&
      bytes[0] === 0x1a &&
      bytes[1] === 0x45 &&
      bytes[2] === 0xdf &&
      bytes[3] === 0xa3
    ) {
      const head = asciiSlice(bytes, 0, 128).toLowerCase();
      if (head.includes("webm")) return "video/webm";
      if (head.includes("matroska")) return "video/x-matroska";
    }
    // Ogg
    if (bytes.length >= 4 && asciiSlice(bytes, 0, 4) === "OggS") {
      return "video/ogg";
    }
    // ICO
    if (
      bytes.length >= 4 &&
      bytes[0] === 0x00 &&
      bytes[1] === 0x00 &&
      bytes[2] === 0x01 &&
      bytes[3] === 0x00
    ) {
      return "image/x-icon";
    }
    // BMP: BM (guarded by reasonable minimum length)
    if (bytes.length >= 14 && bytes[0] === 0x42 && bytes[1] === 0x4d) {
      return "image/bmp";
    }
    // SVG (text-based)
    const textStart = asciiSlice(bytes, 0, 512)
      .replace(/^\xef\xbb\xbf/, "")
      .trimStart()
      .toLowerCase();
    if (
      textStart.startsWith("<svg") ||
      ((textStart.startsWith("<?xml") ||
        textStart.startsWith("<!--") ||
        textStart.startsWith("<!doctype svg")) &&
        /<svg[\s>]/i.test(textStart))
    ) {
      return "image/svg+xml";
    }

    return "";
  }

  function mimeFromUrl(url) {
    if (!url || typeof url !== "string") return "";
    try {
      const m = /\.([a-z0-9]{2,5})$/i.exec(new URL(url).pathname);
      if (m) return MIME_BY_EXT[m[1].toLowerCase()] || "";
    } catch (_) {}
    return "";
  }

  function extensionForMime(mimeType) {
    const normalized = normalizeMimeType(mimeType);
    return normalized ? EXT_BY_MIME[normalized] || "" : "";
  }

  /**
   * Resolves the canonical IANA MIME type for an image or video.
   * Magic bytes win over server headers so mislabeled files (e.g. "image/jpg" or
   * "application/octet-stream") never get saved as ".bin".
   */
  function resolveMediaMimeType({ headerType, blobType, bytes, url } = {}) {
    const sniffed = sniffMimeType(bytes);
    const header = normalizeMimeType(headerType);
    if (sniffed) {
      if (sniffed === "image/png" && header === "image/apng") return "image/apng";
      return sniffed;
    }
    if (header) return header;
    const fromBlob = normalizeMimeType(blobType);
    if (fromBlob) return fromBlob;
    return mimeFromUrl(url);
  }

  function decodePercentSafe(value) {
    try {
      return decodeURIComponent(value);
    } catch (_) {
      return value;
    }
  }

  function parseContentDispositionFilename(headerValue) {
    if (!headerValue || typeof headerValue !== "string") return "";

    // RFC 5987 extended parameter: filename*=UTF-8''percent-encoded
    const extMatch = /filename\*\s*=\s*([^;]+)/i.exec(headerValue);
    if (extMatch) {
      let raw = extMatch[1].trim();
      if (raw.startsWith('"') && raw.endsWith('"')) raw = raw.slice(1, -1);
      const parts = raw.split("''");
      const encoded = parts.length >= 2 ? parts.slice(1).join("''") : raw;
      const decoded = decodePercentSafe(encoded.trim());
      const cleaned = sanitizeFilename(decoded);
      if (cleaned) return cleaned;
    }

    const plainMatch = /filename\s*=\s*(?:"((?:\\.|[^"\\])*)"|([^;\r\n]+))/i.exec(headerValue);
    if (plainMatch) {
      const raw = plainMatch[1] !== undefined ? plainMatch[1].replace(/\\(.)/g, "$1") : plainMatch[2];
      const cleaned = sanitizeFilename(decodePercentSafe(raw.trim()));
      if (cleaned) return cleaned;
    }

    return "";
  }

  function sanitizeFilename(name) {
    if (!name || typeof name !== "string") return "";
    // Keep only the basename (strip any directory components).
    const base = name.split(/[/\\]/).pop() || "";
    let cleaned = base
      .replace(/[\x00-\x1f\x7f<>:"|?*]/g, "_")
      .trim()
      .replace(/^\.+/, "")
      .replace(/[. ]+$/, "");
    if (!cleaned || cleaned === "." || cleaned === "..") return "";
    if (cleaned.length > 160) {
      const dot = cleaned.lastIndexOf(".");
      if (dot > 0 && cleaned.length - dot <= 10) {
        const ext = cleaned.slice(dot);
        cleaned = cleaned.slice(0, 160 - ext.length).replace(/[. ]+$/, "") + ext;
      } else {
        cleaned = cleaned.slice(0, 160).replace(/[. ]+$/, "");
      }
    }
    return cleaned;
  }

  function extractUrlBasename(url) {
    if (!url || typeof url !== "string") return "";
    try {
      const pathname = new URL(url).pathname;
      const last = pathname.split("/").pop() || "";
      if (!last) return "";
      return sanitizeFilename(decodePercentSafe(last));
    } catch (_) {
      return "";
    }
  }

  function splitStemAndExt(filename) {
    const dot = filename.lastIndexOf(".");
    if (dot <= 0) return { stem: filename, ext: "" };
    const ext = filename.slice(dot + 1).toLowerCase();
    if (!/^[a-z0-9]{1,8}$/.test(ext)) return { stem: filename, ext: "" };
    return { stem: filename.slice(0, dot), ext };
  }

  function ensureExtensionForMime(filename, mimeType) {
    const targetExt = extensionForMime(mimeType);
    if (!targetExt) return filename;
    const { stem, ext } = splitStemAndExt(filename);
    const normalizedMime = normalizeMimeType(mimeType);
    const equiv = EQUIVALENT_EXTS[normalizedMime];
    if (ext && (ext === targetExt || (equiv && equiv.has(ext)))) {
      return filename;
    }
    // Replace missing, generic (.bin/.tmp), server-script (.php), or mismatched extensions.
    return `${stem || "image"}.${targetExt}`;
  }

  /**
   * Builds a clean downloadable filename preserving the original name when available
   * and guaranteeing the extension matches the actual media MIME type.
   */
  function deriveFilename({ url, finalUrl, contentDisposition, mimeType, fallbackStem } = {}) {
    const fromHeader = parseContentDispositionFilename(contentDisposition);
    if (fromHeader) {
      return ensureExtensionForMime(fromHeader, mimeType);
    }

    const fallback = sanitizeFilename(fallbackStem || "image") || "image";
    const candidates = [finalUrl, url];
    for (const candidate of candidates) {
      const base = extractUrlBasename(candidate);
      if (!base) continue;
      if (SERVER_SCRIPT_EXT_RE.test(base)) continue;
      const { stem, ext } = splitStemAndExt(base);
      if (!stem || (GENERIC_STEM_RE.test(stem) && !MIME_BY_EXT[ext])) continue;
      return ensureExtensionForMime(base, mimeType);
    }

    return ensureExtensionForMime(fallback, mimeType);
  }

  function ensureTypedBlob(blob, mimeType) {
    if (!blob || !mimeType) return blob;
    const normalized = normalizeMimeType(mimeType);
    if (!normalized || blob.type === normalized) return blob;
    try {
      return blob.slice(0, blob.size, normalized);
    } catch (_) {
      return blob;
    }
  }

  const api = {
    normalizeMimeType,
    sniffMimeType,
    mimeFromUrl,
    extensionForMime,
    resolveMediaMimeType,
    parseContentDispositionFilename,
    sanitizeFilename,
    deriveFilename,
    ensureTypedBlob
  };

  root.CTLMedia = api;
  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
})(typeof globalThis !== "undefined" ? globalThis : self);
