import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const CTLMedia = require("../src/lib/media.js");

function bytes(...values) {
  return new Uint8Array(values);
}

test("normalizeMimeType canonicalizes aliases and rejects generic binary types", () => {
  assert.equal(CTLMedia.normalizeMimeType("image/jpg"), "image/jpeg");
  assert.equal(CTLMedia.normalizeMimeType("image/pjpeg; charset=binary"), "image/jpeg");
  assert.equal(CTLMedia.normalizeMimeType("image/x-png"), "image/png");
  assert.equal(CTLMedia.normalizeMimeType("image/x-webp"), "image/webp");
  assert.equal(CTLMedia.normalizeMimeType("image/svg"), "image/svg+xml");
  assert.equal(CTLMedia.normalizeMimeType("application/octet-stream"), "");
  assert.equal(CTLMedia.normalizeMimeType("binary/octet-stream"), "");
  assert.equal(CTLMedia.normalizeMimeType("text/plain"), "");
  assert.equal(CTLMedia.normalizeMimeType(""), "");
});

test("sniffMimeType detects real image and video formats from magic bytes", () => {
  assert.equal(CTLMedia.sniffMimeType(bytes(0xff, 0xd8, 0xff, 0xe0)), "image/jpeg");
  assert.equal(
    CTLMedia.sniffMimeType(bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)),
    "image/png"
  );
  assert.equal(CTLMedia.sniffMimeType(Buffer.from("GIF89a......")), "image/gif");
  assert.equal(CTLMedia.sniffMimeType(Buffer.from("RIFF1234WEBP")), "image/webp");
  assert.equal(CTLMedia.sniffMimeType(bytes(0x00, 0x00, 0x00, 0x1c, ...Buffer.from("ftypavif"), 0, 0, 0, 0, ...Buffer.from("mif1avif"))), "image/avif");
  assert.equal(CTLMedia.sniffMimeType(bytes(0x00, 0x00, 0x00, 0x18, ...Buffer.from("ftypheic"), 0, 0, 0, 0, ...Buffer.from("mif1"))), "image/heic");
  assert.equal(CTLMedia.sniffMimeType(bytes(0x00, 0x00, 0x00, 0x18, ...Buffer.from("ftypisom"), 0, 0, 0, 0, ...Buffer.from("mp42"))), "video/mp4");
  assert.equal(
    CTLMedia.sniffMimeType(bytes(0x1a, 0x45, 0xdf, 0xa3, 0x01, 0x00, ...Buffer.from("webm"))),
    "video/webm"
  );
  assert.equal(CTLMedia.sniffMimeType(Buffer.from("<?xml version=\"1.0\"?><svg xmlns=\"http://www.w3.org/2000/svg\"></svg>")), "image/svg+xml");
  assert.equal(CTLMedia.sniffMimeType(Buffer.from("BM" + "\0".repeat(12))), "image/bmp");
});

test("resolveMediaMimeType prefers magic bytes over bad or missing server headers", () => {
  // aagag.com sends non-standard "image/jpg".
  assert.equal(
    CTLMedia.resolveMediaMimeType({
      headerType: "image/jpg",
      blobType: "image/jpg",
      bytes: bytes(0xff, 0xd8, 0xff, 0xe0),
      url: "https://i.aagag.com/o/L9Rik.jpg"
    }),
    "image/jpeg"
  );

  // Server sends application/octet-stream for actual WebP bytes.
  assert.equal(
    CTLMedia.resolveMediaMimeType({
      headerType: "application/octet-stream",
      blobType: "application/octet-stream",
      bytes: Buffer.from("RIFF1234WEBP"),
      url: "https://dcimg7.dcinside.co.kr/viewimage.php?id=abc&no=123"
    }),
    "image/webp"
  );

  // Falls back to normalized header, then URL extension when bytes are unrecognized.
  assert.equal(
    CTLMedia.resolveMediaMimeType({
      headerType: "image/jpg",
      blobType: "",
      bytes: Buffer.from("unknown"),
      url: "https://example.com/file"
    }),
    "image/jpeg"
  );
  assert.equal(
    CTLMedia.resolveMediaMimeType({
      headerType: "",
      blobType: "",
      bytes: null,
      url: "https://example.com/pic.png?v=1"
    }),
    "image/png"
  );

  // Preserves APNG header when magic bytes match PNG.
  assert.equal(
    CTLMedia.resolveMediaMimeType({
      headerType: "image/apng",
      blobType: "image/apng",
      bytes: bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a),
      url: "https://example.com/anim.png"
    }),
    "image/apng"
  );
});

test("ensureTypedBlob re-types blobs with missing or non-standard MIME", () => {
  const raw = new Blob([bytes(0xff, 0xd8, 0xff, 0xe0)], { type: "application/octet-stream" });
  const fixed = CTLMedia.ensureTypedBlob(raw, "image/jpeg");
  assert.equal(fixed.type, "image/jpeg");
  assert.equal(fixed.size, raw.size);

  // Leaves an already-canonical blob instance untouched.
  assert.equal(CTLMedia.ensureTypedBlob(fixed, "image/jpeg"), fixed);
});
