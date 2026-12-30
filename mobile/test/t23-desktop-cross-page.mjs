// 电脑鼠标跨页选区：拖选到右边缘停留自动翻页，新页拖选结尾后自动合并。
import { connectPage, setupPage } from './cdp.mjs';
const cdp = await connectPage(9445);
const wait = ms => new Promise(r => setTimeout(r, ms));
const checks = [];
const assert = (ok, name, detail) => { checks.push({ name, ok: Boolean(ok) }); if (!ok) throw new Error(`FAIL: ${name} ${JSON.stringify(detail)}`); };
const base = 'http://127.0.0.1:3322/';
await setupPage(cdp, { url: base, width: 1200, height: 820, dpr: 1, mobile: false });
await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: false });
await cdp.waitFor('window.__inkBackendReady');
let books = await cdp.evaluate(`fetch('/api/books').then(r=>r.json()).then(x=>x.books)`);
if (!books.some(b => b.fileName === '_t15_long_scroll.txt')) {
  await cdp.evaluate(`(async()=>{const txt=Array.from({length:420},(_,i)=>'第 '+(i+1)+' 段。桌面跨页选区测试，拖动到右边缘停留后自动翻页，再在新页面拖选结尾。').join('\\n\\n');const fd=new FormData();fd.append('files',new File([txt],'_t15_long_scroll.txt',{type:'text/plain'}));await fetch('/api/books/import',{method:'POST',body:fd})})()`);
  books = await cdp.evaluate(`fetch('/api/books').then(r=>r.json()).then(x=>x.books)`);
}
const book = books.find(b => b.fileName === '_t15_long_scroll.txt') || books.find(b => b.type === 'reflowable');
await setupPage(cdp, { url: base + '?book=' + encodeURIComponent(book.id), width: 1200, height: 820, dpr: 1, mobile: false });
await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: false });
await cdp.waitFor('window.__inkBackendReady && window.inkReader'); await wait(900);
await cdp.evaluate(`window.inkReader.ctx.saveSettings({viewMode:'paginated',pageMode:'single'})`); await wait(450);
const start = await cdp.evaluate(`(async()=>{const r=window.inkReader;await r.loadChapter(0,{scrollRatio:0,page:0});await new Promise(x=>setTimeout(x,250));const content=document.getElementById('chapterContent'),clip=document.getElementById('pageClip').getBoundingClientRect();const w=document.createTreeWalker(content,NodeFilter.SHOW_TEXT);let n;while((n=w.nextNode())){if(!n.nodeValue.trim()||n.parentElement?.closest('style,script'))continue;const p=document.createRange();p.setStart(n,0);p.setEnd(n,Math.min(10,n.nodeValue.length));const b=p.getBoundingClientRect();if(b.width>4&&b.left>=clip.left-1&&b.right<=clip.right+1&&b.top>=clip.top-2&&b.bottom<=clip.bottom+2&&n.nodeValue.trim().length>=8)break}const s=getSelection();s.removeAllRanges();const rg=document.createRange();rg.setStart(n,0);rg.setEnd(n,10);s.addRange(rg);r.onSelection({target:document});return {text:rg.toString(),page:r.paginatedPage,total:r.paginatedTotal,right:clip.right,y:clip.top+clip.height/2}})()`);
assert(start.text.length>=8 && start.total>start.page+1, '电脑分页书可创建选区且还有下一页', start);
await cdp.evaluate(`document.getElementById('chapterViewport').dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: ${start.right} - 12, clientY: ${start.y}, buttons: 1 }))`);
await wait(1100);
let state = await cdp.evaluate(`({page:window.inkReader.paginatedPage,armed:!!window.inkReader._crossPageSelect,banner:!document.getElementById('crossPageBanner').hidden})`);
assert(state.armed && state.banner && state.page === start.page + 1, '鼠标拖到右边缘停留自动翻页并保留起点', {start,state});
const end = await cdp.evaluate(`(()=>{const r=window.inkReader,content=document.getElementById('chapterContent'),clip=document.getElementById('pageClip').getBoundingClientRect();const w=document.createTreeWalker(content,NodeFilter.SHOW_TEXT);let n;while((n=w.nextNode())){if(!n.nodeValue.trim()||n.parentElement?.closest('style,script'))continue;const p=document.createRange();p.setStart(n,0);p.setEnd(n,Math.min(8,n.nodeValue.length));const b=p.getBoundingClientRect();if(b.width>4&&b.left>=clip.left-1&&b.right<=clip.right+1&&b.top>=clip.top-2&&b.bottom<=clip.bottom+2&&n.nodeValue.trim().length>=6)break}const s=getSelection();s.removeAllRanges();const rg=document.createRange();rg.setStart(n,0);rg.setEnd(n,8);s.addRange(rg);r.onSelection({target:document});return {tail:rg.toString(),text:r.selectionText,armed:!!r._crossPageSelect,toolbar:!document.getElementById('selectionToolbar').hidden}})()`);
assert(!end.armed && end.toolbar && end.text.length>start.text.length && end.text.includes(start.text) && end.text.includes(end.tail), '电脑在新页面拖选结尾后合并成连续跨页选区', {start,end});
assert(cdp.errors.length===0,'无运行时错误',cdp.errors);
console.log(JSON.stringify({ok:true,checks},null,1));
cdp.close();
