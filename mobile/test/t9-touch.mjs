// 真实触摸点击回归：底部「目录」按钮 → 目录抽屉 → 点章节跳转 → 书签/版式/翻页热区
// 全部用 CDP Input.dispatchTouchEvent 模拟手指 tap，不走 element.click()
import { connectPage, setupPage } from './cdp.mjs';

const cdp = await connectPage(9445);
const URL = 'http://127.0.0.1:3322/';
const wait = ms => new Promise(r => setTimeout(r, ms));
const out = { steps: [] };
const step = (name, data) => out.steps.push({ name, ...data });

async function reload() {
  await setupPage(cdp, { url: URL, width: 390, height: 844, dpr: 2 });
  await cdp.waitFor('window.__inkBackendReady');
  await cdp.evaluate('window.__inkBackendReady');
  await wait(350);
}
async function tap(sel, label) {
  const p = await cdp.evaluate(`(() => {
    const e = document.querySelector(${JSON.stringify(sel)});
    if (!e) return null;
    const r = e.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: Math.round(r.width), h: Math.round(r.height) };
  })()`);
  if (!p || p.w < 1 || p.h < 1) return { error: 'not visible: ' + sel };
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: p.x, y: p.y, id: 1 }] });
  await wait(40);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await wait(450);
  return { label: label || sel, at: Math.round(p.x) + ',' + Math.round(p.y), size: p.w + 'x' + p.h };
}
const state = () => cdp.evaluate(`(() => {
  const d = document.getElementById('sideDrawer');
  const r = window.inkReader;
  return {
    drawerHidden: d.hidden, tab: d.dataset.activeTab,
    chapterIndex: r && r.chapterIndex,
    chapterTitle: document.getElementById('readerChapterTitle')?.textContent,
    contentLen: document.getElementById('chapterContent').textContent.trim().length,
    indicator: document.getElementById('chapterIndicator')?.textContent?.trim(),
    sheetHidden: document.getElementById('inkMSheet')?.hidden,
    pos: document.getElementById('inkMPos')?.textContent,
    pct: document.getElementById('inkMPct')?.textContent
  };
})()`);

await reload();
await cdp.evaluate(`(async () => {
  try { localStorage.clear(); } catch {}
  const dbs = (indexedDB.databases ? await indexedDB.databases() : [{ name: 'inkreader' }]);
  for (const d of dbs) if (d && d.name) await new Promise(res => { const q = indexedDB.deleteDatabase(d.name); q.onsuccess = q.onerror = q.onblocked = () => res(); });
})()`);
await reload();
const imported = await cdp.evaluate(`(async () => {
  const r = await fetch('/__sample?name=' + encodeURIComponent('旧书店的下午.epub'));
  const b = await r.blob();
  const fd = new FormData(); fd.append('files', new File([b], '旧书店的下午.epub'));
  const res = await fetch('/api/books/import', { method: 'POST', body: fd }).then(r => r.json());
  return res.results[0].book.id;
})()`);
out.imported = !!imported;
await reload();
await cdp.waitFor("document.querySelectorAll('#bookGrid .book-card').length >= 1", 10000);
await tap('#bookGrid .book-card', '书卡');
await cdp.waitFor("window.inkReader && !document.querySelector('#readerView').hidden", 10000);
await cdp.evaluate('window.inkReader.loadChapter(1, {})');
await wait(1100);
step('openBook', await state());

// 1) 真实 tap「目录」
step('tapToc', { tap: await tap('#inkMBar [data-bar="toc"]', '目录'), ...(await state()) });
const tocItems = await cdp.evaluate(`(() => {
  const d = document.getElementById('sideDrawer');
  const list = [...d.querySelectorAll('[data-chapter], .toc-item, .drawer-toc button, #tocList button, #tocList a')];
  const all = [...d.querySelectorAll('button, a')].filter(e => e.getBoundingClientRect().height > 0);
  return { count: all.length, items: all.slice(0, 12).map(e => ({ t: e.textContent.trim().slice(0, 20), h: Math.round(e.getBoundingClientRect().height) })) };
})()`);
step('tocItems', tocItems);

// 2) 真实 tap 目录里的第三个章节项
const target = await cdp.evaluate(`(() => {
  const d = document.getElementById('sideDrawer');
  const all = [...d.querySelectorAll('button, a')].filter(e => e.getBoundingClientRect().height > 0 && /章|封面|尾声/.test(e.textContent));
  const e = all[2] || all[1];
  if (!e) return null;
  e.id = 'inkTestTocItem';
  return e.textContent.trim();
})()`);
out.tocTarget = target;
if (target) step('tapTocItem', { tap: await tap('#inkTestTocItem', target), ...(await state()) });

// 3) 目录全屏页自带返回：验证层级与返回按钮
await tap('#inkMBar [data-bar="toc"]', '目录（再次打开）');
const layer = await cdp.evaluate(`(() => {
  const d = document.getElementById('sideDrawer').getBoundingClientRect();
  const head = document.querySelector('.ink-m-page-head');
  const b = document.querySelector('.ink-m-page-head .ink-m-back');
  const r = b?.getBoundingClientRect();
  return { fullScreen: Math.round(d.width) === innerWidth && Math.round(d.height) === innerHeight,
    headVisible: !!head && getComputedStyle(head).display !== 'none',
    title: head?.querySelector('strong')?.textContent,
    backBtn: r && { w: Math.round(r.width), h: Math.round(r.height) } };
})()`);
step('drawerAsFullPage', layer);
step('tapDrawerBack', { tap: await tap('.ink-m-page-head .ink-m-back', '返回阅读'), ...(await state()) });

// 底栏恢复可点后，逐个验证 5 个按钮
const hit = await cdp.evaluate(`(() => {
  const out = {};
  for (const k of ['toc', 'bookmark', 'style', 'tts', 'more']) {
    const b = document.querySelector('#inkMBar [data-bar="' + k + '"]');
    const r = b.getBoundingClientRect();
    const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    out[k] = b.contains(top) ? 'ok' : 'covered by ' + (top?.id || top?.className || top?.tagName);
  }
  return out;
})()`);
step('hitTestBarAfterClose', hit);
step('tapBookmark', { tap: await tap('#inkMBar [data-bar="bookmark"]', '书签'), ...(await state()) });
step('tapDrawerBack2', { tap: await tap('.ink-m-page-head .ink-m-back', '返回阅读'), ...(await state()) });
step('tapStyle', { tap: await tap('#inkMBar [data-bar="style"]', '版式'), ...(await state()) });
step('tapDone', { tap: await tap('.ims-done:not([hidden])', '完成'), ...(await state()) });

// 4) 正文左右热区 tap 翻页（不应被底部栏吃掉）
const clip = await cdp.evaluate(`(() => { const r = document.getElementById('chapterViewport').getBoundingClientRect(); return { x1: r.left + r.width * 0.85, x2: r.left + r.width * 0.15, y: r.top + r.height * 0.5 }; })()`);
const before = await state();
await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: clip.x1, y: clip.y, id: 1 }] });
await wait(40);
await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
await wait(600);
step('tapPageRight', { before: { indicator: before.indicator, pct: before.pct }, after: await state() });

await cdp.screenshot('test/shots/m9-toc.png');
out.errors = cdp.errors;
console.log(JSON.stringify(out, null, 1));
cdp.close();
