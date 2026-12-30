// 真实鼠标事件复现电脑端跨页选择：mousePressed → 按住拖动到右边缘 → 停留翻页 → 新页拖选结尾。
import { connectPage, setupPage } from './cdp.mjs';
const cdp = await connectPage(9445);
const wait = ms => new Promise(r => setTimeout(r, ms));
const base = 'http://127.0.0.1:3322/';
await setupPage(cdp, { url: base, width: 1200, height: 820, dpr: 1, mobile: false });
await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: false });
await cdp.waitFor('window.__inkBackendReady');
const books = await cdp.evaluate(`fetch('/api/books').then(r=>r.json()).then(x=>x.books)`);
const book = books.find(b => b.fileName === '_t15_long_scroll.txt') || books.find(b => b.type === 'reflowable');
await setupPage(cdp, { url: base + '?book=' + encodeURIComponent(book.id), width: 1200, height: 820, dpr: 1, mobile: false });
await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: false });
await cdp.waitFor('window.__inkBackendReady && window.inkReader'); await wait(900);
await cdp.evaluate(`window.inkReader.ctx.saveSettings({viewMode:'paginated',pageMode:'single'})`); await wait(450);
const info = await cdp.evaluate(`(async()=>{
  const r=window.inkReader; await r.loadChapter(0,{scrollRatio:0,page:0}); await new Promise(x=>setTimeout(x,300));
  const content=document.getElementById('chapterContent'),clip=document.getElementById('pageClip').getBoundingClientRect();
  const w=document.createTreeWalker(content,NodeFilter.SHOW_TEXT);let n;while((n=w.nextNode())){if(!n.nodeValue.trim()||n.parentElement?.closest('style,script'))continue;const p=document.createRange();p.setStart(n,0);p.setEnd(n,Math.min(8,n.nodeValue.length));const b=p.getBoundingClientRect();if(b.width>4&&b.left>=clip.left-1&&b.right<=clip.right+1&&b.top>=clip.top-2&&b.bottom<=clip.bottom+2&&n.nodeValue.trim().length>=12)break}
  const cr=document.createRange();cr.setStart(n,0);cr.setEnd(n,1);const b=cr.getBoundingClientRect();
  return {x:b.left+2,y:b.top+b.height/2,page:r.paginatedPage,total:r.paginatedTotal,right:clip.right,top:clip.top,bottom:clip.bottom};
})()`);
await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: info.x, y: info.y, button: 'left', buttons: 1, clickCount: 1 });
for (let i = 1; i <= 10; i++) {
  const x = info.x + (info.right - 18 - info.x) * i / 10;
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y: info.y, button: 'left', buttons: 1 });
  await wait(45);
}
let held = await cdp.evaluate(`({text:getSelection()?.toString().trim()||'',page:window.inkReader.paginatedPage,xHover:window.inkReader._crossPageHoverDir,timer:!!window.inkReader._crossPageEdgeTimer})`);
console.log('after-drag', JSON.stringify(held));
await wait(900);
let afterHold = await cdp.evaluate(`({page:window.inkReader.paginatedPage,armed:!!window.inkReader._crossPageSelect,banner:!document.getElementById('crossPageBanner').hidden,sel:getSelection()?.toString().trim()||'',turning:window.inkReader._turning})`);
console.log('after-hold', JSON.stringify(afterHold));
// 松开旧页鼠标，再在新页用真实鼠标拖选结尾。
await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: info.right - 18, y: info.y, button: 'left', buttons: 0, clickCount: 1 });
await wait(500);
const endInfo = await cdp.evaluate(`(()=>{
  const r=window.inkReader,content=document.getElementById('chapterContent'),clip=document.getElementById('pageClip').getBoundingClientRect();
  const w=document.createTreeWalker(content,NodeFilter.SHOW_TEXT);let n;while((n=w.nextNode())){if(!n.nodeValue.trim()||n.parentElement?.closest('style,script'))continue;const p=document.createRange();p.setStart(n,0);p.setEnd(n,Math.min(8,n.nodeValue.length));const b=p.getBoundingClientRect();if(b.width>4&&b.left>=clip.left-1&&b.right<=clip.right+1&&b.top>=clip.top-2&&b.bottom<=clip.bottom+2&&n.nodeValue.trim().length>=10)break}
  const a=document.createRange();a.setStart(n,0);a.setEnd(n,1);const b1=a.getBoundingClientRect();const z=document.createRange();z.setStart(n,8);z.setEnd(n,9);const b2=z.getBoundingClientRect();
  return {x1:b1.left+1,y1:b1.top+b1.height/2,x2:b2.right-1,y2:b2.top+b2.height/2,armed:!!r._crossPageSelect};
})()`);
if (endInfo.armed) {
  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: endInfo.x1, y: endInfo.y1, button: 'left', buttons: 1, clickCount: 1 });
  for (let i = 1; i <= 6; i++) { await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: endInfo.x1 + (endInfo.x2 - endInfo.x1) * i / 6, y: endInfo.y2, button: 'left', buttons: 1 }); await wait(40); }
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: endInfo.x2, y: endInfo.y2, button: 'left', buttons: 0, clickCount: 1 });
  await wait(500);
}
let final = await cdp.evaluate(`({armed:!!window.inkReader._crossPageSelect,text:window.inkReader.selectionText,toolbar:!document.getElementById('selectionToolbar').hidden,banner:!document.getElementById('crossPageBanner').hidden})`);
console.log('final', JSON.stringify(final));
console.log('OK', Boolean(afterHold.armed && afterHold.page===info.page+1 && final.text && final.text.length>5 && final.toolbar));
cdp.close();
