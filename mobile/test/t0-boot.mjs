// 启动冒烟：打开页面，确认后端初始化 / SW 注册 / 首页渲染
import { connectPage, setupPage } from './cdp.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SHOTS = path.join(HERE, 'shots');
fs.mkdirSync(SHOTS, { recursive: true });

const cdp = await connectPage(9445);
await setupPage(cdp, { url: 'http://127.0.0.1:3322/', width: 390, height: 844 });
await cdp.waitFor('window.__inkBackendReady');
await cdp.evaluate('window.__inkBackendReady');
const sw = await cdp.evaluate('(async()=>{ const r = await window.__inkSWReady; return Boolean(r && navigator.serviceWorker.controller); })()');
console.log('SW ready:', sw);
await cdp.waitFor("document.querySelector('#bookGrid') && document.querySelector('#emptyState') && !document.querySelector('#emptyState').hidden", 10000);
const info = await cdp.evaluate(`(async () => {
  const s = await fetch('/api/settings').then(r => r.json());
  const b = await fetch('/api/books').then(r => r.json());
  return {
    theme: s.theme, shelfTheme: s.shelfTheme, books: b.books.length,
    topbarH: document.querySelector('#topbar').getBoundingClientRect().height,
    overflowX: document.documentElement.scrollWidth > window.innerWidth + 1,
    docScrollW: document.documentElement.scrollWidth, innerW: window.innerWidth
  };
})()`);
console.log('info:', JSON.stringify(info));
await cdp.screenshot(path.join(SHOTS, 'm0-shelf-empty.png'));
console.log('consoleLogs:', cdp.consoleLogs.slice(-10));
console.log('errors:', cdp.errors);
cdp.close();
