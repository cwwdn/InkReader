// 冒烟 2：打开 EPUB 阅读、选区标注、笔记抽屉、词典；再验证 PDF 与漫画渲染
import { connectPage, setupPage } from './cdp.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SHOTS = path.join(HERE, 'shots');
fs.mkdirSync(SHOTS, { recursive: true });

const cdp = await connectPage(9445);
await setupPage(cdp, { url: 'http://127.0.0.1:3322/', width: 390, height: 844 });
await cdp.waitFor('window.__inkBackendReady');
await cdp.evaluate('window.__inkBackendReady');
await cdp.waitFor("document.querySelectorAll('#bookGrid .book-card').length >= 6", 10000);

// ---------- 打开 EPUB ----------
const epubId = await cdp.evaluate(`(async () => {
  const list = (await fetch('/api/books').then(r => r.json())).books;
  return (list.find(b => b.format === 'EPUB') || {}).id;
})()`);
await cdp.evaluate(`document.querySelector('.book-card[data-id="${epubId}"]').click()`);
await cdp.waitFor("window.inkReader && !document.querySelector('#readerView').hidden", 10000);
await cdp.evaluate('window.inkReader.loadChapter(1, {})');
await cdp.evaluate('window.inkReader.loadChapter(1, {})');
await cdp.waitFor("document.querySelector('#chapterContent').textContent.trim().length > 30", 12000);
await new Promise(r => setTimeout(r, 600));

const epubState = await cdp.evaluate(`(() => {
  const r = window.inkReader;
  const content = document.querySelector('#chapterContent');
  const imgs = Array.from(content.querySelectorAll('img'));
  const tb = document.querySelector('.reader-toolbar');
  return {
    type: r.type, title: r.book.title, chapterIndex: r.chapterIndex,
    chapterTitle: r.book.chapters[r.chapterIndex]?.title,
    textHead: content.textContent.replace(/\\s+/g,' ').trim().slice(0, 90),
    imgCount: imgs.length,
    imgs: imgs.map(i => ({ src: i.getAttribute('src'), w: i.naturalWidth, h: i.naturalHeight })).slice(0, 4),
    cssLen: (content.querySelector('style')?.textContent || '').length,
    toolbar: { sw: tb.scrollWidth, cw: tb.clientWidth },
    bodyOverflowX: document.documentElement.scrollWidth > window.innerWidth + 1
  };
})()`);
console.log('EPUB:', JSON.stringify(epubState, null, 1));
await cdp.screenshot(path.join(SHOTS, 'm2-reader-epub.png'));

// ---------- 选区 + 划线 ----------
const selRes = await cdp.evaluate(`(async () => {
  const content = document.querySelector('#chapterContent');
  const p = Array.from(content.querySelectorAll('p')).find(el => el.textContent.trim().length > 20);
  if (!p) return { error: 'no paragraph' };
  const tn = p.firstChild;
  const range = document.createRange();
  const text = tn.textContent || p.textContent;
  const start = 0, end = Math.min(10, text.length);
  // 找到包含文本的节点（可能已拆分）
  const walker = document.createTreeWalker(p, NodeFilter.SHOW_TEXT);
  const first = walker.nextNode();
  range.setStart(first, 0);
  range.setEnd(first, Math.min(10, first.textContent.length));
  const sel = window.getSelection();
  sel.removeAllRanges(); sel.addRange(range);
  document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
  await new Promise(r => setTimeout(r, 200));
  const bar = document.querySelector('#selectionToolbar');
  const visible = !bar.hidden;
  const rect = bar.getBoundingClientRect();
  let clicked = false;
  if (visible) { document.querySelector('#selectionToolbar .hl-dot[data-color="purple"]').click(); clicked = true; }
  await new Promise(r => setTimeout(r, 500));
  const marks = Array.from(content.querySelectorAll('mark[data-hid]'));
  return {
    selectedText: first.textContent.slice(0, 10), barVisible: visible, clicked,
    barRect: { l: rect.left, t: rect.top, r: rect.right, b: rect.bottom }, vw: window.innerWidth,
    marks: marks.map(m => ({ text: m.textContent, cls: m.className, bg: getComputedStyle(m).backgroundColor })),
    toast: (document.querySelector('#toastContainer')?.textContent || '').trim().slice(-40),
    hlCount: window.inkReader.book.highlights.length
  };
})()`);
console.log('SELECTION:', JSON.stringify(selRes, null, 1));
await cdp.screenshot(path.join(SHOTS, 'm2-reader-annotated.png'));

// 笔记抽屉
await cdp.evaluate(`window.inkReader.toggleDrawer('notes')`);
await new Promise(r => setTimeout(r, 500));
const drawer = await cdp.evaluate(`(() => {
  const d = document.querySelector('#sideDrawer');
  const r = d.getBoundingClientRect();
  return { hidden: d.hidden, w: Math.round(r.width), vw: window.innerWidth, cards: d.querySelectorAll('.saved-item').length, drawerOpenClass: document.querySelector('#readerView').classList.contains('drawer-left-open'), stageMl: getComputedStyle(document.querySelector('#readerStage')).marginLeft };
})()`);
console.log('DRAWER:', JSON.stringify(drawer));
await cdp.screenshot(path.join(SHOTS, 'm2-notes-drawer.png'));
await cdp.evaluate(`window.inkReader.toggleDrawer('notes')`);

// ---------- 词典 ----------
const dict = await cdp.evaluate(`(async () => {
  try {
    const r = await fetch('/api/dict?q=' + encodeURIComponent('儿童'));
    const d = await r.json();
    return { status: r.status, query: d.query, lang: d.lang, error: d.error, readings: (d.readings || []).length, modernNorm: d.modern?.norm?.length || 0, modernBasic: d.modern?.basic?.length || 0, keys: Object.keys(d).slice(0, 16) };
  } catch (e) { return { fail: String(e && e.message || e) }; }
})()`);
console.log('DICT:', JSON.stringify(dict));

// ---------- PDF ----------
await cdp.evaluate(`document.querySelector('#backToShelfBtn').click()`);
await cdp.waitFor("!document.querySelector('#readerView').hidden === false", 8000);
const pdfId = await cdp.evaluate(`(async () => { const l = (await fetch('/api/books').then(r=>r.json())).books; return (l.find(b => b.format === 'PDF')||{}).id; })()`);
await cdp.evaluate(`document.querySelector('.book-card[data-id="${pdfId}"]').click()`);
await cdp.waitFor("window.inkReader && window.inkReader.type === 'pdf'", 10000);
await cdp.waitFor("document.querySelector('#pdfPages canvas') && document.querySelector('#pdfPages canvas').width > 20", 15000).catch(e => console.log('PDF canvas wait:', e.message));
await new Promise(r => setTimeout(r, 500));
const pdfState = await cdp.evaluate(`(() => {
  const c = document.querySelector('#pdfPages canvas');
  return { type: window.inkReader?.type, pageCount: window.inkReader?.book?.pageCount, canvases: document.querySelectorAll('#pdfPages canvas').length, w: c?.width || 0, h: c?.height || 0, scrollX: document.documentElement.scrollWidth > innerWidth + 1 };
})()`);
console.log('PDF:', JSON.stringify(pdfState));
await cdp.screenshot(path.join(SHOTS, 'm2-reader-pdf.png'));

// ---------- 漫画 ----------
await cdp.evaluate(`document.querySelector('#backToShelfBtn').click()`);
await cdp.waitFor("document.querySelector('#shelfView') && !document.querySelector('#shelfView').hidden", 8000);
const cbzId = await cdp.evaluate(`(async () => { const l = (await fetch('/api/books').then(r=>r.json())).books; return (l.find(b => b.format === 'CBZ')||{}).id; })()`);
await cdp.evaluate(`document.querySelector('.book-card[data-id="${cbzId}"]').click()`);
await cdp.waitFor("window.inkReader && window.inkReader.type === 'comic'", 10000);
await new Promise(r => setTimeout(r, 1200));
const comicState = await cdp.evaluate(`(() => {
  const imgs = Array.from(document.querySelectorAll('#comicPages img, #comicStage img'));
  return { type: window.inkReader?.type, pages: window.inkReader?.book?.pages?.length, imgCount: imgs.length, imgs: imgs.slice(0,3).map(i => ({ src: i.getAttribute('src'), w: i.naturalWidth, h: i.naturalHeight })) };
})()`);
console.log('COMIC:', JSON.stringify(comicState));
await cdp.screenshot(path.join(SHOTS, 'm2-reader-comic.png'));

console.log('errors:', cdp.errors);
cdp.close();
