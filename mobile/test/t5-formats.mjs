// 格式覆盖：MOBI / AZW3(KF8) / CBR(RAR4) 导入与资源持久化
import { connectPage, setupPage } from './cdp.mjs';

const cdp = await connectPage(9445);
await setupPage(cdp, { url: 'http://127.0.0.1:3322/', width: 390, height: 844 });
await cdp.waitFor('window.__inkBackendReady');
await cdp.evaluate('window.__inkBackendReady');
await cdp.waitFor("document.querySelector('#bookGrid')");

const SAMPLES = ['Pride and Prejudice.mobi', 'Pride and Prejudice.azw3', 'comic-basic-rar4.cbr'];
const res = await cdp.evaluate(`(async () => {
  const names = ${JSON.stringify(SAMPLES)};
  const out = [];
  for (const name of names) {
    const blob = await fetch('/__sample?name=' + encodeURIComponent(name)).then(r => r.blob());
    const file = new File([blob], name, { type: 'application/octet-stream' });
    const fd = new FormData();
    fd.append('files', file);
    const t0 = performance.now();
    const data = await fetch('/api/books/import', { method: 'POST', body: fd }).then(r => r.json());
    out.push({ name, ms: Math.round(performance.now() - t0), data });
  }
  return out;
})()`);

for (const item of res) {
  const r = item.data?.results?.[0] || {};
  const b = r.book;
  console.log(item.name, `(${item.ms}ms) =>`, b
    ? `OK type=${b.type} fmt=${b.format} title=${b.title} author=${b.author} chapters=${b.chapterCount} pages=${b.pageCount || '-'} cover=${b.coverFile || '-'}`
    : `FAIL ${r.error}`);
}

const detail = await cdp.evaluate(`(async () => {
  const out = {};
  const list = (await fetch('/api/books').then(r => r.json())).books;
  for (const s of ${JSON.stringify(SAMPLES)}) {
    const b = list.find(x => x.fileName === s);
    if (!b) { out[s] = { missing: true }; continue; }
    const full = await fetch('/api/books/' + b.id).then(r => r.json());
    const rec = { id: b.id, type: full.type, chapters: full.chapters.length, first3: full.chapters.slice(0, 4).map(c => c.title + '#' + c.spineIndex) };
    const cover = await new Promise(resolve => { const img = new Image(); img.onload = () => resolve({ ok: true, w: img.naturalWidth, h: img.naturalHeight }); img.onerror = () => resolve({ ok: false }); img.src = b.cover; });
    rec.cover = cover;
    if (full.type === 'reflowable') {
      let totalImgs = 0, loadedImgs = 0, preview = '';
      for (let i = 0; i < Math.min(full.chapters.length, 8); i++) {
        const ch = await fetch('/api/books/' + b.id + '/chapter/' + i).then(r => r.json());
        const srcs = [...(ch.html || '').matchAll(/<img[^>]+src="([^"]+)"/g)].map(m => m[1]);
        totalImgs += srcs.length;
        for (const src of srcs.slice(0, 2)) {
          const ok = await new Promise(resolve => { const img = new Image(); img.onload = () => resolve(img.naturalWidth > 0); img.onerror = () => resolve(false); img.src = src; });
          if (ok) loadedImgs++;
        }
        if (i === 0 || (i === 1 && !preview)) preview = (ch.html || '').replace(/<[^>]+>/g, ' ').replace(/\\s+/g, ' ').trim().slice(0, 100);
        if (i === 0) rec.cssLen = (ch.css || '').length;
        if (i === 1 && full.chapters[1]) rec.ch1 = (ch.html || '').replace(/<[^>]+>/g, ' ').replace(/\\s+/g, ' ').trim().slice(0, 80);
      }
      rec.totalImgs = totalImgs; rec.loadedImgs = loadedImgs; rec.preview = preview;
      rec.chapter1Title = full.chapters[1]?.title || '';
    } else if (full.type === 'comic') {
      const pages = full.pages || [];
      rec.pages = pages.length;
      rec.firstPage = pages[0]?.title;
      rec.pageOk = await new Promise(resolve => { const img = new Image(); img.onload = () => resolve(img.naturalWidth + 'x' + img.naturalHeight); img.onerror = () => resolve('FAIL'); img.src = pages[0]?.url; });
    }
    out[s] = rec;
  }
  return out;
})()`);
console.log('detail:', JSON.stringify(detail, null, 1));
console.log('errors:', cdp.errors);
cdp.close();
