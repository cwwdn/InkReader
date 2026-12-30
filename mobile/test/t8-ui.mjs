// 手机交互重设计回归：
// 1) 顶部只留返回 + 书名，底部大按钮操作栏与进度条就位；
// 2) 版式面板中大按钮 / 滑杆可真实调节字号并持久化；
// 3) 主题、字体、阅读方式等镜像控件与桌面端一致；
// 4) 正中间轻点可隐藏/显示工具栏，底部按钮可打开目录与设置。
import { connectPage, setupPage } from './cdp.mjs';

const cdp = await connectPage(9445);
const URL = 'http://127.0.0.1:3322/';
const wait = (ms) => new Promise(r => setTimeout(r, ms));

async function wipeDb() {
  await cdp.evaluate(`(async () => {
    try { localStorage.clear(); } catch {}
    const dbs = (indexedDB.databases ? await indexedDB.databases() : [{ name: 'inkreader' }]);
    for (const d of dbs) {
      if (!d || !d.name) continue;
      await new Promise((res) => { const r = indexedDB.deleteDatabase(d.name); r.onsuccess = r.onerror = r.onblocked = () => res(); });
    }
  })()`);
}
async function reload() {
  await setupPage(cdp, { url: URL, width: 390, height: 844, dpr: 2 });
  await cdp.waitFor('window.__inkBackendReady');
  await cdp.evaluate('window.__inkBackendReady');
}
async function importSample(name) {
  return cdp.evaluate(`(async () => {
    const r = await fetch('/__sample?name=' + encodeURIComponent(${JSON.stringify(name)}));
    const b = await r.blob();
    const fd = new FormData();
    fd.append('files', new File([b], ${JSON.stringify(name)}, { type: 'application/octet-stream' }));
    const res = await fetch('/api/books/import', { method: 'POST', body: fd }).then(r => r.json());
    return res.results && res.results[0] && res.results[0].book ? res.results[0].book.id : null;
  })()`);
}
const settings = () => cdp.evaluate(`fetch('/api/settings').then(r => r.json())`);
const sheetState = () => cdp.evaluate(`(() => {
  const s = document.getElementById('inkMSheet');
  return {
    hidden: s.hidden,
    fontVal: document.getElementById('inkMFontVal').textContent,
    fontRange: document.getElementById('inkMFontRange').value,
    desktopRange: document.getElementById('fontSizeRange').value,
    sample: getComputedStyle(document.getElementById('inkMSample')).fontSize,
    cssFont: getComputedStyle(document.getElementById('chapterContent')).fontSize
  };
})()`);
async function touchDrag(x1, x2, y, steps = 10) {
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: x1, y, id: 1 }] });
  for (let i = 1; i <= steps; i++) {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x1 + (x2 - x1) * i / steps, y, id: 1 }] });
    await wait(18);
  }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await wait(400);
}

const out = {};
await reload();
await wipeDb();
await reload();
const bookId = await importSample('旧书店的下午.epub');
out.imported = !!bookId;
await reload();
await cdp.waitFor("document.querySelectorAll('#bookGrid .book-card').length >= 1", 10000);
await cdp.evaluate("document.querySelector('#bookGrid .book-card').click()");
await cdp.waitFor("window.inkReader && !document.querySelector('#readerView').hidden", 10000);
await cdp.evaluate('window.inkReader.loadChapter(1, {})');
await cdp.waitFor("document.querySelector('#chapterContent').textContent.trim().length > 30", 15000);
await wait(800);

/* 1) 新版 chrome 布局 */
out.chrome = await cdp.evaluate(`(() => {
  const box = (sel) => { const e = document.querySelector(sel); if (!e) return null; const r = e.getBoundingClientRect(); return { w: Math.round(r.width), h: Math.round(r.height), y: Math.round(r.y), disp: getComputedStyle(e).display }; };
  return {
    topbar: box('.topbar'), toolbar: box('.reader-toolbar'), bar: box('#inkMBar'),
    statusbar: box('.reader-statusbar'), chapternav: box('.chapter-nav'),
    title: document.querySelector('.ink-m-title-name').textContent,
    buttons: [...document.querySelectorAll('#inkMBar [data-bar]')].map(b => ({ act: b.dataset.bar, w: Math.round(b.getBoundingClientRect().width), h: Math.round(b.getBoundingClientRect().height) })),
    trackParent: document.getElementById('progressTrack').parentElement.id,
    pos: document.getElementById('inkMPos').textContent,
    pct: document.getElementById('inkMPct').textContent,
    viewMode: (window.inkReader.settings.viewMode)
  };
})()`);

/* 2) 版式面板 + 字号调节 */
await cdp.evaluate("document.querySelector('#inkMBar [data-bar=\"style\"]').click()");
await wait(250);
out.sheetOpen = await sheetState();
const before = (await settings()).fontSize;

await cdp.evaluate("document.querySelector('#inkMSheet [data-act=\"fontUp\"]').click()");
await wait(350);
out.fontUp = { ...(await sheetState()), api: (await settings()).fontSize, delta: (await settings()).fontSize - before };

// 触摸拖动大号滑杆（touch-action: none）
const sr = await cdp.evaluate(`(() => { const r = document.getElementById('inkMFontRange').getBoundingClientRect(); return { x: r.x, y: r.y + r.height / 2, w: r.width }; })()`);
await touchDrag(sr.x + sr.w * 0.15, sr.x + sr.w * 0.85, sr.y);
out.sliderDrag = { ...(await sheetState()), api: (await settings()).fontSize };

await cdp.evaluate("document.querySelector('#inkMSheet [data-act=\"fontDown\"]').click()");
await wait(300);
out.fontDown = { ...(await sheetState()), api: (await settings()).fontSize };

/* 3) 主题 / 字体 / 阅读方式镜像 */
await cdp.evaluate("document.querySelector('#inkMSheet .ims-theme[data-theme=\"dark\"]').click()");
await wait(250);
out.theme = await cdp.evaluate(`(() => ({ attr: document.documentElement.dataset.theme, apiTheme: null, active: document.querySelector('#inkMSheet .ims-theme.active')?.dataset.theme }))()`);
out.theme.apiTheme = (await settings()).theme;
await cdp.evaluate("document.querySelector('#inkMSheet .ims-seg[data-mirror=\"fontFamilyOptions\"] button[data-val=\"sans\"]').click()");
await wait(250);
out.fontFamily = (await settings()).fontFamily;
await cdp.evaluate("document.querySelector('#inkMSheet .ims-seg[data-mirror=\"viewModeOptions\"] button[data-val=\"scroll\"]').click()");
await wait(400);
out.viewMode = (await settings()).viewMode;
await cdp.evaluate("document.querySelector('#inkMSheet .ims-seg[data-mirror=\"viewModeOptions\"] button[data-val=\"paginated\"]').click()");
await wait(500);
out.viewModeBack = (await settings()).viewMode;
out.lineHeight = await cdp.evaluate(`(() => { const s = document.getElementById('inkMLineRange'); s.value = '2.2'; s.dispatchEvent(new Event('input', { bubbles: true })); return { mirror: document.getElementById('lineHeightRange').value, label: document.getElementById('inkMLineVal').textContent }; })()`);
await wait(250);
out.lineHeightApi = (await settings()).lineHeight;
await cdp.screenshot('test/shots/m8-sheet.png');

/* 4) 关闭面板 + 正中间轻点隐藏/显示工具栏 + 底栏按钮 */
await cdp.evaluate("document.querySelector('#inkMSheet .ims-done').click()");
await wait(200);
out.sheetClosed = (await sheetState()).hidden;
const vr = await cdp.evaluate(`(() => { const r = document.querySelector('#chapterViewport').getBoundingClientRect(); return { cx: r.left + r.width / 2, cy: r.top + r.height / 2 }; })()`);
await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: vr.cx, y: vr.cy, id: 1 }] });
await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
await wait(350);
out.chromeHidden = await cdp.evaluate(`(() => ({ cls: document.documentElement.classList.contains('ink-chrome-hidden'), bar: getComputedStyle(document.getElementById('inkMBar')).display, pill: getComputedStyle(document.getElementById('inkMShow')).display }))()`);
await cdp.evaluate("document.getElementById('inkMShow').click()");
await wait(200);
out.chromeShown = await cdp.evaluate(`document.documentElement.classList.contains('ink-chrome-hidden')`);
await cdp.evaluate("document.querySelector('#inkMBar [data-bar=\"toc\"]').click()");
await wait(300);
out.tocDrawer = await cdp.evaluate(`({ hidden: document.getElementById('sideDrawer').hidden, tab: document.getElementById('sideDrawer').dataset.activeTab })`);
await cdp.evaluate("document.querySelector('#inkMBar [data-bar=\"bookmark\"]').click()");
await wait(300);
out.bookmarkDrawer = await cdp.evaluate(`({ hidden: document.getElementById('sideDrawer').hidden, tab: document.getElementById('sideDrawer').dataset.activeTab })`);
await cdp.evaluate("document.querySelector('#inkMBar [data-bar=\"more\"]').click()");
await wait(300);
out.settingsDrawer = await cdp.evaluate(`({ hidden: document.getElementById('settingsDrawer').hidden })`);
await cdp.screenshot('test/shots/m8-reader.png');

/* 5) 重新打开书后字号仍生效 */
await cdp.evaluate("document.getElementById('doneSettingsBtn').click()");
await reload();
await cdp.evaluate("document.querySelector('#bookGrid .book-card').click()");
await cdp.waitFor("window.inkReader && !document.querySelector('#readerView').hidden", 10000);
await wait(600);
out.persist = { api: (await settings()).fontSize, css: await cdp.evaluate(`getComputedStyle(document.getElementById('chapterContent')).fontSize`) };
await cdp.evaluate("document.querySelector('#inkMBar [data-bar=\"style\"]').click()");
await wait(250);
out.persist.sheetLabel = (await sheetState()).fontVal;
await cdp.evaluate("document.querySelector('#inkMSheet .ims-done').click()");

out.errors = cdp.errors;
console.log(JSON.stringify(out, null, 1));
cdp.close();
