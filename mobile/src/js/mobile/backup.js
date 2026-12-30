// 书库备份导出与恢复：ZIP 结构与桌面版完全一致（db.json + books/<id>/source<ext>、content.json、
// search.json、assets/...），因此桌面版导出的备份可在安卓恢复，安卓导出的备份也可在桌面恢复。
import { zipSync, unzipSync, strToU8, strFromU8 } from './vendor/fflate.js';
import { idbGet, idbPut, idbPutMany, idbGetAll, idbClearAll, STORES } from './idb.js';
import { parseBook } from './parsers/index.js';
import { mimeByName } from './parsers/common.js';
import { extname, basename } from './util.js';

async function blobToBytes(value) {
  if (!value) return null;
  if (value instanceof Uint8Array) return value;
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  if (typeof value.arrayBuffer === 'function') return new Uint8Array(await value.arrayBuffer());
  return null;
}

/** 收集当前书库，生成与桌面版一致的备份 ZIP */
export async function buildBackupZip() {
  const books = (await idbGetAll('books')).map(r => r.value)
    .sort((a, b) => String(b.addedAt || '').localeCompare(String(a.addedAt || '')));
  const settings = (await idbGet('kv', 'settings')) || {};
  const stats = (await idbGet('kv', 'stats')) || { byDay: {}, byBook: {} };

  const entries = {};
  entries['db.json'] = strToU8(JSON.stringify({ books, settings, stats }, null, 2));

  // 资源一次性取出并按书籍分组
  const assetRows = await idbGetAll('assets');
  const assetsByBook = new Map();
  for (const row of assetRows) {
    if (typeof row.key !== 'string') continue;
    const slash = row.key.indexOf('/');
    if (slash <= 0) continue;
    const bookId = row.key.slice(0, slash);
    const name = row.key.slice(slash + 1);
    if (!name) continue;
    if (!assetsByBook.has(bookId)) assetsByBook.set(bookId, []);
    assetsByBook.get(bookId).push({ name, value: row.value });
  }

  for (const book of books) {
    const id = String(book.id);
    const file = await idbGet('files', id);
    const fileBytes = await blobToBytes(file);
    if (fileBytes) {
      const ext = extname(book.fileName || '') || '.bin';
      entries[`books/${id}/source${ext}`] = fileBytes;
    }
    const contents = await idbGet('contents', id);
    if (Array.isArray(contents) && contents.length) {
      entries[`books/${id}/content.json`] = strToU8(JSON.stringify(contents));
    }
    const searches = await idbGet('searches', id);
    if (Array.isArray(searches) && searches.length) {
      entries[`books/${id}/search.json`] = strToU8(JSON.stringify(searches));
    }
    for (const a of assetsByBook.get(id) || []) {
      const bytes = await blobToBytes(a.value);
      if (bytes) entries[`books/${id}/assets/${a.name}`] = bytes;
    }
  }

  return zipSync(entries, { level: 1 });
}

async function snapshotStores() {
  const snap = {};
  for (const store of STORES) {
    snap[store] = (await idbGetAll(store)).map(e => [e.key, e.value]);
  }
  return snap;
}
async function writeSnapshot(snap) {
  await idbClearAll();
  for (const store of STORES) {
    if (snap[store]?.length) await idbPutMany(store, snap[store]);
  }
}

/** 从备份 ZIP 恢复（覆盖当前书库，失败时回滚） */
export async function restoreFromBackupBytes(bytes, defaultSettings = {}) {
  let entries;
  try {
    entries = unzipSync(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes));
  } catch {
    throw new Error('备份文件无法解压，可能已损坏');
  }
  const dbEntry = entries['db.json'];
  if (!dbEntry) throw new Error('备份文件缺少 db.json，可能不是墨阅备份');
  let parsed;
  try { parsed = JSON.parse(strFromU8(dbEntry)); } catch { throw new Error('备份中的 db.json 无法解析'); }
  if (!parsed || !Array.isArray(parsed.books)) throw new Error('备份中的书库数据格式不正确');

  const newBooks = [];
  const newContents = [];
  const newSearches = [];
  const newFiles = [];
  const newAssets = [];

  for (const rawBook of parsed.books) {
    if (!rawBook || typeof rawBook !== 'object' || !rawBook.id) continue;
    const book = { ...rawBook };
    const id = String(book.id);
    book.id = id;
    book.bookmarks = Array.isArray(book.bookmarks) ? book.bookmarks : [];
    book.highlights = Array.isArray(book.highlights) ? book.highlights : [];
    book.tags = Array.isArray(book.tags) ? book.tags : [];

    /* 原始文件：桌面版存为 source<ext> */
    const ext = extname(book.fileName || '') || '.bin';
    let srcKey = `books/${id}/source${ext}`;
    if (!entries[srcKey]) {
      const prefix = `books/${id}/source`;
      srcKey = Object.keys(entries).find(k => k.startsWith(prefix)) || '';
    }
    let fileBlob = null;
    if (srcKey) {
      const data = entries[srcKey];
      const name = book.fileName || `${id}${ext}`;
      fileBlob = new File([data], name, { type: mimeByName(name) });
      newFiles.push([id, fileBlob]);
    }

    /* 章节正文 content.json；缺失时（旧备份）从原始文件重新解析 */
    let contents = null;
    const contentEntry = entries[`books/${id}/content.json`];
    if (contentEntry) {
      try {
        const arr = JSON.parse(strFromU8(contentEntry));
        if (Array.isArray(arr)) contents = arr;
      } catch { contents = null; }
    }
    if (!contents && book.type === 'reflowable' && fileBlob) {
      try {
        const fresh = await parseBook(id, book.fileName || basename(srcKey), new Uint8Array(await fileBlob.arrayBuffer()));
        if (fresh.type === 'reflowable') {
          contents = fresh.contents || [];
          for (const a of fresh.assets || []) newAssets.push([`${id}/${a.name}`, a.blob]);
        }
      } catch { contents = []; }
    }
    if (Array.isArray(contents)) newContents.push([id, contents]);

    /* PDF 文本索引 search.json；缺失时重新解析 */
    let searchAdded = false;
    const searchEntry = entries[`books/${id}/search.json`];
    if (searchEntry) {
      try {
        const arr = JSON.parse(strFromU8(searchEntry));
        if (Array.isArray(arr)) { newSearches.push([id, arr]); searchAdded = true; }
      } catch { /* ignore */ }
    }
    if (!searchAdded && book.type === 'pdf' && fileBlob) {
      try {
        const fresh = await parseBook(id, book.fileName || 'book.pdf', new Uint8Array(await fileBlob.arrayBuffer()));
        if (Array.isArray(fresh.pageTexts)) newSearches.push([id, fresh.pageTexts]);
      } catch { /* ignore */ }
    }

    /* 资源目录 books/<id>/assets/** */
    const assetPrefix = `books/${id}/assets/`;
    for (const key of Object.keys(entries)) {
      if (!key.startsWith(assetPrefix)) continue;
      const name = key.slice(assetPrefix.length);
      if (!name) continue;
      const data = entries[key];
      newAssets.push([`${id}/${name}`, new Blob([data], { type: mimeByName(name) })]);
    }

    newBooks.push([id, book]);
  }

  const settings = { ...(defaultSettings || {}), ...(parsed.settings || {}) };
  const stats = {
    byDay: { ...(parsed.stats?.byDay || {}) },
    byBook: { ...(parsed.stats?.byBook || {}) }
  };

  const snap = await snapshotStores();
  try {
    await idbClearAll();
    await idbPutMany('books', newBooks);
    await idbPutMany('contents', newContents);
    await idbPutMany('searches', newSearches);
    await idbPutMany('files', newFiles);
    await idbPutMany('assets', newAssets);
    await idbPut('kv', 'settings', settings);
    await idbPut('kv', 'stats', stats);
    // 恢复会清空 kv：重新写入“手机默认视图”迁移标记，保留备份里用户自己的阅读方式
    await idbPut('kv', 'mobileUiDefaults', { version: 1, appliedAt: new Date().toISOString() });
  } catch (err) {
    try { await writeSnapshot(snap); } catch { /* ignore rollback failure */ }
    throw err;
  }
  return { books: newBooks.length, settings: Object.keys(settings).length };
}
