// 弹窗/返回键/阅读快捷键边界回归：模态层不应该让背后书页响应快捷键，
// 系统返回键必须复用弹窗关闭逻辑，导入中不能把进度藏起来继续后台运行。
import { connectPage, setupPage } from './cdp.mjs';

const cdp = await connectPage(9445);
const wait = ms => new Promise(r => setTimeout(r, ms));
const checks = [];
const assert = (ok, name, detail) => {
  checks.push({ name, ok: Boolean(ok) });
  if (!ok) throw new Error(`FAIL: ${name} ${JSON.stringify(detail)}`);
};
const key = async (k, code) => {
  await cdp.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: k, code });
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code });
  await wait(80);
};

await setupPage(cdp, { url: 'http://127.0.0.1:3322/', width: 390, height: 844 });
await cdp.waitFor('window.__inkBackendReady');
let books = await cdp.evaluate(`fetch('/api/books').then(r=>r.json()).then(x=>x.books)`);
if (!books.some(b => b.type === 'reflowable')) {
  await cdp.evaluate(`(async()=>{const b=await fetch('/__sample?name='+encodeURIComponent('旧书店的下午.epub')).then(r=>r.blob());const fd=new FormData();fd.append('files',new File([b],'旧书店的下午.epub'));await fetch('/api/books/import',{method:'POST',body:fd});})()`);
  books = await cdp.evaluate(`fetch('/api/books').then(r=>r.json()).then(x=>x.books)`);
}
const id = books.find(b => b.type === 'reflowable').id;
await cdp.evaluate(`fetch('/api/books/${id}').then(r=>r.json()).then(b=>{localStorage.setItem('t13-book',b.id)})`);
await setupPage(cdp, { url: 'http://127.0.0.1:3322/?book=' + encodeURIComponent(id), width: 390, height: 844 });
await cdp.waitFor('window.__inkBackendReady && window.inkReader');
await wait(1150);

// 帮助与笔记弹窗打开时，空格不能翻动背后的书。
await cdp.evaluate(`(()=>{const r=window.inkReader;window.__turnCount=0;window.__turnOrig=r.turnPage.bind(r);r.turnPage=()=>{window.__turnCount++};r.toggleImmersive();document.getElementById('helpBtn').click();})()`);
await key(' ', 'Space');
let r = await cdp.evaluate(`({turns:window.__turnCount,help:document.getElementById('helpModal').hidden,immersive:document.body.classList.contains('immersive')})`);
assert(r.turns === 0 && !r.help, '帮助弹窗拦截空格翻页', r);
await key('Escape', 'Escape');
r = await cdp.evaluate(`({help:document.getElementById('helpModal').hidden,immersive:document.body.classList.contains('immersive')})`);
assert(r.help && r.immersive, 'Esc 只关闭帮助，不误退沉浸', r);
await cdp.evaluate(`(()=>{const r=window.inkReader;r.toggleImmersive();r.turnPage=window.__turnOrig;r.openNoteModal(null,true);})()`);
await key(' ', 'Space');
r = await cdp.evaluate(`({turns:window.__turnCount,note:document.getElementById('noteModal').hidden})`);
assert(r.turns === 0 && !r.note, '笔记弹窗拦截空格翻页', r);
await key('Escape', 'Escape');
r = await cdp.evaluate(`({note:document.getElementById('noteModal').hidden,free:window.inkReader.freeNoteMode})`);
assert(r.note && r.free === false, 'Esc 关闭笔记并清理自由笔记态', r);

// 安卓返回键：确认框、笔记、设置均走各自的关闭路径。
await cdp.evaluate(`(()=>{document.getElementById('helpModal').hidden=true;const r=window.inkReader;r._confirmFn=()=>{};document.getElementById('confirmModal').hidden=false;window.__inkAndroidBack();})()`);
r = await cdp.evaluate(`({hidden:document.getElementById('confirmModal').hidden,fn:window.inkReader._confirmFn})`);
assert(r.hidden && r.fn === null, '返回键取消确认并清空回调', r);
await cdp.evaluate(`window.inkReader.openNoteModal(null,true);window.__inkAndroidBack()`);
r = await cdp.evaluate(`({hidden:document.getElementById('noteModal').hidden,free:window.inkReader.freeNoteMode})`);
assert(r.hidden && r.free === false, '返回键关闭笔记并清理编辑态', r);
await cdp.evaluate(`window.inkReader.toggleSettings(true);window.__inkAndroidBack()`);
r = await cdp.evaluate(`({hidden:document.getElementById('settingsDrawer').hidden,cls:document.getElementById('readerView').className})`);
assert(r.hidden && !r.cls.includes('drawer-right-open'), '返回键关闭设置并撤销抽屉布局类', r);

// 回到书架：确认框和导入中的保护。
await cdp.evaluate(`window.inkReader.close()`);
await wait(300);
await cdp.evaluate(`document.getElementById('batchBtn').click();document.querySelector('.book-card').click();document.getElementById('batchDeleteBtn').click()`);
r = await cdp.evaluate(`!document.getElementById('confirmModal').hidden`);
assert(r, '批量删除打开确认框');
await key('Escape', 'Escape');
r = await cdp.evaluate(`document.getElementById('confirmModal').hidden`);
assert(r, '书架确认框可由 Esc 取消');
await cdp.evaluate(`document.getElementById('batchCancelBtn').click();document.getElementById('importBtn').click()`);
await cdp.evaluate(`window.__inkImportQueue.begin(1)`);
await cdp.evaluate(`window.__inkAndroidBack()`);
r = await cdp.evaluate(`({hidden:document.getElementById('importModal').hidden, busy:window.__inkImportQueue.active, toast:document.getElementById('toastContainer').innerText})`);
assert(!r.hidden && r.busy && r.toast.includes('取消'), '返回键不能隐藏进行中的导入', r);
await cdp.evaluate(`window.__inkImportQueue.end([])`);
await cdp.evaluate(`document.getElementById('closeImportBtn').click()`);
r = await cdp.evaluate(`document.getElementById('importModal').hidden`);
assert(r, '导入结束后可正常关闭导入面板');

assert(cdp.errors.length === 0, '无运行时错误', cdp.errors);
console.log(JSON.stringify({ ok: true, checks }, null, 1));
cdp.close();
