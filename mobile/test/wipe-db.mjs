// 清空测试浏览器里的墨阅本地数据（IndexedDB 全部对象仓库），模拟全新安装
import { connectPage, setupPage } from './cdp.mjs';

const cdp = await connectPage(9445);
await setupPage(cdp, { url: 'http://127.0.0.1:3322/', width: 390, height: 844 });
await new Promise(r => setTimeout(r, 500));
const res = await cdp.evaluate(`(async () => {
  try { localStorage.clear(); } catch {}
  return await new Promise((resolve, reject) => {
    const req = indexedDB.open('inkreader');
    req.onerror = () => reject(req.error);
    req.onsuccess = () => {
      const db = req.result;
      const names = [...db.objectStoreNames];
      if (!names.length) { db.close(); resolve({ cleared: [] }); return; }
      const tx = db.transaction(names, 'readwrite');
      for (const n of names) tx.objectStore(n).clear();
      tx.oncomplete = () => { db.close(); resolve({ cleared: names }); };
      tx.onerror = () => reject(tx.error);
    };
  });
})()`);
console.log('wiped:', JSON.stringify(res));
cdp.close();
