const fs = require("fs");
const path = require("path");
const zlib = require("zlib");

function crc32(buf) {
  let crc = -1;
  for (let i = 0; i < buf.length; i++) {
    crc = crc ^ buf[i];
    for (let j = 0; j < 8; j++) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
  }
  return (crc ^ -1) >>> 0;
}

function clamp(v, lo = 0, hi = 1) {
  return v < lo ? lo : v > hi ? hi : v;
}

function smoothstep(edge0, edge1, x) {
  const t = clamp((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

function mix(a, b, t) {
  return a + (b - a) * t;
}

function sdRoundedBox(px, py, bx, by, r) {
  const qx = Math.abs(px) - bx + r;
  const qy = Math.abs(py) - by + r;
  const outDist = Math.hypot(Math.max(qx, 0), Math.max(qy, 0));
  const inDist = Math.min(Math.max(qx, qy), 0);
  return outDist + inDist - r;
}

function pointInConvexPoly(px, py, pts) {
  let sign = 0;
  let minEdgeDist = Infinity;
  for (let i = 0; i < pts.length; i++) {
    const [ax, ay] = pts[i];
    const [bx, by] = pts[(i + 1) % pts.length];
    const ex = bx - ax;
    const ey = by - ay;
    const len = Math.hypot(ex, ey) || 1;
    const cross = ex * (py - ay) - ey * (px - ax);
    const s = cross >= 0 ? 1 : -1;
    if (sign === 0) sign = s;
    else if (s !== sign) sign = 2; // outside
    minEdgeDist = Math.min(minEdgeDist, Math.abs(cross) / len);
  }
  return { inside: sign !== 2, edgeDist: minEdgeDist };
}

function sampleShaderStudioIcon(nx, ny) {
  // Normalized coords in [-1, 1]
  const px = nx * 2 - 1;
  const py = ny * 2 - 1;

  // Squircle container
  const badgeDist = sdRoundedBox(px, py, 0.86, 0.86, 0.34);
  if (badgeDist > 0.02) return [0, 0, 0, 0];

  const alpha = 1 - smoothstep(-0.015, 0.015, badgeDist);

  // Dark obsidian background with subtle diagonal violet-cyan aura
  const radial = Math.hypot(px * 0.9, (py + 0.1) * 0.9);
  const bgGlow = Math.exp(-radial * radial * 2.1);
  let r = mix(11, 34, bgGlow) + clamp(-px - py, 0, 1) * 10;
  let g = mix(14, 24, bgGlow) + clamp(px - py, 0, 1) * 8;
  let b = mix(26, 68, bgGlow);

  // Crisp subtle border inside squircle
  const rim = smoothstep(-0.08, -0.02, badgeDist) * (1 - smoothstep(-0.02, 0.005, badgeDist));
  r = mix(r, 118, rim * 0.65);
  g = mix(g, 92, rim * 0.65);
  b = mix(b, 246, rim * 0.75);

  // Isometric Shader Prism / Cube vertices (top, upper-right, upper-left, center, lower-left, lower-right, bottom)
  const top = [0.0, -0.58];
  const rightTop = [0.5, -0.26];
  const leftTop = [-0.5, -0.26];
  const center = [0.0, 0.04];
  const leftBot = [-0.5, 0.3];
  const rightBot = [0.5, 0.3];
  const bottom = [0.0, 0.6];

  const topFace = [top, rightTop, center, leftTop];
  const leftFace = [leftTop, center, bottom, leftBot];
  const rightFace = [center, rightTop, rightBot, bottom];

  const tHit = pointInConvexPoly(px, py, topFace);
  const lHit = pointInConvexPoly(px, py, leftFace);
  const rHit = pointInConvexPoly(px, py, rightFace);

  if (tHit.inside) {
    // Cyan -> Sky highlight gradient on top face
    const u = clamp((px + 0.5) / 1.0);
    const v = clamp((py + 0.58) / 0.62);
    const fr = mix(34, 96, u * 0.6 + v * 0.4);
    const fg = mix(211, 240, 1 - v * 0.4);
    const fb = mix(238, 255, u * 0.5 + 0.5);
    const edgeHi = 1 - smoothstep(0.0, 0.04, tHit.edgeDist);
    r = mix(fr, 224, edgeHi * 0.55);
    g = mix(fg, 248, edgeHi * 0.55);
    b = mix(fb, 255, edgeHi * 0.55);
  } else if (lHit.inside) {
    // Indigo -> Electric Violet on left face
    const v = clamp((py + 0.26) / 0.86);
    const fr = mix(109, 79, v);
    const fg = mix(90, 70, v);
    const fb = mix(246, 229, v);
    const edgeHi = 1 - smoothstep(0.0, 0.035, lHit.edgeDist);
    r = mix(fr, 165, edgeHi * 0.35);
    g = mix(fg, 180, edgeHi * 0.35);
    b = mix(fb, 252, edgeHi * 0.35);
  } else if (rHit.inside) {
    // Deep Violet -> Magenta on right face
    const v = clamp((py + 0.26) / 0.86);
    const fr = mix(168, 124, v);
    const fg = mix(85, 58, v);
    const fb = mix(247, 237, v);
    const edgeHi = 1 - smoothstep(0.0, 0.035, rHit.edgeDist);
    r = mix(fr, 232, edgeHi * 0.35);
    g = mix(fg, 121, edgeHi * 0.35);
    b = mix(fb, 249, edgeHi * 0.35);
  }

  // Glowing core spark at cube center
  const coreDist = Math.hypot(px - center[0], py - center[1]);
  const coreGlow = Math.exp(-coreDist * coreDist * 95.0);
  r = mix(r, 255, coreGlow * 0.72);
  g = mix(g, 255, coreGlow * 0.78);
  b = mix(b, 255, coreGlow * 0.85);

  return [
    Math.round(clamp(r, 0, 255)),
    Math.round(clamp(g, 0, 255)),
    Math.round(clamp(b, 0, 255)),
    Math.round(clamp(alpha * 255, 0, 255)),
  ];
}

function makePng(width, height) {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

  const ihdrData = Buffer.alloc(13);
  ihdrData.writeUInt32BE(width, 0);
  ihdrData.writeUInt32BE(height, 4);
  ihdrData[8] = 8; // bit depth
  ihdrData[9] = 6; // RGBA
  ihdrData[10] = 0; // compression
  ihdrData[11] = 0; // filter
  ihdrData[12] = 0; // interlace

  const ihdrChunk = Buffer.concat([Buffer.from("IHDR"), ihdrData]);
  const ihdrLen = Buffer.alloc(4);
  ihdrLen.writeUInt32BE(13, 0);
  const ihdrCrc = Buffer.alloc(4);
  ihdrCrc.writeUInt32BE(crc32(ihdrChunk), 0);
  const ihdr = Buffer.concat([ihdrLen, ihdrChunk, ihdrCrc]);

  // 4x4 supersampled anti-aliasing per pixel for crisp edges at 16..512px
  const ss = width <= 48 ? 4 : 2;
  const rawData = Buffer.alloc(height * (1 + width * 4));
  let pos = 0;
  for (let y = 0; y < height; y++) {
    rawData[pos++] = 0; // filter none
    for (let x = 0; x < width; x++) {
      let accR = 0;
      let accG = 0;
      let accB = 0;
      let accA = 0;
      for (let sy = 0; sy < ss; sy++) {
        for (let sx = 0; sx < ss; sx++) {
          const nx = (x + (sx + 0.5) / ss) / width;
          const ny = (y + (sy + 0.5) / ss) / height;
          const [sr, sg, sb, sa] = sampleShaderStudioIcon(nx, ny);
          accR += sr * sa;
          accG += sg * sa;
          accB += sb * sa;
          accA += sa;
        }
      }
      const samples = ss * ss;
      const avgA = accA / samples;
      rawData[pos++] = avgA > 0 ? Math.round(accR / accA) : 0;
      rawData[pos++] = avgA > 0 ? Math.round(accG / accA) : 0;
      rawData[pos++] = avgA > 0 ? Math.round(accB / accA) : 0;
      rawData[pos++] = Math.round(avgA);
    }
  }

  const deflated = zlib.deflateSync(rawData, { level: 9 });
  const idatLen = Buffer.alloc(4);
  idatLen.writeUInt32BE(deflated.length, 0);
  const idatChunk = Buffer.concat([Buffer.from("IDAT"), deflated]);
  const idatCrc = Buffer.alloc(4);
  idatCrc.writeUInt32BE(crc32(idatChunk), 0);
  const idat = Buffer.concat([idatLen, idatChunk, idatCrc]);

  const iendChunk = Buffer.from("IEND");
  const iendLen = Buffer.alloc(4);
  iendLen.writeUInt32BE(0, 0);
  const iendCrc = Buffer.alloc(4);
  iendCrc.writeUInt32BE(crc32(iendChunk), 0);
  const iend = Buffer.concat([iendLen, iendChunk, iendCrc]);

  return Buffer.concat([sig, ihdr, idat, iend]);
}

function makeMultiResIco(entries) {
  // entries: Array<{ size: number, png: Buffer }>
  const count = entries.length;
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // type = 1 (icon)
  header.writeUInt16LE(count, 4);

  const dirEntries = [];
  let offset = 6 + 16 * count;
  for (const { size, png } of entries) {
    const entry = Buffer.alloc(16);
    entry[0] = size >= 256 ? 0 : size; // width (0 means 256)
    entry[1] = size >= 256 ? 0 : size; // height (0 means 256)
    entry[2] = 0; // palette colors
    entry[3] = 0; // reserved
    entry.writeUInt16LE(1, 4); // color planes
    entry.writeUInt16LE(32, 6); // bpp
    entry.writeUInt32LE(png.length, 8);
    entry.writeUInt32LE(offset, 12);
    dirEntries.push(entry);
    offset += png.length;
  }

  return Buffer.concat([header, ...dirEntries, ...entries.map((e) => e.png)]);
}

const iconsDir = path.resolve(__dirname, "..", "src-tauri", "icons");
if (!fs.existsSync(iconsDir)) fs.mkdirSync(iconsDir, { recursive: true });

const png16 = makePng(16, 16);
const png32 = makePng(32, 32);
const png48 = makePng(48, 48);
const png128 = makePng(128, 128);
const png256 = makePng(256, 256);
const png512 = makePng(512, 512);
const ico = makeMultiResIco([
  { size: 16, png: png16 },
  { size: 32, png: png32 },
  { size: 48, png: png48 },
  { size: 256, png: png256 },
]);

fs.writeFileSync(path.join(iconsDir, "32x32.png"), png32);
fs.writeFileSync(path.join(iconsDir, "128x128.png"), png128);
fs.writeFileSync(path.join(iconsDir, "icon.png"), png512);
fs.writeFileSync(path.join(iconsDir, "icon.ico"), ico);

console.log("Icons created successfully:", fs.readdirSync(iconsDir));
