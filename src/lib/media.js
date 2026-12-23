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
    resolveMediaMimeType,
    ensureTypedBlob
  };

  root.CTLMedia = api;
  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
})(typeof globalThis !== "undefined" ? globalThis : self);
