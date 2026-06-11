// Generates the Velos toolbar/store icons (dark rounded tile with a cream "V")
// without any image dependencies. Run: node scripts/make-icons.js
const fs = require("node:fs");
const path = require("node:path");
const zlib = require("node:zlib");

const OUT_DIR = path.resolve(__dirname, "..", "icons");
const SIZES = [16, 32, 48, 128];

const BACKGROUND = { r: 5, g: 7, b: 11 };
const STROKE = { r: 243, g: 235, b: 200 };

function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  for (const size of SIZES) {
    const file = path.join(OUT_DIR, `icon${size}.png`);
    fs.writeFileSync(file, encodePng(size, size, renderIcon(size)));
    process.stdout.write(`${file}\n`);
  }
}

function renderIcon(size) {
  const pixels = new Uint8Array(size * size * 4);
  const cornerRadius = size * 0.22;
  const strokeHalfWidth = size * 0.085;
  // Smooth edges over roughly one device pixel.
  const aa = Math.max(0.6, size / 64);

  const vTop = size * 0.26;
  const vBottom = size * 0.78;
  const left = { x1: size * 0.28, y1: vTop, x2: size * 0.5, y2: vBottom };
  const right = { x1: size * 0.72, y1: vTop, x2: size * 0.5, y2: vBottom };

  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const px = x + 0.5;
      const py = y + 0.5;
      const tileAlpha = clamp01(
        roundedRectDistance(px, py, size, cornerRadius) / aa + 0.5
      );
      if (tileAlpha <= 0) {
        continue;
      }

      const strokeDistance = Math.min(
        segmentDistance(px, py, left),
        segmentDistance(px, py, right)
      );
      const strokeMix = clamp01((strokeHalfWidth - strokeDistance) / aa + 0.5);

      const offset = (y * size + x) * 4;
      pixels[offset] = Math.round(lerp(BACKGROUND.r, STROKE.r, strokeMix));
      pixels[offset + 1] = Math.round(lerp(BACKGROUND.g, STROKE.g, strokeMix));
      pixels[offset + 2] = Math.round(lerp(BACKGROUND.b, STROKE.b, strokeMix));
      pixels[offset + 3] = Math.round(255 * tileAlpha);
    }
  }

  return pixels;
}

// Signed inset from the rounded-rect edge: positive inside, negative outside.
function roundedRectDistance(px, py, size, radius) {
  const half = size / 2;
  const dx = Math.abs(px - half) - (half - radius);
  const dy = Math.abs(py - half) - (half - radius);
  const outside = Math.hypot(Math.max(dx, 0), Math.max(dy, 0));
  const inside = Math.min(Math.max(dx, dy), 0);
  return radius - (outside + inside);
}

function segmentDistance(px, py, segment) {
  const dx = segment.x2 - segment.x1;
  const dy = segment.y2 - segment.y1;
  const lengthSquared = dx * dx + dy * dy;
  const t = clamp01(((px - segment.x1) * dx + (py - segment.y1) * dy) / lengthSquared);
  return Math.hypot(px - (segment.x1 + t * dx), py - (segment.y1 + t * dy));
}

function clamp01(value) {
  return Math.min(1, Math.max(0, value));
}

function lerp(from, to, mix) {
  return from + (to - from) * mix;
}

function encodePng(width, height, rgbaPixels) {
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y += 1) {
    raw[y * (stride + 1)] = 0;
    Buffer.from(rgbaPixels.buffer, y * stride, stride).copy(raw, y * (stride + 1) + 1);
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // color type RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", zlib.deflateSync(raw, { level: 9 })),
    chunk("IEND", Buffer.alloc(0))
  ]);
}

function chunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([length, body, crc]);
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) {
    crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

main();
