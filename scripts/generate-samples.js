import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import JSZip from 'jszip';
import iconv from 'iconv-lite';

const OUT = path.resolve(process.cwd(), 'samples');
fs.mkdirSync(OUT, { recursive: true });

// ---------- 最小 PNG 生成器 ----------
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(buf) {
  let c = 0xFFFFFFFF;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xFF] ^ (c >>> 8);
  return (c ^ 0xFFFFFFFF) >>> 0;
}
function pngChunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}
function makePng(w, h, colorA, colorB, seed = 1) {
  const raw = Buffer.alloc(h * (1 + w * 3));
  for (let y = 0; y < h; y++) {
    const row = y * (1 + w * 3);
    raw[row] = 0;
    for (let x = 0; x < w; x++) {
      const t = (x + y) / (w + h);
      const i = row + 1 + x * 3;
      raw[i] = Math.round(colorA[0] * (1 - t) + colorB[0] * t);
      raw[i + 1] = Math.round(colorA[1] * (1 - t) + colorB[1] * t);
      raw[i + 2] = Math.round(colorA[2] * (1 - t) + colorB[2] * t);
      if ((x + y * seed) % 97 < 3) { raw[i] = 255; raw[i + 1] = 248; raw[i + 2] = 220; }
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; ihdr[9] = 2; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', zlib.deflateSync(raw)),
    pngChunk('IEND', Buffer.alloc(0))
  ]);
}

// ---------- EPUB ----------
const CHAPTERS = [
  { title: '第一章 清晨的书店', paragraphs: [
    '清晨的雾还没有散尽，街角那家旧书店已经亮起了灯。木门推开时发出一声轻响，像某个久违的问候。',
    '店主把一摞刚收来的书放在柜台上，书脊上落着细小的灰尘。他并不急着整理，只是慢慢泡了一壶茶。',
    '窗外的梧桐叶贴着玻璃滑落，阳光一点点爬上书架，照亮了那些被遗忘许多年的名字。'
  ]},
  { title: '第二章 一封夹在书页里的信', paragraphs: [
    '在一本泛黄的诗集里，他发现了一张折得很整齐的纸条。字迹清秀，落款的年份已经过去了三十年。',
    '「如果有一天你读到这行字，说明这本终于等到了愿意停下来的人。」',
    '他站在原地读了很久，忽然觉得每一本书都有自己的时间安排。'
  ]},
  { title: '第三章 雨天的读者', paragraphs: [
    '下午下起雨来，雨点敲在铁皮雨棚上，像轻微的鼓声。进来避雨的人随手拿起一本游记，坐在窗边翻了起来。',
    '书店里安静得能听见纸页翻动的声音。那一刻，时间仿佛被折成了一个新的形状。'
  ]},
  { title: '第四章 尾声', paragraphs: [
    '天色渐暗，店主在门口挂上「营业中」的木牌。明天还会有人来，带着各自的故事，取走某一段恰好需要的文字。',
    '而书始终在这里，不催不赶，安静地等候下一次相遇。'
  ]}
];

async function makeEpub() {
  const zip = new JSZip();
  zip.file('mimetype', 'application/epub+zip', { compression: 'STORE' });
  zip.file('META-INF/container.xml', `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles>
</container>`);
  const manifest = CHAPTERS.map((_, i) => `<item id="ch${i + 1}" href="chapter${i + 1}.xhtml" media-type="application/xhtml+xml"/>`).join('\n    ');
  const spine = CHAPTERS.map((_, i) => `<itemref idref="ch${i + 1}"/>`).join('\n    ');
  const navPoints = CHAPTERS.map((c, i) => `<navPoint id="nav${i + 1}" playOrder="${i + 1}"><navLabel><text>${c.title}</text></navLabel><content src="chapter${i + 1}.xhtml"/></navPoint>`).join('\n    ');
  zip.file('OEBPS/content.opf', `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="2.0" unique-identifier="bookid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:title>旧书店的下午</dc:title>
    <dc:creator>林知秋</dc:creator>
    <dc:language>zh-CN</dc:language>
    <dc:identifier id="bookid">urn:uuid:sample-epub-001</dc:identifier>
    <dc:description>一本关于书店、旧信与等待的短篇样书。</dc:description>
    <dc:publisher>墨阅样书馆</dc:publisher>
    <meta name="cover" content="cover-image"/>
  </metadata>
  <manifest>
    <item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>
    <item id="css" href="styles.css" media-type="text/css"/>
    <item id="cover-image" href="images/cover.png" media-type="image/png"/>
    ${manifest}
    <item id="cover-page" href="cover.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine toc="ncx">
    <itemref idref="cover-page"/>
    ${spine}
  </spine>
  <guide><reference type="cover" title="封面" href="cover.xhtml"/></guide>
</package>`);
  zip.file('OEBPS/toc.ncx', `<?xml version="1.0" encoding="UTF-8"?>
<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1">
  <head><meta name="dtb:uid" content="urn:uuid:sample-epub-001"/></head>
  <docTitle><text>旧书店的下午</text></docTitle>
  <navMap>${navPoints}</navMap>
</ncx>`);
  zip.file('OEBPS/styles.css', 'body { font-family: serif; } h1 { text-align: center; } p { text-indent: 2em; }');
  zip.file('OEBPS/images/cover.png', makePng(360, 540, [55, 107, 89], [24, 54, 46], 3));
  zip.file('OEBPS/cover.xhtml', `<html xmlns="http://www.w3.org/1999/xhtml"><head><title>封面</title></head><body><div style="text-align:center"><img src="images/cover.png" alt="封面"/></div></body></html>`);
  CHAPTERS.forEach((c, i) => {
    zip.file(`OEBPS/chapter${i + 1}.xhtml`, `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml"><head><title>${c.title}</title><link rel="stylesheet" type="text/css" href="styles.css"/></head>
<body><h1>${c.title}</h1>${c.paragraphs.map(p => `<p>${p}</p>`).join('\n')}</body></html>`);
  });
  fs.writeFileSync(path.join(OUT, '旧书店的下午.epub'), await zip.generateAsync({ type: 'nodebuffer' }));
}

// ---------- TXT (UTF-8 + GBK) ----------
function makeTxt() {
  const body = [
    '第一章 山间的风',
    '风从山脊那侧吹过来，带着松针与湿土的气味。少年把背包放在石头上，望着远处层层叠叠的青色。',
    '他想起祖母说过的话：走慢一点，山才会把秘密讲给你听。',
    '',
    '第二章 旧地图',
    '背包最里层有一张折了四折的地图，边角已经磨白。上面标着一条早已废弃的小径，终点写着「听泉亭」。',
    '他决定按照地图走一走，哪怕知道它也许并不准确。',
    '',
    '第三章 听泉亭',
    '亭子比想象中小，柱子上刻着模糊的对联。泉水从石缝里渗出，声音清亮，像有人在很远的地方翻书。',
    '他在台阶上坐下来，第一次觉得不必急着去往任何地方。'
  ].join('\n');
  fs.writeFileSync(path.join(OUT, '山间来信_UTF8.txt'), body, 'utf8');
  fs.writeFileSync(path.join(OUT, '山间来信_GBK.txt'), iconv.encode(body, 'GBK'));
}

// ---------- FB2 ----------
function makeFb2() {
  const sections = CHAPTERS.slice(0, 3).map(c => `<section><title><p>${c.title}</p></title>${c.paragraphs.map(p => `<p>${p}</p>`).join('')}</section>`).join('\n');
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<FictionBook xmlns="http://www.gribuser.ru/xml/fictionbook/2.0">
  <description><title-info><genre>fiction</genre><author><first-name>林</first-name><last-name>知秋</last-name></author><book-title>旧书店的下午（FB2）</book-title><lang>zh</lang></title-info></description>
  <body>${sections}</body>
</FictionBook>`;
  fs.writeFileSync(path.join(OUT, '旧书店的下午.fb2'), xml, 'utf8');
}

// ---------- CBZ ----------
async function makeCbz() {
  const zip = new JSZip();
  const colors = [[[240, 180, 130], [110, 60, 90]], [[140, 200, 190], [40, 90, 120]], [[250, 220, 150], [180, 90, 70]]];
  colors.forEach(([a, b], i) => zip.file(`page-${String(i + 1).padStart(2, '0')}.png`, makePng(420, 600, a, b, i + 2)));
  fs.writeFileSync(path.join(OUT, '海岸线_漫画样书.cbz'), await zip.generateAsync({ type: 'nodebuffer' }));
}

// ---------- PDF ----------
function pdfEscape(s) {
  return s.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
}
function makePdf() {
  const pages = [
    ['Chapter 1 - The Quiet Library', 'The morning light slipped through the tall windows', 'and rested on rows of forgotten books.'],
    ['Chapter 2 - A Map of Small Things', 'Every margin held a note, every note held a date,', 'and every date pointed back to someone who cared.'],
    ['Chapter 3 - Turning the Page', 'A book is never finished until it finds a reader', 'who pauses long enough to listen.']
  ];
  const objects = [];
  const add = (body) => { objects.push(body); return objects.length; };
  const catalogId = add('');
  const pagesId = add('');
  const fontId = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
  const kids = [];
  for (const [title, ...lines] of pages) {
    let stream = `BT /F1 20 Tf 72 730 Td (${pdfEscape(title)}) Tj ET\n`;
    stream += `BT /F1 13 Tf 72 690 Td (${pdfEscape(lines[0])}) Tj 0 -24 Td (${pdfEscape(lines[1])}) Tj ET\n`;
    const contentId = add(`<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}endstream`);
    const pageId = add(`<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 ${fontId} 0 R >> >> /Contents ${contentId} 0 R >>`);
    kids.push(pageId);
  }
  objects[catalogId - 1] = `<< /Type /Catalog /Pages ${pagesId} 0 R >>`;
  objects[pagesId - 1] = `<< /Type /Pages /Kids [${kids.map(k => `${k} 0 R`).join(' ')}] /Count ${kids.length} >>`;
  const infoId = add('<< /Title (The Quiet Library) /Author (Sample Press) /Creator (InkReader Sample Generator) >>');

  let pdf = '%PDF-1.4\n';
  const offsets = [0];
  objects.forEach((body, i) => {
    offsets.push(Buffer.byteLength(pdf, 'binary'));
    pdf += `${i + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xrefStart = Buffer.byteLength(pdf, 'binary');
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objects.length; i++) pdf += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root ${catalogId} 0 R /Info ${infoId} 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`;
  fs.writeFileSync(path.join(OUT, 'The Quiet Library.pdf'), pdf, 'binary');
}

await makeEpub();
makeTxt();
makeFb2();
await makeCbz();
makePdf();
console.log('已生成测试样书：');
fs.readdirSync(OUT).forEach(f => console.log('  -', f, formatSize(fs.statSync(path.join(OUT, f)).size)));

function formatSize(n) {
  return n > 1024 ? `${(n / 1024).toFixed(1)} KB` : `${n} B`;
}
