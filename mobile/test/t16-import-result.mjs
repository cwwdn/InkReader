// 手机导入完成：全部成功时不把人困在结果弹窗里，自动回书架并给一句摘要；
// 仅失败时保留可滚动的结果面板，按钮纵向铺满并保持在视口内。
import { connectPage, setupPage } from './cdp.mjs';
const cdp = await connectPage(9445);
const wait = ms => new Promise(r => setTimeout(r, ms));
const checks = [];
const assert = (ok, name, detail) => { checks.push({ name, ok: Boolean(ok) }); if (!ok) throw new Error(`FAIL: ${name} ${JSON.stringify(detail)}`); };
await setupPage(cdp, { url: 'http://127.0.0.1:3322/', width: 390, height: 844 });
await cdp.waitFor('window.__inkBackendReady');
await wait(300);
const stamp = Date.now();
await cdp.evaluate(`(async()=>{
  const txt=Array.from({length:18},(_,i)=>'导入完成页应该安静地回到书架，而不是把成功提示做成第二道操作门槛。稍等片刻就能开始阅读。').join('\\n\\n');
  const names=['_t16_${stamp}.txt','broken-_t16_${stamp}.epub'];
  const q=window.__inkImportQueue;
  q.begin(1); await window.__inkImportFiles([new File([txt],names[0])],{session:true}); await q.end();
  await new Promise(r=>setTimeout(r,700));
  window.__t16Success={hidden:document.getElementById('importModal').hidden,toast:document.getElementById('toastContainer').innerText};
  const bad=new File(['not an epub'],names[1]);
  q.begin(1); await window.__inkImportFiles([bad],{session:true}); await q.end();
})()`);
let r = await cdp.evaluate(`window.__t16Success`);
assert(r.hidden && /已导入 1 本新书/.test(r.toast), '全部成功后自动回书架并用摘要收尾', r);
r = await cdp.evaluate(`(()=>{
  const m=document.getElementById('importModal'),box=m.querySelector('.modal-import'),p=document.getElementById('importProgress'),list=document.getElementById('importResultList'),acts=document.getElementById('importDoneActions'),buttons=[...acts.querySelectorAll('button')];
  return {open:!m.hidden,state:p.dataset.state,text:document.getElementById('importProgressText').textContent,bounds:box.getBoundingClientRect().toJSON(),vw:innerWidth,vh:innerHeight,listOverflow:list.scrollWidth-list.clientWidth,flex:getComputedStyle(acts).flexDirection,buttons:buttons.map(b=>({w:Math.round(b.getBoundingClientRect().width),h:Math.round(b.getBoundingClientRect().height),right:Math.round(b.getBoundingClientRect().right)}))};
})()`);
assert(r.open && r.state === 'partial' && /失败 1/.test(r.text), '存在失败项时保留结果便于解释', r);
assert(r.bounds.left >= 0 && r.bounds.right <= r.vw + 1 && r.bounds.bottom <= r.vh + 1, '失败结果面板完整落在手机视口内', r);
assert(r.listOverflow <= 0, '长文件名与失败原因不撑出横向滚动', r);
assert(r.flex === 'column' && r.buttons.length === 2 && r.buttons.every(b => b.w >= 300 && b.h >= 48 && b.right <= r.vw), '结果操作纵向铺满且可点', r);
await cdp.evaluate(`document.getElementById('importDoneBtn').click()`);
r = await cdp.evaluate(`document.getElementById('importModal').hidden`);
assert(r, '返回书架按钮关闭结果面板');
assert(cdp.errors.length === 0, '无运行时错误', cdp.errors);
console.log(JSON.stringify({ ok: true, checks }, null, 1));
cdp.close();
