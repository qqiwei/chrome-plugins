/**
 * 生成扩展图标（无第三方依赖）。
 *
 *   node tools/make-icons.mjs
 *
 * 每套图标按 4 倍超采样绘制后缩小，输出 16/32/48/128 px：
 *   brand     品牌色时钟（默认图标）
 *   off       DeepSeek 空闲：绿色月牙
 *   peak      DeepSeek 高峰：红色太阳
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { deflateSync } from "node:zlib";

const OUT_DIR = "icons";
const SIZES = [16, 32, 48, 128];

const VARIANTS = {
  brand: { top: "#5B76FF", bottom: "#3B4FD8", glyph: "clock" },
  off: { top: "#19B67D", bottom: "#0B7C55", glyph: "moon" },
  peak: { top: "#F25C5C", bottom: "#C92F36", glyph: "sun" },
};

/* ---------------------------- 基础几何 ---------------------------- */

function disc(x, y, cx, cy, r) {
  return (x - cx) ** 2 + (y - cy) ** 2 <= r * r;
}

function ring(x, y, cx, cy, rOuter, rInner) {
  const d2 = (x - cx) ** 2 + (y - cy) ** 2;
  return d2 <= rOuter * rOuter && d2 >= rInner * rInner;
}

function segment(x, y, x1, y1, x2, y2, width) {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const len2 = dx * dx + dy * dy;
  let t = len2 === 0 ? 0 : ((x - x1) * dx + (y - y1) * dy) / len2;
  t = Math.max(0, Math.min(1, t));
  const px = x1 + t * dx;
  const py = y1 + t * dy;
  return (x - px) ** 2 + (y - py) ** 2 <= (width / 2) ** 2;
}

function roundedRect(x, y, size, radius) {
  const half = size / 2;
  const qx = Math.abs(x - half) - (half - radius);
  const qy = Math.abs(y - half) - (half - radius);
  const outside = Math.hypot(Math.max(qx, 0), Math.max(qy, 0));
  return outside + Math.min(Math.max(qx, qy), 0) - radius <= 0;
}

function hexToRgb(hex) {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function mix(a, b, t) {
  return [
    Math.round(a[0] + (b[0] - a[0]) * t),
    Math.round(a[1] + (b[1] - a[1]) * t),
    Math.round(a[2] + (b[2] - a[2]) * t),
  ];
}

/* ---------------------------- 绘制 ---------------------------- */

function glyphAt(kind, x, y, s) {
  // s 为画布边长；坐标为 0..1 归一化前先换算
  if (kind === "moon") {
    return disc(x, y, s * 0.485, s * 0.49, s * 0.245) && !disc(x, y, s * 0.615, s * 0.395, s * 0.215);
  }
  if (kind === "sun") {
    if (disc(x, y, s * 0.5, s * 0.5, s * 0.145)) return true;
    const cx = s * 0.5;
    const cy = s * 0.5;
    for (let i = 0; i < 8; i++) {
      const angle = (Math.PI / 4) * i;
      const x1 = cx + Math.cos(angle) * s * 0.205;
      const y1 = cy + Math.sin(angle) * s * 0.205;
      const x2 = cx + Math.cos(angle) * s * 0.305;
      const y2 = cy + Math.sin(angle) * s * 0.305;
      if (segment(x, y, x1, y1, x2, y2, s * 0.052)) return true;
    }
    return false;
  }
  // clock
  const cx = s * 0.5;
  const cy = s * 0.5;
  if (ring(x, y, cx, cy, s * 0.29, s * 0.21)) return true;
  if (segment(x, y, cx, cy, cx, cy - s * 0.175, s * 0.078)) return true;
  if (segment(x, y, cx, cy, cx + s * 0.13, cy + s * 0.075, s * 0.078)) return true;
  return disc(x, y, cx, cy, s * 0.055);
}

function render(size, variant) {
  const ss = size <= 32 ? 8 : 4;
  const big = size * ss;
  const top = hexToRgb(variant.top);
  const bottom = hexToRgb(variant.bottom);
  const radius = big * 0.255;
  const glyph = variant.glyph;

  // 先按超采样累积，再取平均
  const out = Buffer.alloc(size * size * 4);
  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      for (let sy = 0; sy < ss; sy++) {
        for (let sx = 0; sx < ss; sx++) {
          const x = px * ss + sx + 0.5;
          const y = py * ss + sy + 0.5;
          if (!roundedRect(x, y, big, radius)) continue;
          const bg = mix(top, bottom, y / big);
          let color = bg;
          if (glyphAt(glyph, x, y, big)) color = [255, 255, 255];
          r += color[0];
          g += color[1];
          b += color[2];
          a += 255;
        }
      }
      const samples = ss * ss;
      const offset = (py * size + px) * 4;
      const coverage = a / (255 * samples);
      out[offset] = Math.round(r / samples);
      out[offset + 1] = Math.round(g / samples);
      out[offset + 2] = Math.round(b / samples);
      out[offset + 3] = Math.round(coverage * 255);
    }
  }
  return out;
}

/* ---------------------------- PNG 编码 ---------------------------- */

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (const byte of buf) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([length, body, crc]);
}

function encodePng(size, rgba) {
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const raw = Buffer.alloc(size * (size * 4 + 1));
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0;
    rgba.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  }
  return Buffer.concat([
    signature,
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

/* ---------------------------- 主流程 ---------------------------- */

mkdirSync(OUT_DIR, { recursive: true });
for (const [name, variant] of Object.entries(VARIANTS)) {
  for (const size of SIZES) {
    const rgba = render(size, variant);
    const file = `${OUT_DIR}/${name}${size}.png`;
    writeFileSync(file, encodePng(size, rgba));
  }
  console.log(`icons: ${name}{${SIZES.join(",")}}.png`);
}
