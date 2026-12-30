// 冒烟 1：导入示例书（EPUB / TXT-GBK / TXT-UTF8 / FB2 / PDF / CBZ + 不支持的 MOBI），检查解析与封面（SW）
import { connectPage, setupPage } from './cdp.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SHOTS = path.join(HERE, 'shots');
fs.mkdirSync(SHOTS, { recursive: true });

const SAMPLES = [
  '旧书店的下午.epub',
  '山间来信_GBK.txt',
  '山间来信_UTF8.txt',
  '旧书店的下午.fb2',
  'The Quiet Library.pdf',
  '海岸线_漫画样书.cbz'
];

const cdp = await connectPage(9445);
await setupPage(cdp, { url: 'http://127.0.0.1:3322/', width: 390, height: 844 });
await cdp.waitFor('window.__inkBackendReady');
await cdp.evaluate('window.__inkBackendReady');
await cdp.waitFor("document.querySelector('#bookGrid')");

const importRes = await cdp.evaluate(`(async () => {
  const names = ${JSON.stringify(SAMPLES)};
  const out = [];
  for (const name of names) {
    const blob = await fetch('/__sample?name=' + encodeURIComponent(name)).then(r => r.blob());
    const file = new File([blob], name, { type: blob.type || 'application/octet-stream' });
    const fd = new FormData();
    fd.append('files', file);
    const data = await fetch('/api/books/import', { method: 'POST', body: fd }).then(r => r.json());
    out.push({ name, data });
  }
  // 不支持的格式
  const fd2 = new FormData();
  fd2.append('files', new File([new Uint8Array([1,2,3])], '测试.mobi'));
  const bad = await fetch('/api/books/import', { method: 'POST', body: fd2 }).then(r => r.json());
  return { imported: out, bad };
})()`);

for (const item of importRes.imported) {
  const r = item.data?.results?.[0] || {};
  const b = r.book;
  console.log(item.name, '=>', b ? `OK id=${b.id.slice(0, 8)} type=${b.type} fmt=${b.format} title=${b.title} author=${b.author} chapters=${b.chapterCount} pages=${b.pageCount || '-'} cover=${b.coverFile || '-'}` : `FAIL ${r.error}`);
}
console.log('unsupported =>', JSON.stringify(importRes.bad.results[0]));

// 重新载入页面，确认持久化 + 封面加载
await cdp.send('Page.navigate', { url: 'http://127.0.0.1:3322/' });
await new Promise(r => setTimeout(r, 1200));
await cdp.waitFor('window.__inkBackendReady');
await cdp.evaluate('window.__inkBackendReady');
await cdp.waitFor("document.querySelectorAll('#bookGrid .book-card').length >= 6", 10000);
await new Promise(r => setTimeout(r, 800));

const shelf = await cdp.evaluate(`(async () => {
  const names = ${JSON.stringify(SAMPLES)};
  const list = await fetch('/api/books').then(r => r.json());
  // 逐本触发封面的真实加载（访问封面接口，走 SW）
  const covers = [];
  for (const b of list.books) {
    covers.push(await new Promise((resolve) => {
      const img = new Image();
      img.onload = () => resolve({ title: b.title, ok: true, w: img.naturalWidth, h: img.naturalHeight });
      img.onerror = () => resolve({ title: b.title, ok: false, w: 0, h: 0 });
      img.src = b.cover;
    }));
  }
  return { count: list.books.length, covers, cards: document.querySelectorAll('#bookGrid .book-card').length };
})()`);
console.log('shelf:', JSON.stringify(shelf, null, 1));

// 章节文本抽查（GBK 解码、EPUB 章节）
const detail = await cdp.evaluate(`(async () => {
  const list = (await fetch('/api/books').then(r => r.json())).books;
  const out = {};
  for (const b of list) {
    const full = await fetch('/api/books/' + b.id).then(r => r.json());
    const rec = { type: full.type, chapters: full.chapters.length, firstTitle: full.chapters[0]?.title || '' };
    if (full.type === 'reflowable') {
      const ch = await fetch('/api/books/' + b.id + '/chapter/' + (b.title.includes('山间') ? 0 : 0)).then(r => r.json());
      rec.text = (ch.html || '').replace(/<[^>]+>/g, ' ').replace(/\\s+/g, ' ').trim().slice(0, 120);
      rec.cssLen = (ch.css || '').length;
    }
    out[b.title] = rec;
  }
  return out;
})()`);
console.log('detail:', JSON.stringify(detail, null, 1));

await cdp.screenshot(path.join(SHOTS, 'm1-shelf.png'));
console.log('errors:', cdp.errors);
cdp.close();
