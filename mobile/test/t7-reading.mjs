// 手机阅读体验回归：
// 1) 全新安装默认按屏分页（不是上下滚动），版面按手机屏幕大小排版；
// 2) 触屏左右滑动翻页、点击左右热区翻页；
// 3) 旧版本升级（已存过“上下滚动”设置）只迁移一次，之后用户主动切回滚动会被保留。
import { connectPage, setupPage } from './cdp.mjs';

const cdp = await connectPage(9445);
const URL = 'http://127.0.0.1:3322/';

async function wipeDb() {
  await cdp.evaluate(`(async () => {
    // 清空当前站点数据（books/kv/files/...）
    try { localStorage.clear(); } catch {}
    const dbs = (indexedDB.databases ? await indexedDB.databases() : [{ name: 'inkreader' }]);
    for (const d of dbs) {
      if (!d || !d.name) continue;
      await new Promise((res) => { const r = indexedDB.deleteDatabase(d.name); r.onsuccess = r.onerror = r.onblocked = () => res(); });
    }
  })()`);
}
async function reload() {
  await setupPage(cdp, { url: URL, width: 390, height: 844, dpr: 2 });
  await cdp.waitFor('window.__inkBackendReady');
  await cdp.evaluate('window.__inkBackendReady');
}
async function importSample(name) {
  return cdp.evaluate(`(async () => {
    const r = await fetch('/__sample?name=' + encodeURIComponent(${JSON.stringify(name)}));
    const b = await r.blob();
    const fd = new FormData();
    fd.append('files', new File([b], ${JSON.stringify(name)}, { type: 'application/octet-stream' }));
    const res = await fetch('/api/books/import', { method: 'POST', body: fd }).then(r => r.json());
    return res.results && res.results[0] && res.results[0].book ? res.results[0].book.id : null;
  })()`);
}
async function openBook(id, chapterIndex) {
  await reload();
  await cdp.waitFor("document.querySelectorAll('#bookGrid .book-card').length >= 1", 10000);
  await cdp.evaluate(`(() => {
    const cards = [...document.querySelectorAll('#bookGrid .book-card')];
    const c = cards.find(el => el.dataset.id === ${JSON.stringify(id)}) || cards[0];
    c.click();
  })()`);
  await cdp.waitFor("window.inkReader && !document.querySelector('#readerView').hidden", 10000);
  await cdp.evaluate(`window.inkReader.loadChapter(${chapterIndex}, {})`);
  await cdp.waitFor("document.querySelector('#chapterContent').textContent.trim().length > 500", 15000);
  await new Promise(r => setTimeout(r, 900));
}
const layoutExpr = `(() => {
  const r = window.inkReader;
  const vp = document.querySelector('#chapterViewport');
  const clipEl = document.querySelector('#pageClip');
  const clip = clipEl.getBoundingClientRect();
  const content = document.querySelector('#chapterContent');
  const vr = document.querySelector('#readerView').getBoundingClientRect();
  const cs = getComputedStyle(document.documentElement);
  return {
    viewMode: r.settings.viewMode,
    page: r.paginatedPage, total: r.paginatedTotal, columns: r.columnCount,
    clip: { w: Math.round(clip.width), h: Math.round(clip.height), left: Math.round(clip.left), top: Math.round(clip.top), bottom: Math.round(clip.bottom) },
    vp: { w: vp.clientWidth, h: vp.clientHeight, left: vp.getBoundingClientRect().left, top: vp.getBoundingClientRect().top },
    win: { w: innerWidth, h: innerHeight },
    pageWidth: cs.getPropertyValue('--page-width').trim(),
    pageHeight: cs.getPropertyValue('--page-height').trim(),
    transform: content.style.transform,
    indicator: document.querySelector('#chapterIndicator').textContent,
    textLen: content.textContent.length
  };
})()`;

async function touchSwipe(x1, y1, x2, y2, steps = 10) {
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: x1, y: y1, id: 1 }] });
  for (let i = 1; i <= steps; i++) {
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchMove',
      touchPoints: [{ x: x1 + (x2 - x1) * i / steps, y: y1 + (y2 - y1) * i / steps, id: 1 }]
    });
    await new Promise(r => setTimeout(r, 16));
  }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await new Promise(r => setTimeout(r, 900));
}

const out = {};

/* 1) 全新安装：默认按屏分页 + 版面适配屏幕 */
await reload();
await wipeDb();
await reload();
out.freshSettings = await cdp.evaluate(`fetch('/api/settings').then(r => r.json()).then(s => ({ viewMode: s.viewMode, pageMode: s.pageMode }))`);

const bookId = await importSample('Pride and Prejudice.mobi');
out.imported = !!bookId;
await openBook(bookId, 6);
const s1 = await cdp.evaluate(layoutExpr);
out.layout = s1;
out.fitsScreen = s1.clip.left >= s1.vp.left - 1
  && s1.clip.left + s1.clip.w <= s1.win.w + 1
  && s1.clip.top >= s1.vp.top - 1
  && s1.clip.bottom <= s1.vp.top + s1.vp.h + 1
  && s1.columns > 1;

/* 2) 触屏左右滑动翻页 */
const cx = s1.vp.left + s1.vp.w / 2;
const cy = s1.vp.top + s1.vp.h / 2;
await touchSwipe(s1.vp.left + s1.vp.w * 0.82, cy, s1.vp.left + s1.vp.w * 0.18, cy + 4);
const afterLeft = await cdp.evaluate(layoutExpr);
out.swipeLeft = { page: afterLeft.page, indicator: afterLeft.indicator, transform: afterLeft.transform, moved: afterLeft.page === s1.page + 1 };
await touchSwipe(s1.vp.left + s1.vp.w * 0.18, cy, s1.vp.left + s1.vp.w * 0.82, cy - 4);
const afterRight = await cdp.evaluate(layoutExpr);
out.swipeRight = { page: afterRight.page, indicator: afterRight.indicator, moved: afterRight.page === s1.page };

/* 点击右侧热区翻页 */
await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: s1.vp.left + s1.vp.w * 0.8, y: cy, id: 1 }] });
await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
await new Promise(r => setTimeout(r, 1200));
const afterTap = await cdp.evaluate(layoutExpr);
out.tapRight = { page: afterTap.page, indicator: afterTap.indicator, moved: afterTap.page === s1.page + 1 };
await cdp.screenshot('test/shots/m7-paginated.png');

/* 3) 旧版本升级迁移：已有“上下滚动”设置时一次性切到分页，且保留其它偏好；之后切回滚动不再被覆盖 */
await cdp.evaluate(`(async () => {
  await new Promise((res, rej) => {
    const req = indexedDB.open('inkreader');
    req.onsuccess = () => {
      const db = req.result;
      const tx = db.transaction('kv', 'readwrite');
      tx.objectStore('kv').put({ viewMode: 'scroll', fontSize: 19, contentWidth: 760 }, 'settings');
      tx.objectStore('kv').delete('mobileUiDefaults');
      tx.oncomplete = () => { db.close(); res(); };
      tx.onerror = () => rej(tx.error);
    };
    req.onerror = () => rej(req.error);
  });
})()`);
await reload();
out.migrated = await cdp.evaluate(`fetch('/api/settings').then(r => r.json()).then(s => ({ viewMode: s.viewMode, fontSize: s.fontSize }))`);
// 用页面真实保存路径：调用设置接口写入滚动
await cdp.evaluate(`(async () => {
  const s = await fetch('/api/settings').then(r => r.json());
  await fetch('/api/settings', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...s, viewMode: 'scroll' }) });
})()`);
await reload();
out.keepScrollChoice = await cdp.evaluate(`fetch('/api/settings').then(r => r.json()).then(s => ({ viewMode: s.viewMode }))`);

out.errors = cdp.errors;
console.log(JSON.stringify(out, null, 1));
cdp.close();
