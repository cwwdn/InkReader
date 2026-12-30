// 手机布局的按类型菜单、触屏横屏判定与宽中心点按热区。
import { connectPage, setupPage } from './cdp.mjs';
const cdp = await connectPage(9445);
const wait = ms => new Promise(r => setTimeout(r, ms));
const checks = [];
const assert = (ok, name, detail) => { checks.push({ name, ok: Boolean(ok) }); if (!ok) throw new Error(`FAIL: ${name} ${JSON.stringify(detail)}`); };
const base = 'http://127.0.0.1:3322/';
await setupPage(cdp, { url: base, width: 390, height: 844 });
await cdp.waitFor('window.__inkBackendReady');
await cdp.evaluate(`(async()=>{
  const list=(await fetch('/api/books').then(r=>r.json())).books;
  if(!list.some(b=>b.fileName==='The Quiet Library.pdf')){
    const b=await fetch('/__sample?name='+encodeURIComponent('The Quiet Library.pdf')).then(r=>r.blob());
    const fd=new FormData();fd.append('files',new File([b],'The Quiet Library.pdf'));await fetch('/api/books/import',{method:'POST',body:fd});
  }
})()`);
const books = await cdp.evaluate(`fetch('/api/books').then(r=>r.json()).then(x=>x.books)`);
const pdf = books.find(b => b.type === 'pdf');
const comic = books.find(b => b.type === 'comic');
const text = books.find(b => b.fileName === '_t15_long_scroll.txt') || books.find(b => b.type === 'reflowable');
assert(pdf && comic && text, '三类阅读内容均有样书', { pdf: pdf?.id, comic: comic?.id, text: text?.id });
const visible = `id => [...document.querySelectorAll('#inkMBar [data-bar]')].filter(b=>!b.hidden && getComputedStyle(b).display!=='none').map(b=>b.dataset.bar)`;
for (const [name, book, expected, hiddenQuick] of [
  ['PDF', pdf, ['toc','bookmark','more'], ['settings']],
  ['漫画', comic, ['toc','bookmark','more'], ['search']],
]) {
  await setupPage(cdp, { url: base + '?book=' + encodeURIComponent(book.id), width: 390, height: 844 });
  await cdp.waitFor('window.__inkBackendReady && window.inkReader');
  await wait(500);
  const r = await cdp.evaluate(`({bar:(${visible})('inkMBar'),search:getComputedStyle(document.querySelector('#inkMSheet [data-act="search"]')).display,settings:getComputedStyle(document.querySelector('#inkMSheet [data-act="settings"]')).display})`);
  assert(JSON.stringify(r.bar) === JSON.stringify(expected) && hiddenQuick.every(k => r[k] === 'none'), name + '菜单只展示当前内容可用操作', r);
}

await setupPage(cdp, { url: base + '?book=' + encodeURIComponent(text.id), width: 390, height: 844 });
await cdp.waitFor('window.__inkBackendReady && window.inkReader');
await wait(900);
await cdp.evaluate(`(async()=>{const r=window.inkReader;r.ctx.saveSettings({viewMode:'paginated',pageMode:'spread'});await new Promise(x=>setTimeout(x,350));window.__origTurn=r.turnPage.bind(r);window.__turns=0;r.turnPage=(d)=>{window.__turns++;return window.__origTurn(d)}})()`);
const before = await cdp.evaluate(`window.inkReader.paginatedPage`);
for (const type of ['touchStart','touchEnd']) await cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchStart' ? [{ x: 150, y: 400, id: 1 }] : [] });
await wait(400);
let r = await cdp.evaluate(`({hidden:document.documentElement.classList.contains('ink-chrome-hidden'),turns:window.__turns,page:window.inkReader.paginatedPage})`);
assert(r.hidden && r.turns === 0 && r.page === before, '偏离正中线的中心区也能显隐工具栏且不误翻页', { before, r });

// 1000×480 且为触屏：依然使用手机交互，不切回桌面双栏。
await setupPage(cdp, { url: base + '?book=' + encodeURIComponent(text.id), width: 1000, height: 480, mobile: true });
await cdp.waitFor('window.__inkBackendReady && window.inkReader');
await wait(900);
r = await cdp.evaluate(`({iw:innerWidth,coarse:matchMedia('(hover: none) and (pointer: coarse)').matches,compact:matchMedia('(max-width: 900px), (hover: none) and (pointer: coarse) and (max-width: 1200px)').matches,bar:getComputedStyle(document.getElementById('inkMBar')).display,spread:window.inkReader.isSpread()})`);
assert(r.iw > 900 && r.compact && r.coarse && r.bar !== 'none' && r.spread === false, '大屏手机横屏仍保持单页与手机底栏', r);

assert(cdp.errors.length === 0, '无运行时错误', cdp.errors);
console.log(JSON.stringify({ ok: true, checks }, null, 1));
cdp.close();
