// IndexedDB 存储层：安卓版完全在浏览器/WebView 内持久化书库
// 数据库结构（与桌面版数据目录对应）：
//   kv        设置 settings / stats
//   books     书籍元数据（含章节、标注、书签、进度）
//   contents  书籍各 spine 的章节正文（html/css）
//   searches  PDF 页面文本索引
//   assets    封面、章节图片、漫画页等二进制资源，key = `${bookId}/${name}`
//   files     原始电子书文件（PDF 渲染 / 导出用），key = bookId
const DB_NAME = 'inkreader';
const DB_VERSION = 1;
export const STORES = ['kv', 'books', 'contents', 'searches', 'assets', 'files'];

let dbPromise = null;

export function openDb() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      for (const name of STORES) {
        if (!db.objectStoreNames.contains(name)) db.createObjectStore(name);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('无法打开本地数据库'));
  });
  return dbPromise;
}

function txDone(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('本地数据库写入失败'));
    tx.onabort = () => reject(tx.error || new Error('本地数据库事务中止'));
  });
}

export async function idbGet(store, key) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const req = db.transaction(store, 'readonly').objectStore(store).get(key);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function idbPut(store, key, value) {
  const db = await openDb();
  const tx = db.transaction(store, 'readwrite');
  tx.objectStore(store).put(value, key);
  await txDone(tx);
  return value;
}

export async function idbPutMany(store, entries) {
  if (!entries.length) return;
  const db = await openDb();
  const tx = db.transaction(store, 'readwrite');
  const os = tx.objectStore(store);
  for (const [key, value] of entries) os.put(value, key);
  await txDone(tx);
}

export async function idbDel(store, key) {
  const db = await openDb();
  const tx = db.transaction(store, 'readwrite');
  tx.objectStore(store).delete(key);
  await txDone(tx);
}

export async function idbDelMany(store, keys) {
  if (!keys.length) return;
  const db = await openDb();
  const tx = db.transaction(store, 'readwrite');
  const os = tx.objectStore(store);
  for (const key of keys) os.delete(key);
  await txDone(tx);
}

export async function idbKeys(store) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const req = db.transaction(store, 'readonly').objectStore(store).getAllKeys();
    req.onsuccess = () => resolve(req.result || []);
    req.onerror = () => reject(req.error);
  });
}

export async function idbGetAll(store) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const out = [];
    const tx = db.transaction(store, 'readonly');
    const req = tx.objectStore(store).openCursor();
    req.onsuccess = () => {
      const cur = req.result;
      if (!cur) { resolve(out); return; }
      out.push({ key: cur.key, value: cur.value });
      cur.continue();
    };
    req.onerror = () => reject(req.error);
  });
}

export async function idbDeletePrefix(store, prefix) {
  const keys = await idbKeys(store);
  const hit = keys.filter(k => typeof k === 'string' && k.startsWith(prefix));
  if (hit.length) await idbDelMany(store, hit);
  return hit.length;
}

export async function idbClearAll() {
  const db = await openDb();
  const tx = db.transaction(STORES, 'readwrite');
  for (const name of STORES) tx.objectStore(name).clear();
  await txDone(tx);
}
