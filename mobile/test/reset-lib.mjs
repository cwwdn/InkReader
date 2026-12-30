// 清空测试书库（保留设置与 Service Worker），便于 t0 等依赖空书库的用例复跑
import { connectPage, setupPage } from './cdp.mjs';

const cdp = await connectPage(9445);
await setupPage(cdp, { url: 'http://127.0.0.1:3322/', width: 390, height: 844 });
await cdp.waitFor('window.__inkBackendReady');
await cdp.evaluate('window.__inkBackendReady');
const n = await cdp.evaluate(`(async () => {
  const list = (await fetch('/api/books').then(r => r.json())).books;
  for (const b of list) await fetch('/api/books/' + b.id, { method: 'DELETE' });
  return list.length;
})()`);
console.log('cleared books:', n);
cdp.close();
