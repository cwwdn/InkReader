// UI 设计收敛回归：书架减负、单一浮层层级、漫画重复工具栏消除、宽窄屏还原
import { connectPage, setupPage } from './cdp.mjs';
const cdp = await connectPage(9445);
const URL = 'http://127.0.0.1:3322/';
const wait = ms => new Promise(r => setTimeout(r, ms));
async function reload(w = 390, h = 844) {
  await setupPage(cdp, { url: URL, width: w, height: h });
  await cdp.waitFor('window.__inkBackendReady');
  await cdp.evaluate('window.__inkBackendReady');
  await wait(350);
}
const out = {};
await reload();
out.shelf = await cdp.evaluate(`(() => {
  const panel = document.querySelector('.ink-m-overflow-panel');
  const tools = document.querySelector('.ink-m-tool-panel');
  return {
    topbarMain: [...document.querySelectorAll('.topbar-actions > *')].filter(e => getComputedStyle(e).display !== 'none').length,
    searchWidth: Math.round(document.querySelector('#shelfSearch').getBoundingClientRect().width),
    overflowItems: [...panel.querySelectorAll('.icon-btn')].map(b => b.dataset.inkLabel),
    overflowHidden: panel.hidden,
    toolsHidden: tools.hidden,
    toolControls: [...tools.querySelectorAll('select, button[id], .filter-chips')].map(e => e.id || e.className.trim()),
    statusChipsVisible: getComputedStyle(document.querySelector('#statusFilters')).display !== 'none'
  };
})()`);
await cdp.evaluate("document.querySelector('.ink-m-overflow-btn').click()");
out.overflowOpen = await cdp.evaluate(`(() => {
  const p = document.querySelector('.ink-m-overflow-panel');
  return { hidden: p.hidden, labels: [...p.querySelectorAll('.icon-btn')].map(b => getComputedStyle(b, '::after').content) };
})()`);
await cdp.evaluate("document.querySelector('#statsBtn').click()");
out.statsOpen = await cdp.evaluate("!document.querySelector('#statsModal').hidden");
await cdp.evaluate("document.querySelector('#statsModal').hidden = true; document.querySelector('.ink-m-tools-btn').click()");
out.toolsOpen = await cdp.evaluate("!document.querySelector('.ink-m-tool-panel').hidden");

// 漫画：工具栏隐藏、适应方式并入底栏
await cdp.evaluate(`(async () => {
  const r = await fetch('/__sample?name=' + encodeURIComponent('comic-basic-rar4.cbr'));
  const b = await r.blob(); const fd = new FormData();
  fd.append('files', new File([b], 'comic-basic-rar4.cbr'));
  await fetch('/api/books/import', { method: 'POST', body: fd });
})()`);
await reload();
await cdp.evaluate("document.querySelector('#bookGrid .book-card').click()");
await cdp.waitFor("window.inkReader && !document.querySelector('#readerView').hidden", 10000);
await wait(800);
out.comic = await cdp.evaluate(`(() => {
  const fit = document.querySelector('#comicFitSelect');
  return {
    toolbarHidden: getComputedStyle(document.querySelector('.comic-toolbar')).display === 'none',
    fitInProgressRow: fit.parentElement?.classList.contains('imb-progress'),
    fitSize: Math.round(fit.getBoundingClientRect().width) + 'x' + Math.round(fit.getBoundingClientRect().height),
    progressInBar: document.querySelector('#progressTrack').parentElement.id,
    lastBtn: document.querySelector('#inkMBar [data-bar="more"] span:last-child')?.textContent,
    barBtns: [...document.querySelectorAll('#inkMBar .imb-btn')].map(b => b.textContent.trim())
  };
})()`);

// 宽屏还原
await reload(1200, 900);
out.wide = await cdp.evaluate(`(() => ({
  statsParent: document.querySelector('#statsBtn').parentElement.className,
  formatsParent: document.querySelector('#formatFilters').parentElement.className,
  toolbarRightParent: document.querySelector('.toolbar-right').parentElement.className,
  overflow: !!document.querySelector('.ink-m-overflow'),
  toolsBtn: !!document.querySelector('.ink-m-tools-btn'),
  comicToolbar: getComputedStyle(document.querySelector('.comic-toolbar')).display,
  fitParent: document.querySelector('#comicFitSelect').parentElement.className
}))()`);
await reload(390, 844);
out.back = await cdp.evaluate(`(() => ({
  statsParent: document.querySelector('#statsBtn').parentElement.className,
  overflow: !!document.querySelector('.ink-m-overflow'),
  fitParent: document.querySelector('#comicFitSelect').parentElement.className
}))()`);
out.errors = cdp.errors;
console.log(JSON.stringify(out, null, 1));
cdp.close();
