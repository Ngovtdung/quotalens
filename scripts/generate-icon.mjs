import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

// Precomputed CRC32 lookup table for PNG chunks
const CRC_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) {
    c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  CRC_TABLE[i] = c >>> 0;
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcInput = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function hexRgb(hex) {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

// Signed distance to axis-aligned rounded rectangle centered at (cx, cy)
function sdRoundedRect(x, y, cx, cy, halfW, halfH, r) {
  const dx = Math.abs(x - cx) - halfW + r;
  const dy = Math.abs(y - cy) - halfH + r;
  const outside = Math.hypot(Math.max(dx, 0), Math.max(dy, 0));
  const inside = Math.min(Math.max(dx, dy), 0);
  return outside + inside - r;
}

// Distance from point (px, py) to line segment (ax, ay)-(bx, by)
function distToSegment(px, py, ax, ay, bx, by) {
  const abx = bx - ax;
  const aby = by - ay;
  const apx = px - ax;
  const apy = py - ay;
  const lenSq = abx * abx + aby * aby;
  const t = lenSq > 0 ? Math.max(0, Math.min(1, (apx * abx + apy * aby) / lenSq)) : 0;
  return Math.hypot(px - (ax + abx * t), py - (ay + aby * t));
}

// Distance from point (px, py) to circular arc with rounded caps
// Angles in degrees measured clockwise from +X (screen coordinates: +Y down)
function distToArc(px, py, cx, cy, radius, halfStroke, startDeg, endDeg) {
  const dx = px - cx;
  const dy = py - cy;
  let ang = (Math.atan2(dy, dx) * 180) / Math.PI;
  if (ang < 0) ang += 360;

  let s = ((startDeg % 360) + 360) % 360;
  let e = ((endDeg % 360) + 360) % 360;
  const span = ((e - s) % 360 + 360) % 360;
  const rel = ((ang - s) % 360 + 360) % 360;

  if (rel <= span) {
    return Math.abs(Math.hypot(dx, dy) - radius) - halfStroke;
  }
  const sRad = (s * Math.PI) / 180;
  const eRad = (e * Math.PI) / 180;
  const ds = Math.hypot(px - (cx + radius * Math.cos(sRad)), py - (cy + radius * Math.sin(sRad)));
  const de = Math.hypot(px - (cx + radius * Math.cos(eRad)), py - (cy + radius * Math.sin(eRad)));
  return Math.min(ds, de) - halfStroke;
}

function blendOver(dst, srcRgb, srcAlpha) {
  if (srcAlpha <= 0) return;
  const a = Math.max(0, Math.min(1, srcAlpha));
  const invA = 1 - a;
  const outA = a + dst[3] * invA;
  if (outA <= 0) {
    dst[0] = 0;
    dst[1] = 0;
    dst[2] = 0;
    dst[3] = 0;
    return;
  }
  dst[0] = (srcRgb[0] * a + dst[0] * dst[3] * invA) / outA;
  dst[1] = (srcRgb[1] * a + dst[1] * dst[3] * invA) / outA;
  dst[2] = (srcRgb[2] * a + dst[2] * dst[3] * invA) / outA;
  dst[3] = outA;
}

const COLORS = {
  bg: hexRgb('#18202A'),
  border: hexRgb('#2E3A4B'),
  track: hexRgb('#334155'),
  blue: hexRgb('#3B82F6'),
  teal: hexRgb('#14B8A6'),
  indigo: hexRgb('#6366F1'),
  white: hexRgb('#F8FAFC'),
};

// Matches assets/logo.svg geometry in 128x128 space
function sampleEmblem(x, y) {
  const px = [0, 0, 0, 0];

  // Outer rounded square container (x=12..116, rx=24)
  const outer = sdRoundedRect(x, y, 64, 64, 52, 52, 24);
  if (outer <= 0) {
    blendOver(px, COLORS.bg, 1);
  }

  // Subtle inner stroke border (x=18..110, rx=19, strokeWidth=2)
  const inner = sdRoundedRect(x, y, 64, 64, 46, 46, 19);
  if (Math.abs(inner) <= 1.0) {
    blendOver(px, COLORS.border, 1);
  }

  // Gauge arc center at (64, 62), radius 32, stroke width 9 (half=4.5)
  // Clockwise screen angles: 145 deg (bottom-left) through 270 deg (top) to 35 deg (bottom-right)
  if (distToArc(x, y, 64, 62, 32, 4.5, 145, 35) <= 0) {
    blendOver(px, COLORS.track, 1);
  }
  // Blue progress arc (145 -> 320 deg)
  if (distToArc(x, y, 64, 62, 32, 4.5, 145, 320) <= 0) {
    blendOver(px, COLORS.blue, 1);
  }
  // Teal segment arc (320 -> 12 deg)
  if (distToArc(x, y, 64, 62, 32, 4.5, 320, 12) <= 0) {
    blendOver(px, COLORS.teal, 1);
  }

  // Needle from (64, 64) to (83, 45), half width 2.25
  if (distToSegment(x, y, 64, 64, 83, 45) <= 2.25) {
    blendOver(px, COLORS.white, 1);
  }
  // Needle center hub circle (64, 64, r=6.5)
  if (Math.hypot(x - 64, y - 64) <= 6.5) {
    blendOver(px, COLORS.white, 1);
  }

  // Bottom metering bars (y=92..97, rx=2.5)
  if (sdRoundedRect(x, y, 46, 94.5, 8, 2.5, 2.5) <= 0) {
    blendOver(px, COLORS.blue, 1);
  }
  if (sdRoundedRect(x, y, 66, 94.5, 9, 2.5, 2.5) <= 0) {
    blendOver(px, COLORS.teal, 1);
  }
  if (sdRoundedRect(x, y, 84, 94.5, 6, 2.5, 2.5) <= 0) {
    blendOver(px, COLORS.indigo, 1);
  }

  return px;
}

export function generateIconPng(outPath = join(ROOT, 'assets', 'icon.png'), size = 128) {
  const SAMPLES = 4; // 4x4 supersampling for crisp antialiased curves
  const stride = size * 4 + 1;
  const raw = Buffer.alloc(stride * size);

  for (let y = 0; y < size; y++) {
    raw[y * stride] = 0; // filter type 0 (None)
    for (let x = 0; x < size; x++) {
      let rSum = 0;
      let gSum = 0;
      let bSum = 0;
      let aSum = 0;
      for (let sy = 0; sy < SAMPLES; sy++) {
        for (let sx = 0; sx < SAMPLES; sx++) {
          const sample = sampleEmblem(
            x + (sx + 0.5) / SAMPLES,
            y + (sy + 0.5) / SAMPLES
          );
          rSum += sample[0] * sample[3];
          gSum += sample[1] * sample[3];
          bSum += sample[2] * sample[3];
          aSum += sample[3];
        }
      }
      const total = SAMPLES * SAMPLES;
      const a = aSum / total;
      const offset = y * stride + 1 + x * 4;
      if (aSum > 0) {
        raw[offset] = Math.round(Math.max(0, Math.min(255, rSum / aSum)));
        raw[offset + 1] = Math.round(Math.max(0, Math.min(255, gSum / aSum)));
        raw[offset + 2] = Math.round(Math.max(0, Math.min(255, bSum / aSum)));
      }
      raw[offset + 3] = Math.round(Math.max(0, Math.min(255, a * 255)));
    }
  }

  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // color type RGBA
  ihdr[10] = 0; // compression
  ihdr[11] = 0; // filter
  ihdr[12] = 0; // interlace

  const idat = deflateSync(raw, { level: 9 });
  const png = Buffer.concat([
    signature,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);

  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, png);
  return { outPath, bytes: png.length, width: size, height: size };
}

const isMain =
  process.argv[1] &&
  resolve(process.argv[1]).toLowerCase() === resolve(fileURLToPath(import.meta.url)).toLowerCase();

if (isMain) {
  const result = generateIconPng();
  console.log(
    `[icon] Generated ${result.outPath} (${result.width}x${result.height}, ${(result.bytes / 1024).toFixed(1)} KB)`
  );
}
