// 手机端菜单收敛：底部只保留高频操作；「更多」承接次级入口；
// 加书签是一键主操作，书签列表不与其混用，连续排版调整不弹 toast。
import { connectPage, setupPage } from './cdp.mjs';

const cdp = await connectPage(9445);
const wait = ms => new Promise(r => setTimeout(r, ms));
const checks = [];
const assert = (ok, name, detail) => {
  checks.push({ name, ok: Boolean(ok) });
  if (!ok) throw new Error(`FAIL: ${name} ${JSON.stringify(detail)}`);
};
await setupPage(cdp, { url: 'http://127.0.0.1:3322/', width: 390, height: 844 });
await cdp.waitFor('window.__inkBackendReady');
let books = await cdp.evaluate(`fetch('/api/books').then(r=>r.json()).then(x=>x.books)`);
let book = books.find(b => b.type === 'reflowable');
if (!book) {
  await cdp.evaluate(`(async()=>{const b=await fetch('/__sample?name='+encodeURIComponent('旧书店的下午.epub')).then(r=>r.blob());const fd=new FormData();fd.append('files',new File([b],'旧书店的下午.epub'));await fetch('/api/books/import',{method:'POST',body:fd});})()`);
  books = await cdp.evaluate(`fetch('/api/books').then(r=>r.json()).then(x=>x.books)`);
  book = books.find(b => b.type === 'reflowable');
}
const before = (book.bookmarks || []).length;
await setupPage(cdp, { url: 'http://127.0.0.1:3322/?book=' + encodeURIComponent(book.id), width: 390, height: 844 });
await cdp.waitFor('window.__inkBackendReady && window.inkReader');
await wait(1200);
await cdp.evaluate(`document.getElementById('toastContainer').innerHTML=''`);

let r = await cdp.evaluate(`({labels:[...document.querySelectorAll('#inkMBar [data-bar]')].map(b=>b.textContent.trim()), count:document.querySelectorAll('#inkMBar [data-bar]').length})`);
assert(r.count === 5 && JSON.stringify(r.labels) === JSON.stringify(['目录','加书签','Aa版式','朗读','更多']), '底栏为五个不重复的主操作', r);
await cdp.evaluate(`document.querySelector('#inkMBar [data-bar="bookmark"]').click()`);
await wait(350);
r = await cdp.evaluate(`({bookmarks:window.inkReader.book.bookmarks.length,toast:document.getElementById('toastContainer').innerText,active:document.querySelector('#inkMBar [data-bar="bookmark"]').classList.contains('active')})`);
assert(r.bookmarks === before + 1, '加书签一键生效', r);
assert(r.toast.trim() === '' && r.active, '用按钮高亮反馈代替书签 toast', r);

await cdp.evaluate(`document.querySelector('#inkMBar [data-bar="more"]').click()`);
await wait(200);
r = await cdp.evaluate(`({hidden:document.getElementById('inkMSheet').hidden,mode:document.getElementById('inkMSheet').dataset.mode,title:document.querySelector('#inkMSheet .ims-head strong').textContent,body:getComputedStyle(document.querySelector('#inkMSheet .ims-body')).display,actions:[...document.querySelectorAll('#inkMSheet .ims-quick button')].map(b=>b.textContent)})`);
assert(!r.hidden && r.mode === 'more' && r.title === '更多' && r.body === 'none', '更多打开独立动作面板，不混排版式滑块', r);
assert(!r.actions.some(x => /加书签|添加书签/.test(x)) && r.actions.includes('书签列表') && r.actions.includes('高级设置'), '更多菜单不再重复加书签', r);

await cdp.evaluate(`document.querySelector('#inkMSheet [data-act="bookmarks"]').click()`);
await wait(300);
r = await cdp.evaluate(`({sheet:document.getElementById('inkMSheet').hidden,drawer:document.getElementById('sideDrawer').hidden,tab:document.getElementById('sideDrawer').dataset.activeTab,txt:document.getElementById('pane-bookmarks').innerText})`);
assert(r.sheet && !r.drawer && r.tab === 'bookmarks' && r.txt.trim().length > 0, '书签列表从更多进入且显示已添加书签', r);
await cdp.evaluate(`window.inkReader.closeDrawer();document.querySelector('#inkMBar [data-bar="style"]').click()`);
await wait(200);
r = await cdp.evaluate(`({mode:document.getElementById('inkMSheet').dataset.mode,title:document.querySelector('#inkMSheet .ims-head strong').textContent,body:getComputedStyle(document.querySelector('#inkMSheet .ims-body')).display,quick:getComputedStyle(document.querySelector('#inkMSheet .ims-quick-wrap')).display})`);
assert(r.mode === 'style' && r.title === '阅读版式' && r.body !== 'none' && r.quick === 'none', '版式面板只保留样式设置，不重复辅助入口', r);
await cdp.evaluate(`document.querySelector('#inkMSheet [data-act="fontUp"]').click()`);
await wait(350);
r = await cdp.evaluate(`({toast:document.getElementById('toastContainer').innerText,value:document.getElementById('inkMFontVal').textContent})`);
assert(r.toast.trim() === '', '字号调整只更新数值，不弹 toast', r);

assert(cdp.errors.length === 0, '无运行时错误', cdp.errors);
console.log(JSON.stringify({ ok: true, checks }, null, 1));
cdp.close();
