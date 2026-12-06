import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ICONS_DIR = path.resolve(__dirname, "..", "src", "icons");

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) {
      c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, "ascii");
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function encodePNG(width, height, rgba) {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0; // filter none
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }

  const compressed = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    signature,
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", compressed),
    pngChunk("IEND", Buffer.alloc(0))
  ]);
}

function blendPixel(rgba, width, height, x, y, r, g, b, a) {
  if (x < 0 || y < 0 || x >= width || y >= height || a <= 0) return;
  const idx = (y * width + x) * 4;
  const srcA = a / 255;
  const dstA = rgba[idx + 3] / 255;
  const outA = srcA + dstA * (1 - srcA);
  if (outA <= 0) return;
  rgba[idx] = Math.round((r * srcA + rgba[idx] * dstA * (1 - srcA)) / outA);
  rgba[idx + 1] = Math.round((g * srcA + rgba[idx + 1] * dstA * (1 - srcA)) / outA);
  rgba[idx + 2] = Math.round((b * srcA + rgba[idx + 2] * dstA * (1 - srcA)) / outA);
  rgba[idx + 3] = Math.round(outA * 255);
}

function sdfRoundedRect(px, py, cx, cy, hw, hh, r) {
  const dx = Math.abs(px - cx) - hw + r;
  const dy = Math.abs(py - cy) - hh + r;
  const out = Math.hypot(Math.max(dx, 0), Math.max(dy, 0));
  const inside = Math.min(Math.max(dx, dy), 0);
  return out + inside - r;
}

function sdfSegment(px, py, ax, ay, bx, by) {
  const pax = px - ax;
  const pay = py - ay;
  const bax = bx - ax;
  const bay = by - ay;
  const h = Math.max(0, Math.min(1, (pax * bax + pay * bay) / (bax * bax + bay * bay || 1)));
  return Math.hypot(pax - bax * h, pay - bay * h);
}

function renderIcon(size) {
  const rgba = Buffer.alloc(size * size * 4);
  const scale = size / 128;

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      // 2x2 supersampling for crisp anti-aliased edges
      let ar = 0;
      let ag = 0;
      let ab = 0;
      let aa = 0;

      for (let sy = 0; sy < 2; sy++) {
        for (let sx = 0; sx < 2; sx++) {
          const px = (x + (sx + 0.5) * 0.5) / scale;
          const py = (y + (sy + 0.5) * 0.5) / scale;

          let pr = 0;
          let pg = 0;
          let pb = 0;
          let pa = 0;

          // 1. Rounded blue gradient background
          const bgDist = sdfRoundedRect(px, py, 64, 64, 58, 58, 26);
          if (bgDist <= 0) {
            const t = Math.min(1, Math.max(0, (px + py) / 256));
            pr = Math.round(37 * (1 - t) + 29 * t);
            pg = Math.round(99 * (1 - t) + 78 * t);
            pb = Math.round(235 * (1 - t) + 216 * t);
            pa = 255;
          }

          // 2. Clean solid rounded photo frame outline
          const frameDist = Math.abs(sdfRoundedRect(px, py, 64, 58, 40, 30, 10));
          if (pa > 0 && frameDist <= 3.0) {
            pr = 255;
            pg = 255;
            pb = 255;
          }

          // 3. Sun circle inside photo frame
          const sunDist = Math.hypot(px - 46, py - 47);
          if (pa > 0 && sunDist <= 7) {
            pr = 147;
            pg = 197;
            pb = 253;
          }

          // 4. Mountain silhouette inside frame
          if (pa > 0 && px >= 32 && px <= 96 && py <= 80) {
            const leftPeak = py >= 58 + Math.abs(px - 54) * 1.0;
            const rightPeak = py >= 60 + Math.abs(px - 81) * 1.1;
            if (leftPeak || rightPeak) {
              pr = 248;
              pg = 250;
              pb = 252;
            }
          }

          // 5. Bottom-right dark badge + white download arrow
          const badgeDist = Math.hypot(px - 96, py - 94);
          if (badgeDist <= 22) {
            if (badgeDist >= 18) {
              pr = 255;
              pg = 255;
              pb = 255;
              pa = 255;
            } else {
              pr = 15;
              pg = 23;
              pb = 42;
              pa = 255;
              const dShaft = sdfSegment(px, py, 96, 84, 96, 101);
              const dLeft = sdfSegment(px, py, 89, 95, 96, 102);
              const dRight = sdfSegment(px, py, 103, 95, 96, 102);
              if (Math.min(dShaft, dLeft, dRight) <= 2.4) {
                pr = 255;
                pg = 255;
                pb = 255;
              }
            }
          }

          ar += pr * (pa / 255);
          ag += pg * (pa / 255);
          ab += pb * (pa / 255);
          aa += pa;
        }
      }

      const finalA = aa / 4;
      if (finalA > 0) {
        const norm = finalA / 255;
        blendPixel(
          rgba,
          size,
          size,
          x,
          y,
          Math.min(255, Math.round(ar / (4 * norm))),
          Math.min(255, Math.round(ag / (4 * norm))),
          Math.min(255, Math.round(ab / (4 * norm))),
          Math.round(finalA)
        );
      }
    }
  }

  return encodePNG(size, size, rgba);
}

fs.mkdirSync(ICONS_DIR, { recursive: true });
for (const size of [48, 96, 128]) {
  const png = renderIcon(size);
  const outPath = path.join(ICONS_DIR, `icon-${size}.png`);
  fs.writeFileSync(outPath, png);
  console.log(`Generated ${outPath} (${png.length} bytes)`);
}
