// 手机阅读细节：自由笔记保存页码/滚动落点并能从笔记列表跳回；漫画竖屏默认铺满宽度，
// 不再向手机用户展示“适应高度/适应宽度”这种桌面技术选项。
import { connectPage, setupPage } from './cdp.mjs';
const cdp = await connectPage(9445);
const wait = ms => new Promise(r => setTimeout(r, ms));
const checks = [];
const assert = (ok, name, detail) => {
  checks.push({ name, ok: Boolean(ok) });
  if (!ok) throw new Error(`FAIL: ${name} ${JSON.stringify(detail)}`);
};
const url = 'http://127.0.0.1:3322/';
await setupPage(cdp, { url, width: 390, height: 844 });
await cdp.waitFor('window.__inkBackendReady');
await cdp.evaluate(`(async()=>{
  const list=(await fetch('/api/books').then(r=>r.json())).books;
  for(const name of ['山间来信_UTF8.txt','海岸线_漫画样书.cbz']){
    if(list.some(b=>b.fileName===name||b.title===name.replace(/\\.[^.]+$/,'')))continue;
    const b=await fetch('/__sample?name='+encodeURIComponent(name)).then(r=>r.blob());
    const fd=new FormData();fd.append('files',new File([b],name));
    await fetch('/api/books/import',{method:'POST',body:fd});
  }
  if(!list.some(b=>b.fileName==='_t15_long_scroll.txt')){
    const txt=Array.from({length:420},(_,i)=>'第 '+(i+1)+' 段。窗外的光落在书页上，读到这里的读者停下来，把此刻的想法记在页边。').join('\\n\\n');
    const fd=new FormData();fd.append('files',new File([txt],'_t15_long_scroll.txt',{type:'text/plain'}));
    await fetch('/api/books/import',{method:'POST',body:fd});
  }
})()`);
let books = await cdp.evaluate(`fetch('/api/books').then(r=>r.json()).then(x=>x.books)`);
const textBook = books.find(b => b.fileName === '_t15_long_scroll.txt');
const comic = books.find(b => b.type === 'comic');
assert(textBook && comic, '测试书可用', { textBook, comic });

await setupPage(cdp, { url: url + '?book=' + encodeURIComponent(textBook.id), width: 390, height: 844 });
await cdp.waitFor('window.__inkBackendReady && window.inkReader');
await wait(1200);
await cdp.evaluate(`window.inkReader.ctx.saveSettings({viewMode:'scroll'})`);
await wait(350);
const saved = await cdp.evaluate(`(async()=>{
  const r=window.inkReader, vp=document.getElementById('chapterViewport');
  // 选一个有足够滚动距离的章节，模拟读到中段停下来的位置。
  for(let i=0;i<r.book.chapters.length;i++){
    await r.loadChapter(i,{scrollRatio:0}); await new Promise(x=>setTimeout(x,120));
    if(vp.scrollHeight-vp.clientHeight>300) break;
  }
  const max=vp.scrollHeight-vp.clientHeight;
  vp.scrollTop=Math.round(max*0.56); vp.dispatchEvent(new Event('scroll')); await new Promise(x=>setTimeout(x,250));
  const anchor={chapterIndex:r.chapterIndex,scrollRatio:r.scrollRatio,scrollTop:vp.scrollTop,max};
  r.openNoteModal(null,true); document.getElementById('noteInput').value='位置跳转回归笔记';
  await r.saveNote(); await new Promise(x=>setTimeout(x,250));
  const note=r.book.highlights[r.book.highlights.length-1];
  return {anchor,note:{id:note.id,text:note.text,note:note.note,anchor:note.anchor}};
})()`);
assert(saved.note.anchor && saved.note.anchor.chapterIndex === undefined && Math.abs(saved.note.anchor.scrollRatio - saved.anchor.scrollRatio) < 0.01, '自由笔记保存所在章节比例', saved);

const jumped = await cdp.evaluate(`(async()=>{
  const r=window.inkReader, vp=document.getElementById('chapterViewport');
  // 离开原位置再点击笔记卡片，必须回到记录时的滚动位置，而不是停在新位置/章首。
  await r.loadChapter(0,{scrollRatio:0}); await new Promise(x=>setTimeout(x,180)); vp.scrollTop=0;
  r.toggleDrawer('notes'); await new Promise(x=>setTimeout(x,120));
  const item=document.querySelector('#pane-notes .saved-item[data-hid="${saved.note.id}"]');
  item.click(); await new Promise(x=>setTimeout(x,750));
  return {drawer:document.getElementById('sideDrawer').hidden,chapterIndex:r.chapterIndex,scrollTop:vp.scrollTop,max:vp.scrollHeight-vp.clientHeight};
})()`);
assert(jumped.drawer && jumped.chapterIndex === saved.anchor.chapterIndex && jumped.max > 0 && Math.abs(jumped.scrollTop - saved.anchor.scrollTop) <= 8, '点击笔记卡片回到记录位置并收起列表', { saved, jumped });

await setupPage(cdp, { url: url + '?book=' + encodeURIComponent(comic.id), width: 390, height: 844 });
await cdp.waitFor('window.__inkBackendReady && window.inkReader');
await wait(800);
const fit = await cdp.evaluate(`({display:getComputedStyle(document.getElementById('comicFitSelect')).display,widthDefault:document.getElementById('comicStage').classList.contains('fit-width'),bar:[...document.querySelectorAll('#inkMBar [data-bar]')].map(b=>b.textContent.trim())})`);
assert(fit.display === 'none' && fit.widthDefault, '手机漫画默认铺满宽度且隐藏技术选项', fit);
assert(cdp.errors.length === 0, '无运行时错误', cdp.errors);
console.log(JSON.stringify({ ok: true, checks }, null, 1));
cdp.close();
