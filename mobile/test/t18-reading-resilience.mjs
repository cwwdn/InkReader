// 高级设置去重、章节失败重试、朗读自动续章。
import { connectPage, setupPage } from './cdp.mjs';
const cdp = await connectPage(9445);
const wait = ms => new Promise(r => setTimeout(r, ms));
const checks = [];
const assert = (ok, name, detail) => { checks.push({ name, ok: Boolean(ok) }); if (!ok) throw new Error(`FAIL: ${name} ${JSON.stringify(detail)}`); };
const base = 'http://127.0.0.1:3322/';
await setupPage(cdp, { url: base, width: 390, height: 844 });
await cdp.waitFor('window.__inkBackendReady');
const books = await cdp.evaluate(`fetch('/api/books').then(r=>r.json()).then(x=>x.books)`);
const text = books.find(b => b.fileName === '_t15_long_scroll.txt') || books.find(b => b.type === 'reflowable');
const comic = books.find(b => b.type === 'comic');
await setupPage(cdp, { url: base + '?book=' + encodeURIComponent(text.id), width: 390, height: 844 });
await cdp.waitFor('window.__inkBackendReady && window.inkReader');
await wait(800);
let r = await cdp.evaluate(`(()=>{window.__inkSyncActions();return [...document.querySelectorAll('#settingsDrawer .settings-body > .setting-group')].filter(g=>!g.hidden&&getComputedStyle(g).display!=='none').map(g=>g.querySelector('label').firstChild.textContent.trim())})()`);
assert(JSON.stringify(r) === JSON.stringify(['朗读语速','自动切换主题']), '高级设置只保留未在版式面板出现的项目', r);
await setupPage(cdp, { url: base + '?book=' + encodeURIComponent(comic.id), width: 390, height: 844 });
await cdp.waitFor('window.__inkBackendReady && window.inkReader'); await wait(600);
r = await cdp.evaluate(`(()=>{window.__inkSyncActions();return [...document.querySelectorAll('#settingsDrawer .settings-body > .setting-group')].filter(g=>!g.hidden&&getComputedStyle(g).display!=='none').map(g=>g.querySelector('label').firstChild.textContent.trim())})()`);
assert(JSON.stringify(r) === JSON.stringify(['漫画翻页方向']), '漫画高级设置只显示相关方向', r);

await setupPage(cdp, { url: base + '?book=' + encodeURIComponent(text.id), width: 390, height: 844 });
await cdp.waitFor('window.__inkBackendReady && window.inkReader'); await wait(800);
r = await cdp.evaluate(`(async()=>{
  const r=window.inkReader; r._chapterCache.clear();
  const orig=r.fetchChapter.bind(r); r.fetchChapter=()=>Promise.reject(new Error('模拟断网'));
  await r.loadChapter(0); const err=!!document.getElementById('chapterRetryBtn'), text=document.getElementById('chapterContent').innerText;
  r.fetchChapter=orig; document.getElementById('chapterRetryBtn').click(); await new Promise(x=>setTimeout(x,450));
  return {err,text,recovered:!document.getElementById('chapterRetryBtn')&&document.getElementById('chapterContent').innerText.length>10};
})()`);
assert(r.err && r.text.includes('章节加载失败') && r.recovered, '章节读取失败有页面内重试并可恢复', r);

r = await cdp.evaluate(`(async()=>{
  const r=window.inkReader; await r.loadChapter(0,{scrollRatio:0}); await new Promise(x=>setTimeout(x,200));
  const fake={paused:false,current:null,cancelled:0,getVoices:()=>[],speak(u){this.current=u},pause(){this.paused=true},resume(){this.paused=false},cancel(){this.cancelled++}};
  Object.defineProperty(window,'speechSynthesis',{value:fake,configurable:true});
  Object.defineProperty(window,'SpeechSynthesisUtterance',{value:class{constructor(text){this.text=text}},configurable:true});
  r.selectionText=''; r.toggleTts(); const first=fake.current; first.onend(); await new Promise(x=>setTimeout(x,600));
  const after={chapter:r.chapterIndex,active:r.ttsActive,newUtter:!!fake.current&&fake.current!==first};
  r.stopTts();
  return {after,stopped:!r.ttsActive,cancelled:fake.cancelled};
})()`);
assert(r.after.chapter === 1 && r.after.active && r.after.newUtter && r.stopped && r.cancelled >= 1, '整章朗读结束后自动续读下一章，停止后不再续读', r);
assert(cdp.errors.length === 0, '无运行时错误', cdp.errors);
console.log(JSON.stringify({ ok: true, checks }, null, 1));
cdp.close();
