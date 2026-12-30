// 用与桌面版一致的书本图形生成 Android 启动图标与前景图（无需额外依赖）
// 运行：node scripts/generate-icons.mjs
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const RES = path.resolve(__dirname, '../android/app/src/main/res');

const CRC = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return (data) => {
    let c = 0xFFFFFFFF;
    for (const b of data) c = t[(c ^ b) & 0xFF] ^ (c >>> 8);
    return (c ^ 0xFFFFFFFF) >>> 0;
  };
})();

function encodePng(size, rgba) {
  const raw = Buffer.alloc(size * (1 + size * 4));
  for (let y = 0; y < size; y++) {
    raw[y * (1 + size * 4)] = 0;
    Buffer.from(rgba.buffer, rgba.byteOffset + y * size * 4, size * 4).copy(raw, y * (1 + size * 4) + 1);
  }
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(CRC(body));
    return Buffer.concat([len, body, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0))
  ]);
}

function inRoundRect(x, y, x0, y0, x1, y1, r) {
  if (x < x0 || x > x1 || y < y0 || y > y1) return false;
  const cx = Math.min(Math.max(x, x0 + r), x1 - r);
  const cy = Math.min(Math.max(y, y0 + r), y1 - r);
  return (x - cx) ** 2 + (y - cy) ** 2 <= r ** 2;
}

// 在 256 坐标系里取色，返回 [r,g,b,a]；variant: legacy | round | fg
function shade(px, py, variant) {
  if (variant === 'legacy' || variant === 'round') {
    const inside =
      variant === 'round'
        ? (px - 128) ** 2 + (py - 128) ** 2 <= 128 ** 2
        : inRoundRect(px, py, 0, 0, 256, 256, 52);
    if (!inside) return [0, 0, 0, 0];
  }

  if (variant === 'legacy' || variant === 'round') {
    const t = (px + py) / 512;
    const bg = [
      Math.round(58 * (1 - t) + 24 * t),
      Math.round(122 * (1 - t) + 60 * t),
      Math.round(98 * (1 - t) + 50 * t),
      255
    ];
    return glyph(px, py, bg);
  }
  return glyph(px, py, [0, 0, 0, 0]);
}

function glyph(x, y, bg) {
  // 书框
  if (x >= 56 && x <= 200 && y >= 56 && y <= 200 && !(x > 64 && x < 192 && y > 64 && y < 192)) {
    return [255, 255, 255, 255];
  }
  // 书脊
  if (x >= 64 && x <= 78 && y >= 64 && y <= 192) return [255, 255, 255, 255];
  // 书页横线
  if (x >= 96 && x <= 172 && ((y >= 92 && y <= 98) || (y >= 118 && y <= 124))) return [255, 255, 255, 255];
  if (x >= 96 && x <= 150 && y >= 144 && y <= 150) return [255, 255, 255, 255];
  // 书签（金色，压在线条上方）
  if (x >= 152 && x <= 166 && y >= 64 && y <= 118) return [255, 214, 79, 255];
  return bg;
}

const SS = 4;
function render(size, variant) {
  const out = new Uint8ClampedArray(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let r = 0, g = 0, b = 0, a = 0;
      for (let sy = 0; sy < SS; sy++) {
        for (let sx = 0; sx < SS; sx++) {
          const px = ((x + (sx + 0.5) / SS) / size) * 256;
          const py = ((y + (sy + 0.5) / SS) / size) * 256;
          const c = shade(px, py, variant);
          const alpha = c[3] / 255;
          r += c[0] * alpha;
          g += c[1] * alpha;
          b += c[2] * alpha;
          a += alpha;
        }
      }
      const n = SS * SS;
      const i = (y * size + x) * 4;
      if (a > 0) {
        out[i] = Math.round(r / a);
        out[i + 1] = Math.round(g / a);
        out[i + 2] = Math.round(b / a);
        out[i + 3] = Math.round((a / n) * 255);
      }
    }
  }
  return Buffer.from(out.buffer);
}

const DENSITIES = [
  ['mdpi', 1],
  ['hdpi', 1.5],
  ['xhdpi', 2],
  ['xxhdpi', 3],
  ['xxxhdpi', 4]
];

for (const [dpi, mul] of DENSITIES) {
  const dir = path.join(RES, `mipmap-${dpi}`);
  fs.mkdirSync(dir, { recursive: true });
  const legacy = render(Math.round(48 * mul), 'legacy');
  const round = render(Math.round(48 * mul), 'round');
  // 自适应图标前景：108dp 画布，图形占 256 坐标系全幅（安全区 66/108 内）
  const fg = render(Math.round(108 * mul), 'fg');
  fs.writeFileSync(path.join(dir, 'ic_launcher.png'), encodePng(Math.round(48 * mul), legacy));
  fs.writeFileSync(path.join(dir, 'ic_launcher_round.png'), encodePng(Math.round(48 * mul), round));
  fs.writeFileSync(path.join(dir, 'ic_launcher_foreground.png'), encodePng(Math.round(108 * mul), fg));
}

// 自适应图标背景色（与图标渐变中段一致）
const colorsXml = `<?xml version="1.0" encoding="utf-8"?>
<resources>
    <color name="ic_launcher_background">#1F4A3B</color>
    <color name="launch_bg">#F5F3EE</color>
</resources>
`;
fs.writeFileSync(path.join(RES, 'values/ic_launcher_background.xml'), colorsXml);

// 启动画面：米白底 + 居中书本前景（替换 Capacitor 默认蓝色 Logo）
const launchXml = `<?xml version="1.0" encoding="utf-8"?>
<layer-list xmlns:android="http://schemas.android.com/apk/res/android">
    <item android:drawable="@color/launch_bg" />
    <item
        android:width="96dp"
        android:height="96dp"
        android:gravity="center"
        android:drawable="@mipmap/ic_launcher_foreground" />
</layer-list>
`;
fs.writeFileSync(path.join(RES, 'drawable/launch_screen.xml'), launchXml);

const stylesPath = path.join(RES, 'values/styles.xml');
let styles = fs.readFileSync(stylesPath, 'utf8');
styles = styles.replace('@drawable/splash', '@drawable/launch_screen');
fs.writeFileSync(stylesPath, styles);

console.log('已生成 Android 图标与启动图：', RES);
