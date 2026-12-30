// 冒烟 3：功能回归 —— 触控选区监听、笔记/标签/星标/批量、书签、搜索、统计、设置、封面、删除、PDF 截图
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

const books = await cdp.evaluate(`(async () => {
  const list = (await fetch('/api/books').then(r => r.json())).books;
  return list.map(b => ({ id: b.id, title: b.title, format: b.format, type: b.type }));
})()`);
console.log('books:', JSON.stringify(books.map(b => `${b.format}:${b.title}`)));
const epub = books.find(b => b.title === '旧书店的下午');
const pdf = books.find(b => b.format === 'PDF');
const cbz = books.find(b => b.format === 'CBZ');

// 1) 打开 EPUB（应恢复到上次章节 1，紫色高亮仍在）
await cdp.evaluate(`document.querySelector('.book-card[data-id="${epub.id}"]').click()`);
await cdp.waitFor("window.inkReader && window.inkReader.type === 'reflowable' && document.querySelector('#chapterContent').textContent.trim().length > 30", 12000);
await new Promise(r => setTimeout(r, 500));
const resume = await cdp.evaluate(`(() => {
  const r = window.inkReader;
  return {
    chapterIndex: r.chapterIndex,
    marks: Array.from(document.querySelectorAll('#chapterContent mark[data-hid]')).map(m => ({ text: m.textContent, cls: m.className })),
    hlCount: r.book.highlights.length,
    titleShown: document.querySelector('#readerTitleWrap').hidden === false,
    titleText: document.querySelector('#readerTitleWrap').textContent.replace(/\\s+/g, ' ').trim(),
    toolbarKidsVisible: Array.from(document.querySelectorAll('.reader-toolbar > *')).filter(el => el.offsetParent !== null).length,
    toolbarOverflow: (() => { const tb = document.querySelector('.reader-toolbar'); return tb.scrollWidth - tb.clientWidth; })(),
    overlayHidden: document.querySelector('#bookOpenOverlay').hidden
  };
})()`);
console.log('resume:', JSON.stringify(resume));

// 2) 书签：点工具栏书签按钮 → 接口/卡片
await cdp.evaluate(`document.querySelector('#bookmarkBtn').click()`);
await new Promise(r => setTimeout(r, 400));
const bookmark = await cdp.evaluate(`(async () => {
  const b = await fetch('/api/books/${epub.id}').then(r => r.json());
  return { count: b.bookmarks.length, first: b.bookmarks[0] && { title: b.bookmarks[0].title, chapterIndex: b.bookmarks[0].chapterIndex } };
})()`);
console.log('bookmark:', JSON.stringify(bookmark));

// 3) 笔记 / 标签 / 星标 / 批量 API
const hlOps = await cdp.evaluate(`(async () => {
  const bid = ${JSON.stringify(epub.id)};
  const list = (await fetch('/api/books/' + bid).then(r => r.json())).highlights;
  const first = list[0];
  const patched = await fetch('/api/books/' + bid + '/highlights/' + first.id, {
    method: 'PATCH', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ note: '手机端笔记', tags: ['伏笔', '#人物'], starred: true, color: 'green', style: 'wavy' })
  }).then(async r => ({ status: r.status, body: await r.json() }));
  const added = await fetch('/api/books/' + bid + '/highlights', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ chapterIndex: 1, spineIndex: 1, text: '木门推开时发出一声轻响', color: 'orange', style: 'underline', note: '比喻', tags: '修辞，声音', quote: null })
  }).then(async r => ({ status: r.status, body: await r.json() }));
  const bulk = await fetch('/api/books/' + bid + '/highlights/bulk-patch', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ids: [added.body.id], patch: { starred: true } })
  }).then(r => r.json());
  const bad = await fetch('/api/books/' + bid + '/highlights', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text: '', note: '' })
  }).then(r => r.status);
  const badColor = await fetch('/api/books/' + bid + '/highlights/' + first.id, {
    method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ color: 'black' })
  }).then(r => r.status);
  // 批量删除 + 撤销
  const del = await fetch('/api/books/' + bid + '/highlights/bulk-delete', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ids: [added.body.id] })
  }).then(r => r.json());
  const restore = await fetch('/api/books/' + bid + '/highlights/restore', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ items: del.items })
  }).then(r => r.json());
  return { patchedStatus: patched.status, patched: { note: patched.body.note, tags: patched.body.tags, starred: patched.body.starred, color: patched.body.color, style: patched.body.style }, addedStatus: added.status, addedId: added.body.id, bulkLen: bulk.items?.length, badEmpty: bad, badColor, delLen: del.items?.length, restored: restore.items?.[0] && { id: restore.items[0].id === added.body.id, style: restore.items[0].style, starred: restore.items[0].starred, tags: restore.items[0].tags } };
})()`);
console.log('hlOps:', JSON.stringify(hlOps));

// 4) 重新渲染章节 / 笔记面板截图
await cdp.evaluate(`window.inkReader.applyHighlights()`);
await new Promise(r => setTimeout(r, 300));
await cdp.evaluate(`window.inkReader.toggleDrawer('notes')`);
await new Promise(r => setTimeout(r, 500));
const notesPanel = await cdp.evaluate(`(() => {
  const d = document.querySelector('#sideDrawer');
  return { cards: d.querySelectorAll('.saved-item').length, text: d.innerText.replace(/\\s+/g, ' ').slice(0, 160) };
})()`);
console.log('notesPanel:', JSON.stringify(notesPanel));
await cdp.screenshot(path.join(SHOTS, 'm3-notes-panel.png'));
await cdp.evaluate(`window.inkReader.toggleDrawer('notes')`);

// 5) 书内搜索 / 全库搜索 / 统计
const search = await cdp.evaluate(`(async () => {
  const bid = ${JSON.stringify(epub.id)};
  const inBook = await fetch('/api/books/' + bid + '/search?q=' + encodeURIComponent('书店')).then(r => r.json());
  const lib = await fetch('/api/library/search?q=' + encodeURIComponent('笔记')).then(r => r.json());
  const progress = await fetch('/api/books/' + bid + '/progress', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ progress: 0.4, position: { chapterIndex: 1, scrollRatio: 0.25 }, seconds: 35 })
  }).then(r => r.json());
  const stats = await fetch('/api/stats').then(r => r.json());
  const settings = await fetch('/api/settings', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ fontSize: 20 }) }).then(r => r.json());
  return { inBook: inBook.results.slice(0, 2), libNotes: lib.notes.length, libHits: lib.hits.length, libBooks: lib.books.length, progress, todaySeconds: stats.todaySeconds, streak: stats.streak, fontSize: settings.fontSize };
})()`);
console.log('search/stats:', JSON.stringify(search));

// 6) 封面上传
const cover = await cdp.evaluate(`(async () => {
  const bid = ${JSON.stringify(epub.id)};
  const png = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAFgwJ/lK3Q6wAAAABJRU5ErkJggg=='), c => c.charCodeAt(0));
  const fd = new FormData(); fd.append('cover', new File([png], 'cover.png', { type: 'image/png' }));
  const r = await fetch('/api/books/' + bid + '/cover', { method: 'POST', body: fd });
  const body = await r.json();
  const img = await new Promise(res => { const i = new Image(); i.onload = () => res({ ok: true, w: i.naturalWidth }); i.onerror = () => res({ ok: false }); i.src = '/api/books/' + bid + '/cover?v=test'; });
  return { status: r.status, body, img };
})()`);
console.log('cover:', JSON.stringify(cover));

// 7) 返回书架，打开 PDF 等动画结束后截图
await cdp.evaluate(`document.querySelector('#backToShelfBtn').click()`);
await cdp.waitFor("!document.querySelector('#shelfView').hidden", 8000);
await cdp.evaluate(`document.querySelector('.book-card[data-id="${pdf.id}"]').click()`);
await cdp.waitFor("window.inkReader && window.inkReader.type === 'pdf' && document.querySelector('#pdfPages canvas')", 15000);
await new Promise(r => setTimeout(r, 2600));
const pdfState = await cdp.evaluate(`(() => {
  const c = document.querySelector('#pdfPages canvas');
  const overlay = document.querySelector('#bookOpenOverlay');
  return { ctx: window.inkReader?.ctx?.page ?? null, pager: document.querySelector('#pdfPageIndicator')?.textContent || '', canvas: c ? { w: c.width, h: c.height, cssW: c.style.width } : null, overlayHidden: overlay.hidden, overlayDisplay: getComputedStyle(overlay).display, viewW: innerWidth, scrollX: document.documentElement.scrollWidth > innerWidth + 1 };
})()`);
console.log('pdf:', JSON.stringify(pdfState));
await cdp.screenshot(path.join(SHOTS, 'm3-reader-pdf.png'));

// 8) 删除一本 TXT（验证级联清理）
const delRes = await cdp.evaluate(`(async () => {
  const list = (await fetch('/api/books').then(r => r.json())).books;
  const txt = list.find(b => b.title === '山间来信_GBK');
  await document.querySelector('#backToShelfBtn').click();
  await new Promise(r => setTimeout(r, 400));
  const r = await fetch('/api/books/' + txt.id, { method: 'DELETE' });
  const after = (await fetch('/api/books').then(r => r.json())).books.length;
  return { status: r.status, after, deletedId: txt.id };
})()`);
console.log('delete:', JSON.stringify(delRes));

console.log('errors:', cdp.errors);
cdp.close();
