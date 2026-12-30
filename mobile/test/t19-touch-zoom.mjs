// 触屏纯净度与单手缩放：手机不出现桌面悬浮箭头；正文双指捏合改字号；图预览工具在底部拇指区。
import { connectPage, setupPage } from './cdp.mjs';
const cdp = await connectPage(9445);
const wait = ms => new Promise(r => setTimeout(r, ms));
const checks = [];
const assert = (ok, name, detail) => { checks.push({ name, ok: Boolean(ok) }); if (!ok) throw new Error(`FAIL: ${name} ${JSON.stringify(detail)}`); };
await setupPage(cdp, { url: 'http://127.0.0.1:3322/', width: 390, height: 844 });
await cdp.waitFor('window.__inkBackendReady');
const books = await cdp.evaluate(`fetch('/api/books').then(r=>r.json()).then(x=>x.books)`);
const text = books.find(b => b.fileName === '_t15_long_scroll.txt') || books.find(b => b.type === 'reflowable');
await setupPage(cdp, { url: 'http://127.0.0.1:3322/?book=' + encodeURIComponent(text.id), width: 390, height: 844 });
await cdp.waitFor('window.__inkBackendReady && window.inkReader'); await wait(900);
let r = await cdp.evaluate(`(()=>{const r=window.inkReader,v=document.getElementById('chapterViewport');r.ctx.saveSettings({fontSize:18,viewMode:'scroll'});v.classList.add('paginated','turn-hint-on','hint-prev','hint-next');return {arrow:getComputedStyle(document.getElementById('pagerPrev')).display,hint:getComputedStyle(document.querySelector('.turn-hint-next')).display}})()`);
assert(r.arrow === 'none' && r.hint === 'none', '手机不显示左右悬浮翻页箭头', r);
await wait(450);
r = await cdp.evaluate(`(async()=>{
  const r=window.inkReader;
  const ev=(id,x)=>({pointerType:'touch',button:0,pointerId:id,clientX:x,clientY:320,target:document.getElementById('chapterContent'),preventDefault(){},cancelable:true});
  r.onStagePointerDown(ev(1,100)); r.onStagePointerDown(ev(2,200)); r.onStagePointerMove(ev(2,260));
  const preview=document.getElementById('pageFlash').textContent;
  r.onStagePointerUp(ev(1,100)); r.onStagePointerUp(ev(2,260));
  await new Promise(x=>setTimeout(x,650));
  return {before:18,after:r.settings.fontSize,preview,flash:document.getElementById('pageFlash').textContent};
})()`);
assert(r.after === 29 && r.preview === '字号 29px', '正文滚动模式双指捏合即可放大字号', r);
r = await cdp.evaluate(`(async()=>{
  const r=window.inkReader;
  r.ctx.saveSettings({viewMode:'paginated'}); await new Promise(x=>setTimeout(x,450));
  const ev=(id,x)=>({pointerType:'touch',button:0,pointerId:id,clientX:x,clientY:320,target:document.getElementById('chapterContent'),preventDefault(){},cancelable:true});
  r.onStagePointerDown(ev(1,100)); r.onStagePointerDown(ev(2,200)); r.onStagePointerMove(ev(2,175));
  const preview=document.getElementById('pageFlash').textContent;
  r.onStagePointerUp(ev(1,100)); r.onStagePointerUp(ev(2,175)); await new Promise(x=>setTimeout(x,650));
  return {after:r.settings.fontSize,preview,turns:r.paginatedPage};
})()`);
assert(r.after < 29 && r.preview.startsWith('字号 '), '分页模式同样可捏合缩小字号', r);
r = await cdp.evaluate(`(()=>{
  const r=window.inkReader; r.openLightbox('data:image/svg+xml,%3Csvg xmlns="http://www.w3.org/2000/svg" width="80" height="120"%3E%3Crect width="80" height="120" fill="teal"/%3E%3C/svg%3E','插图预览');
  const bar=document.querySelector('.lb-toolbar').getBoundingClientRect();
  const b=document.getElementById('lbZoomIn').getBoundingClientRect();
  return {bottom:bar.bottom,vh:innerHeight,top:bar.top,btn:b.width,bh:b.height,left:bar.left,right:bar.right,vw:innerWidth};
})()`);
assert(r.bottom <= r.vh && r.top > r.vh * 0.65 && r.btn >= 44 && r.bh >= 44 && r.left >= 0 && r.right <= r.vw, '图片预览缩放工具位于底部拇指区且尺寸可点', r);
assert(cdp.errors.length === 0, '无运行时错误', cdp.errors);
console.log(JSON.stringify({ ok: true, checks }, null, 1));
cdp.close();
