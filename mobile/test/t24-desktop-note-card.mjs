// 电脑端笔记阅读卡片：正文不插入卡片，只在标注末端显示轻量笔记标识；
// 左键查看正文卡片，高频编辑/复制/删除前置，颜色样式星标收进“更多”。
import { connectPage, setupPage } from './cdp.mjs';
const cdp = await connectPage(9445);
const wait = ms => new Promise(r => setTimeout(r, ms));
const checks = [];
const assert = (ok, name, detail) => { checks.push({ name, ok: Boolean(ok) }); if (!ok) throw new Error(`FAIL: ${name} ${JSON.stringify(detail)}`); };
const base='http://127.0.0.1:3322/';
await setupPage(cdp,{url:base,width:1200,height:820,dpr:1,mobile:false});
await cdp.send('Emulation.setTouchEmulationEnabled',{enabled:false}); await cdp.waitFor('window.__inkBackendReady');
let books=await cdp.evaluate(`fetch('/api/books').then(r=>r.json()).then(x=>x.books)`);
const book=books.find(b=>b.fileName==='_t15_long_scroll.txt')||books.find(b=>b.type==='reflowable');
await setupPage(cdp,{url:base+'?book='+encodeURIComponent(book.id),width:1200,height:820,dpr:1,mobile:false});
await cdp.send('Emulation.setTouchEmulationEnabled',{enabled:false}); await cdp.waitFor('window.__inkBackendReady && window.inkReader'); await wait(900);
let r=await cdp.evaluate(`(async()=>{
  const r=window.inkReader; r.ctx.saveSettings({viewMode:'paginated',pageMode:'single'}); await new Promise(x=>setTimeout(x,450));
  await r.loadChapter(0,{scrollRatio:0,page:0}); await new Promise(x=>setTimeout(x,250));
  const content=document.getElementById('chapterContent'),clip=document.getElementById('pageClip').getBoundingClientRect();
  const w=document.createTreeWalker(content,NodeFilter.SHOW_TEXT);let n;while((n=w.nextNode())){if(!n.nodeValue.trim()||n.parentElement?.closest('style,script'))continue;const p=document.createRange();p.setStart(n,0);p.setEnd(n,Math.min(8,n.nodeValue.length));const b=p.getBoundingClientRect();if(b.width>4&&b.left>=clip.left-1&&b.right<=clip.right+1&&b.top>=clip.top-2&&b.bottom<=clip.bottom+2&&n.nodeValue.trim().length>=6)break}
  const s=getSelection();s.removeAllRanges();const rg=document.createRange();rg.setStart(n,0);rg.setEnd(n,8);s.addRange(rg);r.onSelection({target:document});
  r.openNoteModal(null,false);document.getElementById('noteInput').value='电脑端阅读卡片中的完整笔记内容，长内容在卡片内滚动。';await r.saveNote();await new Promise(x=>setTimeout(x,300));
  const h=r.book.highlights[r.book.highlights.length-1],mark=document.querySelector('mark[data-hid="'+h.id+'"]');
  mark.click();await new Promise(x=>setTimeout(x,100));
  return {id:h.id,inline:document.querySelectorAll('#chapterContent .inline-note').length,noteMarks:document.querySelectorAll('mark.note-mark-end').length,popupHidden:document.getElementById('highlightPopover').hidden,preview:document.getElementById('hpNotePreview').textContent,moreHidden:document.getElementById('hpMorePanel').hidden,actions:[...document.querySelectorAll('#highlightPopover > .hp-actions button')].map(b=>b.textContent.trim()),width:document.getElementById('highlightPopover').getBoundingClientRect().width}
})()`);
assert(r.inline===0 && r.noteMarks>0,'电脑端正文不再插入笔记卡片，只保留轻量标记',r);
assert(!r.popupHidden && r.preview.includes('完整笔记内容') && r.moreHidden,'左键打开只读阅读卡片并默认收起设置项',r);
assert(JSON.stringify(r.actions)===JSON.stringify(['编辑','笔记栏','复制','删除']) && r.width>=320,'阅读卡片主操作清晰且不过窄',r);
r=await cdp.evaluate(`(()=>{const b=document.getElementById('hpMoreBtn');b.click();return {hidden:document.getElementById('hpMorePanel').hidden,text:b.textContent,expanded:b.getAttribute('aria-expanded')}})()`);
assert(!r.hidden && r.text==='收起' && r.expanded==='true','更多展开颜色样式与标星',r);
r=await cdp.evaluate(`(()=>{const b=document.getElementById('hpSideBtn');b.click();return {drawer:document.getElementById('sideDrawer').hidden,tab:document.getElementById('sideDrawer').dataset.activeTab,popup:document.getElementById('highlightPopover').hidden}})()`);
assert(!r.drawer && r.tab==='notes' && r.popup,'笔记栏入口打开侧栏并关闭卡片',r);
assert(cdp.errors.length===0,'无运行时错误',cdp.errors);
console.log(JSON.stringify({ok:true,checks},null,1));
cdp.close();
