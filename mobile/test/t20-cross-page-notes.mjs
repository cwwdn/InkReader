// 手机分页阅读：带摘录的笔记保存后正文立即回显；跨页选择先记起点、翻页后续选结尾，
// 最终得到连续 Range 并能保存为一条跨页标注。
import { connectPage, setupPage } from './cdp.mjs';
const cdp = await connectPage(9445);
const wait = ms => new Promise(r => setTimeout(r, ms));
const checks = [];
const assert = (ok, name, detail) => { checks.push({ name, ok: Boolean(ok) }); if (!ok) throw new Error(`FAIL: ${name} ${JSON.stringify(detail)}`); };
const base = 'http://127.0.0.1:3322/';
await setupPage(cdp, { url: base, width: 390, height: 844 });
await cdp.waitFor('window.__inkBackendReady');
const books = await cdp.evaluate(`fetch('/api/books').then(r=>r.json()).then(x=>x.books)`);
const book = books.find(b => b.fileName === '_t15_long_scroll.txt') || books.find(b => b.type === 'reflowable');
const open = async () => { await setupPage(cdp, { url: base + '?book=' + encodeURIComponent(book.id), width: 390, height: 844 }); await cdp.waitFor('window.__inkBackendReady && window.inkReader'); await wait(1100); await cdp.evaluate(`window.inkReader.ctx.saveSettings({viewMode:'paginated',pageMode:'single'})`); await wait(500); };
const pick = `(() => {
  const r=window.inkReader, content=document.getElementById('chapterContent'), clip=document.getElementById('pageClip').getBoundingClientRect();
  const walker=document.createTreeWalker(content,NodeFilter.SHOW_TEXT); let n;
  while((n=walker.nextNode())){
    if(!n.nodeValue.trim()||n.parentElement?.closest('style,script'))continue;
    const probe=document.createRange(); probe.setStart(n,0); probe.setEnd(n,Math.min(8,n.nodeValue.length));
    const b=probe.getBoundingClientRect();
    if(b.width>4 && b.left>=clip.left-1 && b.right<=clip.right+1 && b.top>=clip.top-2 && b.bottom<=clip.bottom+2 && n.nodeValue.trim().length>=6) return n;
  }
  return null;
})()`;
const selectFirst = `(n,count)=>{const s=getSelection();s.removeAllRanges();const r=document.createRange();r.setStart(n,0);r.setEnd(n,Math.min(count,n.nodeValue.length));s.addRange(r);return r.toString()}`;

await open();
const noteStart = await cdp.evaluate(`(()=>{const r=window.inkReader,n=(${pick});if(!n)return '';const text=(${selectFirst})(n,18);r.onSelection({target:document});document.getElementById('addNoteBtn').click();getSelection().removeAllRanges();return text})()`);
assert(noteStart.length >= 6 && !(await cdp.evaluate(`document.getElementById('noteModal').hidden`)), '选中正文后打开笔记弹窗', { noteStart });
await wait(350);
let r = await cdp.evaluate(`(async()=>{const r=window.inkReader;document.getElementById('noteInput').value='手机端回显检查';const before=(r.book.highlights||[]).length;await r.saveNote();await new Promise(x=>setTimeout(x,250));const h=r.book.highlights[r.book.highlights.length-1];const marks=[...document.querySelectorAll('#chapterContent mark[data-hid="'+h.id+'"]')];return {id:h.id,before,after:r.book.highlights.length,text:h.text,note:h.note,marks:marks.length,hasNote:marks[0]?.classList.contains('has-note'),card:document.querySelectorAll('.inline-note[data-note-for="'+h.id+'"]').length}})()`);
assert(r.after === r.before + 1 && r.text === noteStart && r.note === '手机端回显检查' && r.marks > 0 && r.hasNote, '带笔记的原标注立即在正文回显并带可见标记', r);
assert(r.card === 1, '保存后笔记内容直接显示在原文下方', r);
const noteId = r.id;
await open();
r = await cdp.evaluate(`(()=>{const card=document.querySelector('.inline-note[data-note-for="${noteId}"]');return {count:document.querySelectorAll('.inline-note[data-note-for="${noteId}"]').length,note:card?.dataset.note,label:card?.dataset.label}})()`);
assert(r.count === 1 && r.note === '手机端回显检查' && r.label === '笔记', '重新打开书后笔记仍在原文下方展示', r);

await open();
const start = await cdp.evaluate(`(()=>{const r=window.inkReader,n=(${pick});if(!n)return '';const text=(${selectFirst})(n,14);r.onSelection({target:document});return text})()`);
assert(start.length >= 6, '跨页起点选区可用', { start });
r = await cdp.evaluate(`(()=>{const r=window.inkReader,before=r.paginatedPage;r.beginCrossPageSelection();return {before,active:!!r._crossPageSelect,page:r.paginatedPage,banner:!document.getElementById('crossPageBanner').hidden}})()`);
await wait(1100);
let state = await cdp.evaluate(`({page:window.inkReader.paginatedPage,total:window.inkReader.paginatedTotal,active:!!window.inkReader._crossPageSelect,banner:!document.getElementById('crossPageBanner').hidden,turning:window.inkReader._turning})`);
assert(state.active && state.banner && state.page === r.before + 1 && !state.turning, '点跨页选后记住起点并翻到下一页', { r, state });
const endText = await cdp.evaluate(`(()=>{const r=window.inkReader,n=(${pick});if(!n)return '';const tail=(${selectFirst})(n,9);r.onSelection({target:document});return {tail,text:r.selectionText,active:!!r._crossPageSelect,banner:!document.getElementById('crossPageBanner').hidden,toolbar:!document.getElementById('selectionToolbar').hidden}})()`);
assert(endText.tail && !endText.active && !endText.banner && endText.toolbar && endText.text.length > start.length && endText.text.includes(start) && endText.text.includes(endText.tail), '在新页面选择结尾后自动合并成连续跨页选区', { start, endText });
r = await cdp.evaluate(`(async()=>{const r=window.inkReader;await r.addHighlight('green','highlight');await new Promise(x=>setTimeout(x,300));const h=r.book.highlights[r.book.highlights.length-1];return {text:h.text,quote:h.quote,marks:document.querySelectorAll('#chapterContent mark[data-hid="'+h.id+'"]').length}})()`);
assert(r.text.length > start.length && r.text.includes(endText.tail) && r.marks > 0, '跨页选区能保存为一条标注并覆盖两页正文', { start, endText, r });
assert(cdp.errors.length === 0, '无运行时错误', cdp.errors);
console.log(JSON.stringify({ ok: true, checks }, null, 1));
cdp.close();
