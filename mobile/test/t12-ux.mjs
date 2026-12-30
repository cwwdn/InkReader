// UX 审查回归：多尺寸溢出、书卡徽章/操作按钮冲突、长书名截断、空状态文案、
// 浮层互斥与返回键分级、toast 不拦截点击
import { connectPage, setupPage } from './cdp.mjs';

const cdp = await connectPage(9445);
const URL = 'http://127.0.0.1:3322/';
const wait = ms => new Promise(r => setTimeout(r, ms));
const checks = [];
const assert = (cond, name, extra = {}) => {
  checks.push({ name, pass: Boolean(cond), ...extra });
  if (!cond) throw new Error('FAIL: ' + name + ' ' + JSON.stringify(extra));
};
async function reload(w = 390, h = 844) {
  await setupPage(cdp, { url: URL, width: w, height: h });
  await cdp.waitFor('window.__inkBackendReady');
  await cdp.evaluate('window.__inkBackendReady');
  await wait(320);
}
async function tap(sel) {
  const p = await cdp.evaluate(`(() => { const e=document.querySelector(${JSON.stringify(sel)}); if(!e) return null; const r=e.getBoundingClientRect(); return {x:r.left+r.width/2,y:r.top+r.height/2,w:Math.round(r.width),h:Math.round(r.height)}; })()`);
  if (!p || p.w < 1 || p.h < 1) return { error: 'not visible ' + sel };
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: p.x, y: p.y, id: 1 }] });
  await wait(40);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await wait(350);
  return p;
}
const vis = `s => { const e=document.querySelector(s); if(!e) return false; const c=getComputedStyle(e); return c.display!=='none'&&c.visibility!=='hidden'&&!e.hidden; }`;
const state = () => cdp.evaluate(`(() => { const vis=${vis}; return {
  shelf:vis('#shelfView'), reader:vis('#readerView'), drawer:vis('#sideDrawer'), settings:vis('#settingsDrawer'),
  sheet:vis('#inkMSheet'), importModal:vis('#importModal'), menu:vis('.book-menu'),
  chromeHidden:document.documentElement.classList.contains('ink-chrome-hidden'), chromeHiddenClass:document.documentElement.className
}; })()`);

// 数据：确保至少 3 本书
await reload();
await cdp.evaluate(`(async () => {
  for (const name of ['旧书店的下午.epub','山间来信_GBK.txt','海岸线_漫画样书.cbz']) {
    const b = await fetch('/__sample?name='+encodeURIComponent(name)).then(r=>r.blob());
    const fd = new FormData(); fd.append('files', new File([b], name));
    await fetch('/api/books/import', { method:'POST', body: fd });
  }
})()`);

// 1) 多尺寸：无水平溢出、无越界浮层
for (const w of [320, 360, 390, 412, 768, 1200]) {
  await reload(w);
  const r = await cdp.evaluate(`(() => {
    const vw=innerWidth; const off=[];
    document.querySelectorAll('body *').forEach(e=>{ const c=getComputedStyle(e); if(c.display==='none'||c.visibility==='hidden'||e.hidden)return;
      const b=e.getBoundingClientRect(); if(b.width<1||b.height<1)return;
      if(b.left<-1||b.right>vw+1) off.push(e.id||(e.className||'').toString().slice(0,30)); });
    return { overflow: document.documentElement.scrollWidth - vw, off: off.slice(0,5) };
  })()`);
  assert(r.overflow <= 0 && r.off.length === 0, `w${w} 无水平溢出/越界元素`, r);
}

// 2) 书卡：格式徽章与「⋯」不重叠，操作按钮 >= 36px
await reload(320);
const card = await cdp.evaluate(`(() => {
  const rc = s => { const e=document.querySelector(s); if(!e)return null; const r=e.getBoundingClientRect(); return {x:Math.round(r.x),y:Math.round(r.y),w:Math.round(r.width),h:Math.round(r.height)}; };
  const badge=rc('.book-card .format-badge'), more=rc('.book-card .card-action');
  const overlap = badge&&more&&!(badge.x+badge.w<=more.x||more.x+more.w<=badge.x||badge.y+badge.h<=more.y||more.y+more.h<=badge.y);
  return { badge, more, overlap, chip:rc('.filter-chips .chip'), tools:rc('.ink-m-tools-btn') };
})()`);
assert(card.badge && card.more && !card.overlap, '书卡格式徽章与更多操作不重叠', card);
assert(card.more.w >= 36 && card.more.h >= 36, '书卡更多操作达到可点尺寸', card.more);
assert(card.chip.h >= 32 && card.tools.h >= 38, '筛选 chips 与折叠按钮触控高度', { chip: card.chip, tools: card.tools });

// 3) 长书名「继续阅读」：不撑破容器 + 省略号
const cont = await cdp.evaluate(`(() => {
  const b=document.getElementById('continueBtn');
  b.hidden=false; b.textContent='继续阅读《这是一个非常非常长的书名用来测试窄屏下的截断和排版是否依然清晰可读》';
  const r=b.getBoundingClientRect();
  return { right:Math.round(r.right), vw:innerWidth, ellipsis:getComputedStyle(b).textOverflow, scrollW:document.documentElement.scrollWidth };
})()`);
assert(cont.right <= cont.vw + 1 && cont.ellipsis === 'ellipsis' && cont.scrollW <= cont.vw, '长书名继续阅读按钮截断不溢出', cont);

// 4) 书卡菜单真实触摸 + 阅读链路
await reload();
const menuTap = await tap('.book-card .card-action');
let s = await state();
assert(!menuTap.error && s.menu, '真实触摸打开书卡更多菜单', { menuTap, s });
await cdp.screenshot('D:/阅读器/mobile/test/shots/m12-card-menu.png');
await cdp.evaluate("document.querySelector('.book-menu')?.remove()");
await tap('#bookGrid .book-card');
await cdp.waitFor("window.inkReader && !document.querySelector('#readerView').hidden", 10000);
await wait(500);
assert((await state()).reader, '进入阅读器');
await tap('#inkMBar [data-bar="toc"]');
assert((await state()).drawer, '底栏目录打开全屏页');
await tap('.ink-m-page-head .ink-m-back');
assert(!(await state()).drawer, '全屏页自带返回可关闭');
await tap('#inkMBar [data-bar="more"]');
await cdp.waitFor("!document.getElementById('inkMSheet').hidden && document.getElementById('inkMSheet').dataset.mode==='more'");
assert((await state()).sheet, '底栏更多打开统一动作面板');
await cdp.evaluate("document.querySelector('#inkMSheet .ims-done').click()");
await cdp.evaluate("window.inkReader?.toggleSettings?.(true)");
assert((await state()).settings, '高级设置仍可打开全屏页');
await cdp.evaluate("window.inkReader?.toggleSettings?.(true); document.getElementById('tocBtn')?.click()");
s = await state();
assert(s.drawer && !s.settings, '设置与目录互斥，不会双层叠加', s);
await cdp.evaluate("window.inkReader?.closeDrawer?.()");
await tap('#inkMBar [data-bar="style"]');
assert((await state()).sheet, '版式面板打开');
await cdp.evaluate("window.__inkAndroidBack()");
assert(!(await state()).sheet, '系统返回键关闭版式面板');

// 5) 导入弹窗返回键 + toast 不拦截
await cdp.evaluate("document.getElementById('backToShelfBtn').click()");
await wait(400);
await tap('#importBtn');
assert((await state()).importModal, '导入弹窗打开');
await cdp.evaluate("window.__inkAndroidBack()");
assert(!(await state()).importModal, '系统返回键关闭导入弹窗');
const toast = await cdp.evaluate(`(() => {
  const c=document.getElementById('toastContainer');
  return { pe:getComputedStyle(c).pointerEvents };
})()`);
assert(toast.pe === 'none', 'toast 容器不拦截底部面板点击', toast);

// 6) 空状态文案（手机）与宽屏还原
await cdp.evaluate(`(async()=>{const l=(await fetch('/api/books').then(r=>r.json())).books;for(const b of l)await fetch('/api/books/'+b.id,{method:'DELETE'});})()`);
await reload();
const mobileCopy = await cdp.evaluate("document.querySelector('#emptyState p').textContent");
assert(mobileCopy.includes('选择文件导入') && !mobileCopy.includes('拖放'), '窄屏空状态文案无桌面拖放说法', { mobileCopy });
await reload(1200, 900);
const wideCopy = await cdp.evaluate("document.querySelector('#emptyState p').textContent");
assert(wideCopy.includes('拖放'), '宽屏还原桌面空状态文案', { wideCopy });

console.log(JSON.stringify({ ok: true, checks: checks.length, failed: checks.filter(c => !c.pass), errors: cdp.errors }, null, 1));
cdp.close();
