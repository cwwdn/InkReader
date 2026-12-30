import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const SIZE = 256;
const OUT = path.resolve(process.cwd(), 'assets');
fs.mkdirSync(OUT, { recursive: true });

const buf = Buffer.alloc(SIZE * SIZE * 4); // RGBA
function set(x, y, r, g, b, a = 255) {
  if (x < 0 || y < 0 || x >= SIZE || y >= SIZE) return;
  const i = (y * SIZE + x) * 4;
  buf[i] = r; buf[i + 1] = g; buf[i + 2] = b; buf[i + 3] = a;
}
function inRoundedRect(x, y, x0, y0, x1, y1, radius) {
  if (x < x0 || x > x1 || y < y0 || y > y1) return false;
  const cx = Math.min(Math.max(x, x0 + radius), x1 - radius);
  const cy = Math.min(Math.max(y, y0 + radius), y1 - radius);
  return (x - cx) ** 2 + (y - cy) ** 2 <= radius ** 2;
}
function rect(x0, y0, x1, y1, r, g, b, a = 255) {
  for (let y = Math.floor(y0); y <= Math.ceil(y1); y++)
    for (let x = Math.floor(x0); x <= Math.ceil(x1); x++) set(x, y, r, g, b, a);
}
function roundedRect(x0, y0, x1, y1, radius, r, g, b, a = 255) {
  for (let y = y0; y <= y1; y++)
    for (let x = x0; x <= x1; x++)
      if (inRoundedRect(x, y, x0, y0, x1, y1, radius)) set(x, y, r, g, b, a);
}

// 背景：圆角渐变
for (let y = 0; y < SIZE; y++) {
  for (let x = 0; x < SIZE; x++) {
    if (!inRoundedRect(x, y, 0, 0, SIZE - 1, SIZE - 1, 52)) continue;
    const t = (x + y) / (SIZE * 2);
    set(x, y, Math.round(58 * (1 - t) + 24 * t), Math.round(122 * (1 - t) + 60 * t), Math.round(98 * (1 - t) + 50 * t));
  }
}
// 书本轮廓（白色）
rect(56, 56, 200, 200, 255, 255, 255);
rect(64, 64, 192, 192, 34, 82, 68);
// 书脊
rect(64, 64, 78, 192, 255, 255, 255);
// 书页横线
rect(96, 92, 172, 98, 255, 255, 255);
rect(96, 118, 172, 124, 255, 255, 255);
rect(96, 144, 150, 150, 255, 255, 255);
// 书签
rect(152, 64, 166, 118, 255, 214, 79);

// 生成 PNG（RGBA，每行加 filter byte 0）
const raw = Buffer.alloc(SIZE * (1 + SIZE * 4));
for (let y = 0; y < SIZE; y++) {
  raw[y * (1 + SIZE * 4)] = 0;
  buf.copy(raw, y * (1 + SIZE * 4) + 1, y * SIZE * 4, (y + 1) * SIZE * 4);
}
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
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(CRC(body));
  return Buffer.concat([len, body, crc]);
}
const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(SIZE, 0); ihdr.writeUInt32BE(SIZE, 4);
ihdr[8] = 8; ihdr[9] = 6; // 8-bit RGBA
const png = Buffer.concat([
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
  chunk('IHDR', ihdr),
  chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
  chunk('IEND', Buffer.alloc(0))
]);

// ICO 容器（内嵌 PNG，Windows Vista+ 支持）
const ico = Buffer.alloc(22 + png.length);
ico.writeUInt16LE(0, 0);
ico.writeUInt16LE(1, 2);  // type: icon
ico.writeUInt16LE(1, 4);  // count
ico[6] = 0;               // width 0 = 256
ico[7] = 0;               // height 0 = 256
ico[8] = 0;               // color count
ico[10] = 1;              // planes
ico[12] = 32;             // bpp
ico.writeUInt32LE(png.length, 14);
ico.writeUInt32LE(22, 18);
png.copy(ico, 22);

fs.writeFileSync(path.join(OUT, 'icon.png'), png);
fs.writeFileSync(path.join(OUT, 'icon.ico'), ico);
console.log('已生成图标:', path.join(OUT, 'icon.ico'), ico.length, 'bytes');
