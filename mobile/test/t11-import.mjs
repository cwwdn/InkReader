// 导入回归：窄屏贴底面板 + 大按钮入口 + 逐本进度/结果/取消 + 宽屏还原
import { connectPage, setupPage } from './cdp.mjs';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SHOTS = path.join(HERE, 'shots');
fs.mkdirSync(SHOTS, { recursive: true });
const cdp = await connectPage(9445);
const URL = 'http://127.0.0.1:3322/';
const wait = ms => new Promise(r => setTimeout(r, ms));
const out = {};

async function reload(w = 390, h = 844) {
  await setupPage(cdp, { url: URL, width: w, height: h });
  await cdp.waitFor('window.__inkBackendReady');
  await cdp.evaluate('window.__inkBackendReady');
  await wait(350);
}
async function tap(sel) {
  const p = await cdp.evaluate(`(() => {
    const e = document.querySelector(${JSON.stringify(sel)});
    if (!e) return null;
    const r = e.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: Math.round(r.width), h: Math.round(r.height) };
  })()`);
  if (!p || p.w < 1 || p.h < 1) return { error: 'not visible: ' + sel };
  const at = await cdp.evaluate(`(() => { const e = document.elementFromPoint(${p.x}, ${p.y}); return e ? (e.id || e.className) : null; })()`);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: p.x, y: p.y, id: 1 }] });
  await wait(40);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await wait(400);
  return { ...p, elementAt: at };
}
const modalState = () => cdp.evaluate(`(() => {
  const m = document.getElementById('importModal');
  const host = document.getElementById('inkImportActions');
  const bigs = [...document.querySelectorAll('.ink-import-big')];
  const cs = getComputedStyle(m);
  return {
    open: !m.hidden,
    align: cs.alignItems,
    hostVisible: !host.hidden && getComputedStyle(host).display !== 'none',
    bigs: bigs.map(b => ({ label: b.querySelector('strong')?.textContent, w: Math.round(b.getBoundingClientRect().width), h: Math.round(b.getBoundingClientRect().height) })),
    dropzoneHidden: getComputedStyle(document.getElementById('importDropzone')).display === 'none',
    dirImportHidden: getComputedStyle(document.querySelector('.dir-import')).display === 'none',
    formats: [...document.querySelectorAll('.ink-import-formats span')].map(e => e.textContent),
    progressHidden: document.getElementById('importProgress').hidden,
    resultCount: document.querySelectorAll('#importResultList div').length,
    progressText: document.getElementById('importProgressText').textContent,
    doneActionsHidden: document.getElementById('importDoneActions').hidden
  };
})()`);
const bookCount = () => cdp.evaluate("fetch('/api/books').then(r=>r.json()).then(d=>d.books.length)");

await reload();
// 1) 真实触摸打开导入弹窗
out.tapImportBtn = await tap('#importBtn');
out.sheet = await modalState();
await cdp.screenshot(path.join(SHOTS, 'm11-import.png'));

// 2) 逐本导入 3 本（走 __inkImportFiles，即选择文件后的同一条路径）
const before = await bookCount();
out.importCall = await cdp.evaluate(`(async () => {
  const names = ['旧书店的下午.epub', '山间来信_UTF8.txt', '海岸线_漫画样书.cbz'];
  const files = [];
  for (const name of names) {
    const b = await fetch('/__sample?name=' + encodeURIComponent(name)).then(r => r.blob());
    files.push(new File([b], name, { type: b.type || 'application/octet-stream' }));
  }
  const q = window.__inkImportQueue;
  q.begin(files.length);
  // 捕捉导入中的进度态（第一本导入前）
  const during = {
    text: document.getElementById('importProgressText').textContent,
    cancelVisible: !document.getElementById('importCancelBtn').hidden,
    hostHidden: document.getElementById('inkImportActions').hidden
  };
  for (const f of files) await window.__inkImportFiles([f], { session: true });
  await q.end();
  return { during, results: q.results.map(r => ({ name: r.fileName, ok: !!r.book, skipped: !!r.skipped, error: r.error || null })) };
})()`);
out.afterImport = await modalState();
out.bookDelta = (await bookCount()) - before;
await cdp.screenshot(path.join(SHOTS, 'm11-import-done.png'));

// 3) 重复导入 → 「已存在」
out.dup = await cdp.evaluate(`(async () => {
  const b = await fetch('/__sample?name=' + encodeURIComponent('山间来信_UTF8.txt')).then(r => r.blob());
  const q = window.__inkImportQueue;
  q.begin(1);
  await window.__inkImportFiles([new File([b], '山间来信_UTF8.txt')], { session: true });
  await q.end();
  return { skipped: q.results[0]?.skipped, tag: document.querySelector('#importResultList .ip-tag')?.textContent };
})()`);

// 4) 「继续导入」回到入口；再真实触摸点「取消」验证取消链路
out.again = await cdp.evaluate(`(() => {
  document.getElementById('importAgainBtn').click();
  return { progressHidden: document.getElementById('importProgress').hidden,
           hostVisible: !document.getElementById('inkImportActions').hidden };
})()`);
out.cancel = await cdp.evaluate(`(async () => {
  const q = window.__inkImportQueue;
  q.begin(2);
  return { active: q.active, beforeText: document.getElementById('importProgressText').textContent };
})()`);
out.cancelTap = await tap('#importCancelBtn');
out.cancelState = await cdp.evaluate(`(async () => {
  const q = window.__inkImportQueue;
  const canceled = q.canceled;
  const b = await fetch('/__sample?name=' + encodeURIComponent('旧书店的下午.fb2')).then(r => r.blob());
  await window.__inkImportFiles([new File([b], '旧书店的下午.fb2')], { session: true });
  await q.end();
  return { canceled, added: q.results.length, text: document.getElementById('importProgressText').textContent,
           doneVisible: !document.getElementById('importDoneActions').hidden };
})()`);

// 5) 「查看书架」关闭弹窗
out.doneBtn = await cdp.evaluate(`(() => {
  document.getElementById('importDoneBtn').click();
  return { modalHidden: document.getElementById('importModal').hidden };
})()`);

// 6) 宽屏还原桌面弹窗
await reload(1200, 900);
await cdp.evaluate("document.getElementById('importBtn').click()");
out.wide = await modalState();

out.errors = cdp.errors;
console.log(JSON.stringify(out, null, 1));
cdp.close();
