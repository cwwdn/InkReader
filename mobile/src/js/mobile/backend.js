// 安卓版浏览器端「本地后端」：在页面内实现与桌面版 /api/* 对齐的全部接口，
// 数据持久化在 IndexedDB（见 idb.js），图片/PDF/音频等子资源由 Service Worker 提供。
import {
  idbGet, idbPut, idbPutMany, idbDel, idbDelMany, idbKeys, idbGetAll, idbDeletePrefix
} from './idb.js';
import { parseBook, SUPPORTED_EXTENSIONS, isSupported } from './parsers/index.js';
import { lookup as lookupDict } from './dict.js';
import {
  newId, safeFileName, stripTags, normalizeMetadata, makeFallbackCover,
  normalizeTags, normalizeQuote, normalizeHighlightAnchor, makeHighlightItem, extname, HttpError,
  bytesToBase64, base64ToBytes
} from './util.js';
import { mimeByName } from './parsers/common.js';
import { buildBackupZip, restoreFromBackupBytes } from './backup.js';
import { getNative, nativeWriteTemp, nativeReadTemp, nativeDeleteTemp } from './native.js';

const PKG_VERSION = '1.0.0';
const READ_STATUS = ['unread', 'reading', 'finished'];
const HL_COLORS = ['yellow', 'green', 'pink', 'blue', 'purple', 'orange'];
const HL_STYLES = ['highlight', 'underline', 'wavy', 'strike'];

const DEFAULT_SETTINGS = {
  theme: 'light',
  customBg: '',
  pageEffect: 'flip',
  pdfTrim: false,
  pdfFlow: 'single',
  comicFlow: 'single',
  webdavAuto: false,
  customFontName: '',
  fontSize: 18,
  lineHeight: 1.85,
  fontFamily: 'serif',
  contentWidth: 760,
  paragraphSpacing: 0.9,
  // 手机屏幕窄而长：默认按屏分页（一屏一页、左右滑动翻页），而不是桌面端的连续滚动
  viewMode: 'paginated',
  pageMode: 'spread',
  coverSingle: true,
  comicDirection: 'ltr',
  indent: true,
  pageMargin: 28,
  brightness: 100,
  autoScrollSpeed: 28,
  showStatusBar: true,
  ttsRate: 1,
  themeAuto: 'off',
  themeDay: 'light',
  themeNight: 'dark',
  shelfTheme: 'wood',
  shortcuts: {},
  closeToTray: false,
  updateUrl: '',
  webdavUrl: '',
  webdavUser: '',
  webdavPass: ''
};

let initPromise = null;
export function initBackend() {
  if (initPromise) return initPromise;
  initPromise = (async () => {
    let settings = await idbGet('kv', 'settings');
    if (!settings) {
      settings = { ...DEFAULT_SETTINGS };
      await idbPut('kv', 'settings', settings);
    }
    // 旧版本（及从桌面备份恢复的“上下滚动”）一次性迁移为手机默认的按屏分页；
    // 只迁移一次，之后用户在设置里主动切回“上下滚动”会被保留
    const uiDefaults = await idbGet('kv', 'mobileUiDefaults');
    if (!uiDefaults || uiDefaults.version !== 1) {
      if (!settings.viewMode || settings.viewMode === 'scroll') {
        settings = { ...settings, viewMode: 'paginated' };
        await idbPut('kv', 'settings', settings);
      }
      await idbPut('kv', 'mobileUiDefaults', { version: 1, appliedAt: new Date().toISOString() });
    }
    let stats = await idbGet('kv', 'stats');
    if (!stats || typeof stats !== 'object') {
      stats = { byDay: {}, byBook: {} };
      await idbPut('kv', 'stats', stats);
    }
  })();
  return initPromise;
}

/* ---------------- 响应与请求工具 ---------------- */
function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8' }
  });
}
function fail(status, message) {
  return json({ error: message }, status);
}
function blobResponse(blob, mime) {
  return new Response(blob, {
    status: 200,
    headers: {
      'Content-Type': mime || blob.type || 'application/octet-stream',
      'Content-Length': String(blob.size),
      'Cache-Control': 'no-store'
    }
  });
}

function parseBody(body) {
  if (body === undefined || body === null) return {};
  if (typeof body === 'string') {
    try { return JSON.parse(body); } catch { return {}; }
  }
  if (typeof FormData !== 'undefined' && body instanceof FormData) return body;
  if (typeof body === 'object') return body;
  return {};
}
function isFormData(body) {
  return typeof FormData !== 'undefined' && body instanceof FormData;
}

async function allBooks() {
  const rows = await idbGetAll('books');
  const list = rows.map(r => r.value);
  list.sort((a, b) => String(b.addedAt || '').localeCompare(String(a.addedAt || '')));
  return list;
}
async function getBook(id) {
  return idbGet('books', id);
}
async function saveBook(book) {
  await idbPut('books', book.id, book);
  void maybeAutoSnapshot();
}
let lastAutoSnapshotAt = 0;
let autoSnapshotBusy = false;
async function createAutoSnapshot() {
  if (autoSnapshotBusy) return null;
  autoSnapshotBusy = true;
  try {
    const [books, settings, stats, old] = await Promise.all([allBooks(), idbGet('kv', 'settings'), idbGet('kv', 'stats'), idbGet('kv', 'autoSnapshots')]);
    const snap = { id: String(Date.now()), at: new Date().toISOString(), books, settings: settings || {}, stats: stats || { byDay: {}, byBook: {} } };
    const list = [snap, ...(Array.isArray(old) ? old : [])].slice(0, 8);
    await idbPut('kv', 'autoSnapshots', list);
    lastAutoSnapshotAt = Date.now();
    return snap;
  } finally { autoSnapshotBusy = false; }
}
async function maybeAutoSnapshot() {
  if (autoSnapshotBusy || Date.now() - lastAutoSnapshotAt < 5 * 60 * 1000) return;
  await createAutoSnapshot().catch(() => {});
}
async function listAutoSnapshots() {
  const list = await idbGet('kv', 'autoSnapshots');
  return (Array.isArray(list) ? list : []).map(s => ({ id: s.id, time: s.at, count: s.books?.length || 0 }));
}
async function restoreAutoSnapshot(id) {
  const list = await idbGet('kv', 'autoSnapshots');
  const snap = (Array.isArray(list) ? list : []).find(s => s.id === String(id));
  if (!snap) throw new HttpError(404, '自动快照不存在');
  const current = new Map((await allBooks()).map(b => [b.id, b]));
  const rows = (snap.books || []).filter(b => current.has(b.id));
  await idbPutMany('books', rows.map(b => [b.id, b]));
  if (snap.settings) await idbPut('kv', 'settings', snap.settings);
  if (snap.stats) await idbPut('kv', 'stats', snap.stats);
  return { ok: true, books: rows.length, skipped: (snap.books || []).length - rows.length };
}
function bookSummary(b) {
  const readingStatus = b.readingStatus || (b.progress >= 0.995 ? 'finished' : b.progress > 0 ? 'reading' : 'unread');
  return {
    ...b,
    readingStatus,
    tags: b.tags || [],
    chapters: undefined,
    pages: undefined,
    cover: `/api/books/${b.id}/cover?v=${b.coverFile || ''}`,
    bookmarkCount: b.bookmarks?.length || 0,
    highlightCount: b.highlights?.length || 0
  };
}
function formatOf(fileName) {
  const lower = String(fileName || '').toLowerCase();
  if (lower.endsWith('.fb2.zip')) return 'FB2';
  const ext = extname(lower);
  return ext ? ext.replace('.', '').toUpperCase() : 'BOOK';
}

/* ---------------- 导入 ---------------- */
// 解析/写入中途失败时清掉该 id 已落库的碎片，避免留下没有书记录的孤儿资源
async function cleanupImport(id) {
  try {
    await idbDeletePrefix('assets', `${id}/`);
    await Promise.all(['contents', 'searches', 'files', 'books'].map(s => idbDel(s, id)));
  } catch { /* 清理失败不影响返回错误 */ }
}

async function importOneFile(file) {
  const rawName = safeFileName(file.name || '未命名');
  if (!rawName) throw new HttpError(400, '文件名无效');
  if (!isSupported(rawName)) throw new HttpError(400, `不支持的格式：${extname(rawName) || rawName}`);
  const fileName = rawName;
  const fileSize = Number(file.size) || 0;

  const bytes = new Uint8Array(await file.arrayBuffer());
  // 按内容哈希查重：同一本书改文件名后再次导入也能识别。
  let fileHash = '';
  try {
    const digest = await crypto.subtle.digest('SHA-256', bytes);
    fileHash = [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, '0')).join('');
  } catch { /* 老 WebView 无 SubtleCrypto 时退回同名同大小 */ }
  const books = await allBooks();
  const existing = books.find(b => fileHash ? b.fileHash === fileHash : b.fileName === fileName && Number(b.fileSize) === fileSize);
  if (existing) return { book: existing, skipped: true };
  const id = newId();
  let parsed;
  try {
    parsed = await parseBook(id, fileName, bytes);
  } catch (err) {
    await cleanupImport(id);
    throw new HttpError(400, err?.message || '解析失败');
  }

  // 资源（封面/图片/漫画页）
  try {
    const assetEntries = (parsed.assets || []).map(a => [`${id}/${a.name}`, a.blob]);
    if (assetEntries.length) await idbPutMany('assets', assetEntries);

    // 章节内容 / PDF 搜索索引
    if (parsed.type === 'reflowable') {
      await idbPut('contents', id, parsed.contents || []);
    } else if (parsed.type === 'pdf' && parsed.pageTexts?.length) {
      await idbPut('searches', id, parsed.pageTexts);
    } else if (parsed.type === 'pdf') {
      await idbPut('searches', id, []);
    }

    // 原始文件（PDF 渲染、导出用）
    await idbPut('files', id, file);

    const firstChapter = parsed.chapters[0];
    const book = {
      id,
      ...parsed.meta,
      format: formatOf(fileName),
      type: parsed.type,
      fileName,
      fileSize,
      fileHash,
      coverFile: parsed.coverFile || null,
      chapters: parsed.chapters,
      chapterCount: parsed.chapters.length,
      pageCount: parsed.pageCount || null,
      pages: parsed.pages || null,
      addedAt: new Date().toISOString(),
      lastReadAt: null,
      progress: 0,
      position: {
        chapterIndex: 0,
        spineIndex: firstChapter?.spineIndex ?? 0,
        scrollRatio: 0,
        page: 1,
        zoom: 1.2
      },
      bookmarks: [],
      highlights: [],
      tags: [],
      readingStatus: 'unread'
    };
    await saveBook(book);
    return { book, skipped: false };
  } catch (err) {
    await cleanupImport(id);
    throw new HttpError(400, `写入书库失败：${err?.message || err}`);
  }
}

/* ---------------- 各接口实现 ---------------- */
async function listBooks() {
  const books = await allBooks();
  return json({ books: books.map(bookSummary) });
}

async function importFilesFromForm(body) {
  if (!isFormData(body)) throw new HttpError(400, '请选择要导入的文件');
  const files = body.getAll('files').filter(f => f && typeof f === 'object' && typeof f.arrayBuffer === 'function');
  if (!files.length) throw new HttpError(400, '请选择要导入的文件');
  const results = [];
  for (const file of files) {
    const displayName = file.name || '未命名';
    try {
      const r = await importOneFile(file);
      results.push({ fileName: displayName, ...r });
    } catch (err) {
      results.push({ fileName: displayName, error: err?.message || '导入失败' });
    }
  }
  return json({ results });
}

async function getBookDetail(id) {
  const book = await getBook(id);
  if (!book) throw new HttpError(404, '书籍不存在');
  return json({ ...book, cover: `/api/books/${book.id}/cover` });
}

async function patchBook(id, body) {
  const book = await getBook(id);
  if (!book) throw new HttpError(404, '书籍不存在');
  const patch = {};
  if (body.title !== undefined) {
    const title = String(body.title).trim().slice(0, 200);
    if (!title) throw new HttpError(400, '书名不能为空');
    patch.title = title;
  }
  if (body.author !== undefined) patch.author = String(body.author).trim().slice(0, 120) || '未知作者';
  if (body.readingStatus !== undefined) {
    if (!READ_STATUS.includes(body.readingStatus)) throw new HttpError(400, '无效的阅读状态');
    patch.readingStatus = body.readingStatus;
    if (body.readingStatus === 'finished') patch.progress = 1;
    if (body.readingStatus === 'unread') {
      patch.progress = 0;
      patch.position = { chapterIndex: 0, spineIndex: 0, scrollRatio: 0, page: 1, zoom: 1.2 };
    }
  }
  if (body.tags !== undefined) {
    const raw = Array.isArray(body.tags) ? body.tags : String(body.tags).split(/[,，;；]/);
    patch.tags = [...new Set(raw.map(t => String(t).trim().slice(0, 24)).filter(Boolean))].slice(0, 12);
  }
  if (body.description !== undefined) patch.description = String(body.description).slice(0, 4000);
  Object.assign(book, patch);
  await saveBook(book);
  return json({ ...book, ...patch, cover: `/api/books/${book.id}/cover` });
}

async function uploadCover(id, body) {
  const book = await getBook(id);
  if (!book) throw new HttpError(404, '书籍不存在');
  if (!isFormData(body)) throw new HttpError(400, '请选择封面图片');
  const file = body.get('cover');
  if (!file || typeof file.arrayBuffer !== 'function') throw new HttpError(400, '请选择封面图片');
  const type = String(file.type || 'image/jpeg');
  if (!/^image\//i.test(type)) throw new HttpError(400, '封面必须是图片文件');
  const extFromName = extname(file.name || '');
  const ext = /^\.(jpe?g|png|gif|webp|bmp|avif|svg)$/i.test(extFromName) ? extFromName : (type.includes('png') ? '.png' : type.includes('webp') ? '.webp' : type.includes('gif') ? '.gif' : '.jpg');
  const name = `cover-custom${ext}`;
  await idbPut('assets', `${id}/${name}`, file);
  book.coverFile = name;
  await saveBook(book);
  return json({ ok: true, cover: `/api/books/${id}/cover?v=${Date.now()}` });
}

async function deleteBook(id) {
  const book = await getBook(id);
  if (!book) throw new HttpError(404, '书籍不存在');
  const tombstones = (await idbGet('kv', 'tombstones')) || {};
  tombstones[syncKey(book)] = new Date().toISOString();
  await idbPut('kv', 'tombstones', tombstones);
  await idbDel('books', id);
  await idbDel('contents', id);
  await idbDel('searches', id);
  await idbDel('files', id);
  await idbDeletePrefix('assets', `${id}/`);
  return json({ ok: true, keepFiles: false });
}

async function getChapter(id, indexRaw) {
  const book = await getBook(id);
  if (!book) throw new HttpError(404, '书籍不存在');
  const index = Number(indexRaw);
  const chapter = book.chapters?.[index];
  if (!chapter) throw new HttpError(404, '章节不存在');
  if (book.type !== 'reflowable') return json({ html: '', css: '', chapter });
  const contents = (await idbGet('contents', id)) || [];
  const data = contents[chapter.spineIndex] || { html: '', css: '' };
  return json({ html: data.html, css: data.css, chapter });
}

async function searchInBook(id, qRaw) {
  const book = await getBook(id);
  if (!book) throw new HttpError(404, '书籍不存在');
  const q = String(qRaw || '').trim().toLowerCase();
  if (!q) return json({ results: [] });
  const results = [];
  const snippet = (text, pos) => text.slice(Math.max(0, pos - 40), pos + q.length + 70).trim();
  if (book.type === 'reflowable') {
    const contents = (await idbGet('contents', id)) || [];
    for (let i = 0; i < book.chapters.length && results.length < 80; i++) {
      const ch = book.chapters[i];
      const text = stripTags(contents[ch.spineIndex]?.html || '');
      const pos = text.toLowerCase().indexOf(q);
      if (pos >= 0) results.push({ chapterIndex: i, title: ch.title, snippet: snippet(text, pos), position: pos });
    }
  } else if (book.type === 'pdf') {
    const texts = (await idbGet('searches', id)) || [];
    for (let i = 0; i < texts.length && results.length < 80; i++) {
      const pos = String(texts[i] || '').toLowerCase().indexOf(q);
      if (pos >= 0) results.push({ page: i + 1, title: `第 ${i + 1} 页`, snippet: snippet(texts[i], pos) });
    }
  }
  return json({ results });
}

async function saveProgress(id, body) {
  const book = await getBook(id);
  if (!book) throw new HttpError(404, '书籍不存在');
  const progress = Math.min(1, Math.max(0, Number(body.progress ?? book.progress)));
  const patch = {
    position: { ...book.position, ...(body.position || {}) },
    progress,
    lastReadAt: new Date().toISOString()
  };
  if (!book.readingStatus || book.readingStatus === 'unread') {
    if (progress > 0.005) patch.readingStatus = 'reading';
  }
  const seconds = Math.min(120, Math.max(0, Number(body.seconds || 0)));
  if (seconds > 0) {
    const stats = (await idbGet('kv', 'stats')) || { byDay: {}, byBook: {} };
    stats.byDay = stats.byDay || {};
    stats.byBook = stats.byBook || {};
    const d = new Date();
    const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    stats.byDay[key] = (stats.byDay[key] || 0) + Math.round(seconds);
    stats.byBook[book.id] = (stats.byBook[book.id] || 0) + Math.round(seconds);
    await idbPut('kv', 'stats', stats);
  }
  Object.assign(book, patch);
  await saveBook(book);
  return json({ ok: true, progress: book.progress, position: book.position, readingStatus: book.readingStatus });
}

async function addBookmark(id, body) {
  const book = await getBook(id);
  if (!book) throw new HttpError(404, '书籍不存在');
  const item = {
    id: newId(),
    chapterIndex: Number(body.chapterIndex || 0),
    spineIndex: Number(body.spineIndex || 0),
    title: String(body.title || ''),
    excerpt: String(body.excerpt || '').slice(0, 200),
    scrollRatio: Number(body.scrollRatio || 0),
    page: Number(body.page || 1),
    createdAt: new Date().toISOString()
  };
  book.bookmarks = book.bookmarks || [];
  book.bookmarks.push(item);
  await saveBook(book);
  return json(item, 201);
}

async function deleteBookmark(id, bid) {
  const book = await getBook(id);
  if (!book) throw new HttpError(404, '书籍不存在');
  const item = (book.bookmarks || []).find(b => b.id === bid);
  if (!item) throw new HttpError(404, '书签不存在或已被删除');
  book.bookmarks = (book.bookmarks || []).filter(b => b.id !== bid);
  await saveBook(book);
  return json({ ok: true, item });
}

async function addHighlight(id, body) {
  const book = await getBook(id);
  if (!book) throw new HttpError(404, '书籍不存在');
  const item = makeHighlightItem(body || {});
  if (!item.text.trim() && !item.note.trim()) throw new HttpError(400, '标注和笔记内容均为空');
  book.highlights = book.highlights || [];
  book.highlights.push(item);
  await saveBook(book);
  return json(item, 201);
}

async function patchHighlight(id, hid, body) {
  const book = await getBook(id);
  if (!book) throw new HttpError(404, '书籍不存在');
  const item = (book.highlights || []).find(h => h.id === hid);
  if (!item) throw new HttpError(404, '标注不存在');
  if (body.note !== undefined) item.note = String(body.note).slice(0, 2000);
  if (body.color !== undefined) {
    if (!HL_COLORS.includes(body.color)) throw new HttpError(400, '无效的标注颜色');
    item.color = body.color;
  }
  if (body.style !== undefined) {
    if (!HL_STYLES.includes(body.style)) throw new HttpError(400, '无效的标注样式');
    item.style = body.style;
  }
  if (body.tags !== undefined) item.tags = normalizeTags(body.tags);
  if (body.starred !== undefined) item.starred = Boolean(body.starred);
  if (body.quote !== undefined) {
    const q = normalizeQuote(body.quote);
    if (q) item.quote = q; else delete item.quote;
  }
  if (body.anchor !== undefined) {
    const anchor = normalizeHighlightAnchor(body.anchor);
    if (anchor) item.anchor = anchor; else delete item.anchor;
  }
  if (body.text !== undefined) item.text = String(body.text).slice(0, 2000);
  if (!item.text.trim() && !item.note.trim()) throw new HttpError(400, '标注和笔记内容均为空');
  item.updatedAt = new Date().toISOString();
  await saveBook(book);
  return json(item);
}

async function deleteHighlight(id, hid) {
  const book = await getBook(id);
  if (!book) throw new HttpError(404, '书籍不存在');
  const item = (book.highlights || []).find(h => h.id === hid);
  if (!item) throw new HttpError(404, '标注不存在或已被删除');
  book.highlights = (book.highlights || []).filter(h => h.id !== hid);
  await saveBook(book);
  return json({ ok: true, item });
}

async function bulkDeleteHighlights(id, body) {
  const book = await getBook(id);
  if (!book) throw new HttpError(404, '书籍不存在');
  const ids = Array.isArray(body.ids) ? new Set(body.ids.map(String)) : null;
  const removed = (book.highlights || []).filter(h => !ids || ids.has(h.id));
  book.highlights = (book.highlights || []).filter(h => !removed.includes(h));
  await saveBook(book);
  return json({ ok: true, items: removed });
}

async function bulkPatchHighlights(id, body) {
  const book = await getBook(id);
  if (!book) throw new HttpError(404, '书籍不存在');
  const ids = Array.isArray(body.ids) ? new Set(body.ids.map(String)) : null;
  if (!ids || !ids.size) throw new HttpError(400, '请选择要修改的标注');
  const patchBody = body.patch || {};
  const patch = {};
  if (patchBody.starred !== undefined) patch.starred = Boolean(patchBody.starred);
  if (patchBody.tags !== undefined) patch.tags = normalizeTags(patchBody.tags);
  if (patchBody.color !== undefined && HL_COLORS.includes(patchBody.color)) patch.color = patchBody.color;
  if (patchBody.style !== undefined && HL_STYLES.includes(patchBody.style)) patch.style = patchBody.style;
  if (!Object.keys(patch).length) throw new HttpError(400, '没有可更新的字段');
  const items = [];
  for (const h of book.highlights || []) {
    if (!ids.has(h.id)) continue;
    Object.assign(h, patch);
    h.updatedAt = new Date().toISOString();
    items.push(h);
  }
  await saveBook(book);
  return json({ ok: true, items });
}

async function restoreHighlights(id, body) {
  const book = await getBook(id);
  if (!book) throw new HttpError(404, '书籍不存在');
  const items = Array.isArray(body.items) ? body.items : (body.item ? [body.item] : []);
  if (!items.length) throw new HttpError(400, '没有可恢复的标注');
  book.highlights = book.highlights || [];
  const restored = [];
  for (const raw of items) {
    if (!raw || !raw.id || book.highlights.some(h => h.id === raw.id)) continue;
    const item = makeHighlightItem(raw);
    item.id = String(raw.id);
    if (raw.updatedAt) item.updatedAt = raw.updatedAt;
    book.highlights.push(item);
    restored.push(item);
  }
  await saveBook(book);
  return json({ ok: true, items: restored });
}

async function librarySearch(qRaw) {
  const q = String(qRaw || '').trim();
  if (!q) return json({ books: [], notes: [], hits: [] });
  const lower = q.toLowerCase();
  const makeSnippet = (text, pos) => text.slice(Math.max(0, pos - 36), pos + q.length + 64).trim();
  const books = await allBooks();
  const matchedBooks = books
    .filter(b => `${b.title || ''} ${b.author || ''} ${(b.tags || []).join(' ')} ${b.fileName || ''}`.toLowerCase().includes(lower))
    .slice(0, 20)
    .map(bookSummary);
  const notes = [];
  for (const b of books) {
    for (const h of b.highlights || []) {
      if (notes.length >= 40) break;
      const hay = `${h.text || ''} ${h.note || ''} ${(h.tags || []).join(' ')}`.toLowerCase();
      if (hay.includes(lower)) {
        notes.push({
          bookId: b.id, bookTitle: b.title, id: h.id,
          text: h.text || '', note: h.note || '',
          color: h.color || 'yellow', style: h.style || 'highlight',
          tags: h.tags || [], starred: Boolean(h.starred),
          chapterIndex: h.chapterIndex || 0,
          chapterTitle: b.chapters?.[h.chapterIndex || 0]?.title || ''
        });
      }
    }
  }
  const hits = [];
  for (const b of books) {
    if (hits.length >= 60) break;
    if (b.type === 'reflowable') {
      const contents = (await idbGet('contents', b.id)) || [];
      for (let i = 0; i < (b.chapters || []).length && hits.length < 60; i++) {
        const text = stripTags(contents[b.chapters[i].spineIndex]?.html || '');
        const pos = text.toLowerCase().indexOf(lower);
        if (pos >= 0) {
          hits.push({
            bookId: b.id, bookTitle: b.title, kind: 'text',
            chapterIndex: i, title: b.chapters[i].title || `第 ${i + 1} 章`,
            snippet: makeSnippet(text, pos)
          });
        }
      }
    } else if (b.type === 'pdf') {
      const texts = (await idbGet('searches', b.id)) || [];
      for (let i = 0; i < texts.length && hits.length < 60; i++) {
        const pos = String(texts[i] || '').toLowerCase().indexOf(lower);
        if (pos >= 0) {
          hits.push({
            bookId: b.id, bookTitle: b.title, kind: 'pdf',
            page: i + 1, title: `第 ${i + 1} 页`, snippet: makeSnippet(texts[i], pos)
          });
        }
      }
    }
  }
  return json({ books: matchedBooks, notes: notes.slice(0, 40), hits });
}

async function dictLookup(qRaw) {
  const raw = String(qRaw || '').trim().slice(0, 80);
  if (!raw) throw new HttpError(400, '请输入要查询的字词');
  try {
    const result = await lookupDict(raw);
    return json(result);
  } catch (err) {
    if (err && err.status) throw new HttpError(err.status, err.message);
    throw new HttpError(502, `词典查询失败：${err?.message || '未知错误'}`);
  }
}

async function statsJson() {
  const stats = (await idbGet('kv', 'stats')) || { byDay: {}, byBook: {} };
  const books = await allBooks();
  const dayKey = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const now = new Date();
  const today = dayKey(now);
  const days = [];
  for (let i = 29; i >= 0; i--) {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - i);
    const key = dayKey(d);
    days.push({ date: key, label: `${d.getMonth() + 1}/${d.getDate()}`, seconds: stats.byDay?.[key] || 0 });
  }
  const totalSeconds = Object.values(stats.byDay || {}).reduce((s, v) => s + (Number(v) || 0), 0);
  let streak = 0;
  const cursor = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  if (!stats.byDay?.[today]) cursor.setDate(cursor.getDate() - 1);
  while ((stats.byDay?.[dayKey(cursor)] || 0) > 0) {
    streak++;
    cursor.setDate(cursor.getDate() - 1);
  }
  const weekSeconds = days.slice(-7).reduce((s, d) => s + d.seconds, 0);
  const statBooks = books.map(b => ({
    id: b.id, title: b.title, author: b.author,
    seconds: stats.byBook?.[b.id] || 0,
    progress: b.progress || 0,
    readingStatus: b.readingStatus || (b.progress >= 0.995 ? 'finished' : b.progress > 0 ? 'reading' : 'unread')
  }));
  const topBooks = statBooks.filter(b => b.seconds > 0).sort((a, b) => b.seconds - a.seconds).slice(0, 6);
  const finished = statBooks.filter(b => b.readingStatus === 'finished');
  return json({
    today, days, totalSeconds, weekSeconds, todaySeconds: stats.byDay?.[today] || 0,
    streak, bookCount: statBooks.length,
    readingCount: statBooks.filter(b => b.readingStatus === 'reading').length,
    finishedCount: finished.length,
    finishedBooks: finished.slice(0, 8),
    topBooks
  });
}

async function getSettings() {
  await initBackend();
  return json((await idbGet('kv', 'settings')) || { ...DEFAULT_SETTINGS });
}

async function putSettings(body) {
  await initBackend();
  const prev = (await idbGet('kv', 'settings')) || { ...DEFAULT_SETTINGS };
  const next = { ...prev, ...(body || {}) };
  await idbPut('kv', 'settings', next);
  return json(next);
}

/* ---------------- 备份 / 恢复 / WebDAV / 更新检查 ---------------- */
function basicAuthHeader(user, pass) {
  return 'Basic ' + bytesToBase64(new TextEncoder().encode(`${user}:${pass || ''}`));
}

async function backupExport() {
  let bytes;
  try { bytes = await buildBackupZip(); }
  catch (err) { throw new HttpError(500, `导出失败：${err.message}`); }
  const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  return new Response(bytes, {
    status: 200,
    headers: {
      'Content-Type': 'application/zip',
      'Content-Disposition': `attachment; filename="inkreader-backup-${stamp}.zip"`,
      'Content-Length': String(bytes.length),
      'Cache-Control': 'no-store'
    }
  });
}

async function backupImport(body) {
  if (!isFormData(body)) throw new HttpError(400, '请选择备份文件');
  const file = body.get('backup');
  if (!file || typeof file.arrayBuffer !== 'function') throw new HttpError(400, '请选择备份文件');
  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const result = await restoreFromBackupBytes(bytes, DEFAULT_SETTINGS);
    return json({ ok: true, ...result });
  } catch (err) {
    throw new HttpError(400, `恢复失败：${err.message}`);
  }
}

function normalizeDavBase(body) {
  const base = String(body?.url || '').trim().replace(/\/+$/, '');
  if (!/^https?:\/\//i.test(base)) throw new HttpError(400, '请填写有效的 WebDAV 地址（http/https）');
  return base;
}
function davHeaders(body, extra = {}) {
  const headers = { ...extra };
  if (body?.user) headers.Authorization = basicAuthHeader(String(body.user), body.pass == null ? '' : String(body.pass));
  return headers;
}

async function davUpload(body) {
  const target = `${normalizeDavBase(body)}/inkreader-backup.zip`;
  const headers = davHeaders(body, { 'Content-Type': 'application/zip' });
  let bytes;
  try { bytes = await buildBackupZip(); }
  catch (err) { throw new HttpError(500, `上传失败：${err.message}`); }
  try {
    const native = getNative();
    if (native) {
      const tempName = `dav-up-${Date.now()}.zip`;
      try {
        await nativeWriteTemp(tempName, bytes);
        const res = await native.httpRequest({ method: 'PUT', url: target, headers, bodyFile: tempName });
        const status = Number(res?.status) || 0;
        if (!(status >= 200 && status < 300)) throw new Error(`服务器返回 ${status}`);
      } finally {
        await nativeDeleteTemp(tempName);
      }
    } else {
      const r = await fetch(target, { method: 'PUT', body: bytes, headers, cache: 'no-store' });
      if (!r.ok && r.status !== 201 && r.status !== 204) throw new Error(`服务器返回 ${r.status}`);
    }
    return json({ ok: true, size: bytes.length });
  } catch (err) {
    throw new HttpError(500, `上传失败：${err.message}`);
  }
}

async function davRestore(body) {
  const target = `${normalizeDavBase(body)}/inkreader-backup.zip`;
  const headers = davHeaders(body);
  try {
    let bytes;
    const native = getNative();
    if (native) {
      const tempName = `dav-down-${Date.now()}.zip`;
      try {
        const res = await native.httpRequest({ method: 'GET', url: target, headers, saveTo: tempName });
        const status = Number(res?.status) || 0;
        if (!(status >= 200 && status < 300)) throw new Error(`服务器返回 ${status}`);
        bytes = await nativeReadTemp(tempName);
      } finally {
        await nativeDeleteTemp(tempName);
      }
    } else {
      const r = await fetch(target, { headers, cache: 'no-store' });
      if (!r.ok) throw new Error(`服务器返回 ${r.status}`);
      bytes = new Uint8Array(await r.arrayBuffer());
    }
    const result = await restoreFromBackupBytes(bytes, DEFAULT_SETTINGS);
    return json({ ok: true, ...result });
  } catch (err) {
    throw new HttpError(500, `云端恢复失败：${err.message}`);
  }
}

function syncKey(b) { return b.fileHash || `${b.fileName}:${b.fileSize}`; }
function syncRecord(b) {
  return { fileName: b.fileName, fileSize: b.fileSize || 0, fileHash: b.fileHash || '', progress: b.progress || 0, readingStatus: b.readingStatus || 'unread', lastReadAt: b.lastReadAt || null, position: b.position || {}, tags: b.tags || [], bookmarks: b.bookmarks || [], highlights: b.highlights || [], updatedAt: new Date().toISOString() };
}
function remoteFileUrl(base, r) {
  const ext = (/^\.[a-z0-9]{1,8}$/i.exec(extname(String(r.fileName || ''))) || [''])[0];
  return `${base}/inkreader-files/${r.fileHash}${ext}`;
}
function applyRemoteMetadata(b, r) {
  if (!r) return;
  b.progress = r.progress ?? b.progress; b.readingStatus = r.readingStatus || b.readingStatus;
  b.lastReadAt = r.lastReadAt || b.lastReadAt; b.position = r.position || b.position;
  b.tags = [...new Set([...(b.tags || []), ...(r.tags || [])])];
  b.bookmarks = mergeById(b.bookmarks || [], r.bookmarks || []).sort((a, c) => String(a.createdAt || '').localeCompare(String(c.createdAt || '')));
  b.highlights = mergeById(b.highlights || [], r.highlights || []);
}
async function davPutBytes(url, headers, bytes, tag) {
  const native = getNative();
  if (!native) {
    const r = await fetch(url, { method: 'PUT', headers: { ...headers, 'Content-Type': 'application/octet-stream' }, body: bytes });
    if (!r.ok && r.status !== 201 && r.status !== 204) throw new Error(`HTTP ${r.status}`);
    return;
  }
  const temp = `${tag}.bin`;
  try {
    await nativeWriteTemp(temp, bytes);
    const res = await native.httpRequest({ method: 'PUT', url, headers: { ...headers, 'Content-Type': 'application/octet-stream' }, bodyFile: temp });
    const status = Number(res?.status) || 0;
    if (!(status >= 200 && status < 300)) throw new Error(`HTTP ${status}`);
  } finally { await nativeDeleteTemp(temp); }
}
function stampPart() { return `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`; }
async function davGetBytes(url, headers, tag) {
  const native = getNative();
  if (!native) {
    const r = await fetch(url, { headers, cache: 'no-store' });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return new Uint8Array(await r.arrayBuffer());
  }
  const temp = `${tag}.bin`;
  try {
    const res = await native.httpRequest({ method: 'GET', url, headers, saveTo: temp });
    const status = Number(res?.status) || 0;
    if (!(status >= 200 && status < 300)) throw new Error(`HTTP ${status}`);
    return await nativeReadTemp(temp);
  } finally { await nativeDeleteTemp(temp); }
}
function mergeById(local = [], remote = []) {
  const map = new Map();
  for (const it of remote) if (it?.id) map.set(it.id, it);
  for (const it of local) {
    if (!it?.id) continue;
    const old = map.get(it.id);
    if (!old || String(it.updatedAt || it.createdAt || '') >= String(old.updatedAt || old.createdAt || '')) map.set(it.id, it);
  }
  return [...map.values()];
}
async function davSync(body) {
  const base = normalizeDavBase(body);
  const target = `${base}/inkreader-sync.json`;
  const headers = davHeaders(body);
  let remote = { version: 1, books: {} };
  try {
    const get = await fetch(target, { headers, cache: 'no-store' });
    if (get.ok) { try { remote = await get.json(); } catch { remote = { version: 1, books: {} }; } }
    else if (get.status !== 404) throw new Error(`读取远端失败：HTTP ${get.status}`);
    if (!remote || typeof remote.books !== 'object' || Array.isArray(remote.books)) remote = { version: 1, books: {} };
    const remoteMap = remote.books;
    const books = await allBooks();
    const next = { ...remoteMap };
    const deleted = { ...(remote.deleted && typeof remote.deleted === 'object' ? remote.deleted : {}) };
    const localTomb = (await idbGet('kv', 'tombstones')) || {};
    for (const [key, time] of Object.entries(localTomb)) if (!deleted[key] || String(time) > String(deleted[key])) {
      const revived = remoteMap[key] && Date.parse(remoteMap[key].updatedAt || 0) > Date.parse(time);
      if (!revived) deleted[key] = time;
    }
    let matched = 0, updated = 0, removed = 0, uploaded = 0, downloaded = 0;
    const changed = [];
    const localKeys = new Set();
    const removedIds = [];
    for (const b of books) {
      const key = syncKey(b), r = remoteMap[key];
      localKeys.add(key);
      const activity = Math.max(Date.parse(b.addedAt || 0) || 0, Date.parse(b.lastReadAt || 0) || 0, ...(b.highlights || []).map(h => Date.parse(h.updatedAt || h.createdAt || 0) || 0), ...(b.bookmarks || []).map(x => Date.parse(x.createdAt || 0) || 0));
      if (deleted[key] && activity <= Date.parse(deleted[key])) {
        removedIds.push(b.id); removed++; delete next[key]; continue;
      }
      if (deleted[key]) delete deleted[key];
      if (r) {
        matched++;
        if (String(b.lastReadAt || '') < String(r.lastReadAt || '')) {
          b.progress = r.progress ?? b.progress; b.readingStatus = r.readingStatus || b.readingStatus;
          b.lastReadAt = r.lastReadAt || b.lastReadAt; b.position = r.position || b.position; updated++;
        }
        b.tags = [...new Set([...(b.tags || []), ...(r.tags || [])])];
        b.bookmarks = mergeById(b.bookmarks || [], r.bookmarks || []).sort((a, c) => String(a.createdAt || '').localeCompare(String(c.createdAt || '')));
        b.highlights = mergeById(b.highlights || [], r.highlights || []);
        changed.push([b.id, b]);
      }
      let stored = Boolean(r?.stored);
      if (b.fileHash && !stored) {
        const blob = await idbGet('files', b.id);
        if (blob?.arrayBuffer) {
          await davPutBytes(remoteFileUrl(base, b), headers, new Uint8Array(await blob.arrayBuffer()), `sync-up-${stampPart()}`);
          stored = true; uploaded++;
        }
      }
      next[key] = { ...syncRecord(b), stored };
    }
    for (const id of removedIds) {
      await Promise.all([idbDel('books', id), idbDel('contents', id), idbDel('searches', id), idbDel('files', id), idbDeletePrefix('assets', `${id}/`)]);
    }
    for (const key of Object.keys(next)) if (!localKeys.has(key) && deleted[key]) delete next[key];
    for (const r of Object.values(next)) {
      if (!r?.stored || !r.fileHash || r.fileHash.length < 32 || books.some(b => b.fileHash === r.fileHash)) continue;
      try {
        const bytes = await davGetBytes(remoteFileUrl(base, r), headers, `sync-down-${stampPart()}`);
        const imported = await importOneFile(new File([bytes], r.fileName || `synced-${r.fileHash}`, { type: 'application/octet-stream' }));
        if (!imported.skipped) { applyRemoteMetadata(imported.book, r); await saveBook(imported.book); downloaded++; }
      } catch (err) { console.warn('[sync] 原文件下载失败', r.fileName, err); }
    }
    const cutoff = Date.now() - 180 * 24 * 3600 * 1000;
    for (const [key, time] of Object.entries(deleted)) if (Date.parse(time) < cutoff) delete deleted[key];
    await idbPut('kv', 'tombstones', deleted);
    if (changed.length) await idbPutMany('books', changed);
    const put = await fetch(target, { method: 'PUT', headers: { ...headers, 'Content-Type': 'application/json; charset=utf-8' }, body: JSON.stringify({ version: 1, updatedAt: new Date().toISOString(), books: next, deleted }) });
    if (!put.ok && put.status !== 201 && put.status !== 204) throw new Error(`写入远端失败：HTTP ${put.status}`);
    const finalKeys = new Set((await allBooks()).map(syncKey));
    return json({ ok: true, matched, updated, removed, uploaded, downloaded, remoteOnly: Object.keys(next).filter(k => !finalKeys.has(k)).length });
  } catch (err) { throw new HttpError(500, `增量同步失败：${err.message}`); }
}

async function updateCheck() {
  const settings = (await idbGet('kv', 'settings')) || {};
  const url = String(settings.updateUrl || '').trim();
  if (!url) return json({ current: PKG_VERSION, hasUpdate: false, configured: false });
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 8000);
    let r;
    try {
      r = await fetch(url, { signal: ctrl.signal, headers: { 'User-Agent': 'Mozilla/5.0 InkReader' } });
    } finally {
      clearTimeout(timer);
    }
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const info = await r.json();
    const latest = String(info?.version || '').trim();
    const cmp = (a, b) => {
      const pa = String(a).split('.').map(Number);
      const pb = String(b).split('.').map(Number);
      for (let i = 0; i < 3; i++) {
        if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) - (pb[i] || 0);
      }
      return 0;
    };
    return json({
      current: PKG_VERSION, configured: true,
      latest: latest || PKG_VERSION,
      hasUpdate: Boolean(latest) && cmp(latest, PKG_VERSION) > 0,
      url: info?.url || '', notes: info?.notes || ''
    });
  } catch (err) {
    if (err?.name === 'AbortError') throw new HttpError(502, '检查更新失败：请求超时');
    throw new HttpError(502, `检查更新失败：${err?.message || '未知错误'}`);
  }
}

/* ---------------- 路由分发 ---------------- */
export async function handleRequest(method, rawUrl, rawBody) {
  const m = String(method || 'GET').toUpperCase();
  const u = new URL(rawUrl, 'https://localhost');
  const seg = u.pathname.split('/').filter(Boolean).map((s) => {
    try { return decodeURIComponent(s); } catch { return s; }
  });
  const body = parseBody(rawBody);
  const q = (name) => u.searchParams.get(name) || '';

  try {
    await initBackend();

    if (seg[0] !== 'api') throw new HttpError(404, '接口不存在');
    const a = seg[1];

    // 轻量接口
    if (a === 'health' && m === 'GET') return json({ ok: true, formats: SUPPORTED_EXTENSIONS });
    if (a === 'settings' && m === 'GET') return await getSettings();
    if (a === 'settings' && m === 'PUT') return await putSettings(body);
    if (a === 'stats' && m === 'GET') return await statsJson();
    if (a === 'library' && seg[2] === 'search' && m === 'GET') return await librarySearch(q('q'));
    if (a === 'dict' && m === 'GET') {
      if (seg[2] === 'audio') {
        const target = q('u');
        if (!/^https:\/\//.test(target)) throw new HttpError(400, '无效的音频地址');
        return new Response(null, { status: 302, headers: { Location: target } });
      }
      return await dictLookup(q('q'));
    }
    if (a === 'update' && seg[2] === 'check' && m === 'GET') return await updateCheck();
    if (a === 'backup') {
      if (seg[2] === 'export' && m === 'GET') return await backupExport();
      if (seg[2] === 'import' && m === 'POST') return await backupImport(rawBody);
      if (seg[2] === 'auto' && m === 'GET') return json({ backups: await listAutoSnapshots(), intervalMinutes: 5, keep: 8 });
      if (seg[2] === 'auto-create' && m === 'POST') { const snap = await createAutoSnapshot(); return json({ ok: !!snap, backups: await listAutoSnapshots() }); }
      if (seg[2] === 'auto-restore' && m === 'POST') return json(await restoreAutoSnapshot(body.id));
      if (seg[2] === 'webdav-upload' && m === 'POST') return await davUpload(body);
      if (seg[2] === 'webdav-restore' && m === 'POST') return await davRestore(body);
      if (seg[2] === 'webdav-sync' && m === 'POST') return await davSync(body);
      throw new HttpError(404, '接口不存在');
    }
    if (a === 'import') {
      throw new HttpError(400, '安卓版请通过导入弹窗选择文件或“选择文件夹”导入');
    }

    // 书籍集合
    if (a === 'books') {
      if (seg.length === 2 && m === 'GET') return await listBooks();
      if (seg.length === 3 && seg[2] === 'import' && m === 'POST') return await importFilesFromForm(rawBody);

      const id = seg[2];
      if (!id) throw new HttpError(404, '接口不存在');

      if (seg.length === 3) {
        if (m === 'GET') return await getBookDetail(id);
        if (m === 'PATCH') return await patchBook(id, body);
        if (m === 'DELETE') return await deleteBook(id);
      }
      if (seg.length === 4 && seg[3] === 'cover' && m === 'POST') return await uploadCover(id, rawBody);
      if (seg.length === 5 && seg[3] === 'chapter' && m === 'GET') return await getChapter(id, seg[4]);
      if (seg.length === 4 && seg[3] === 'search' && m === 'GET') return await searchInBook(id, q('q'));
      if (seg.length === 4 && seg[3] === 'progress' && m === 'POST') return await saveProgress(id, body);
      if (seg.length === 4 && seg[3] === 'bookmarks' && m === 'POST') return await addBookmark(id, body);
      if (seg.length === 5 && seg[3] === 'bookmarks' && m === 'DELETE') return await deleteBookmark(id, seg[4]);

      if (seg[3] === 'highlights') {
        if (seg.length === 4 && m === 'POST') return await addHighlight(id, body);
        if (seg.length === 5 && seg[4] === 'bulk-delete' && m === 'POST') return await bulkDeleteHighlights(id, body);
        if (seg.length === 5 && seg[4] === 'bulk-patch' && m === 'POST') return await bulkPatchHighlights(id, body);
        if (seg.length === 5 && seg[4] === 'restore' && m === 'POST') return await restoreHighlights(id, body);
        if (seg.length === 5) {
          if (m === 'PATCH') return await patchHighlight(id, seg[4], body);
          if (m === 'DELETE') return await deleteHighlight(id, seg[4]);
        }
      }

      // 资源类 GET：页面内 fetch 可直接读取（Service Worker 负责 <img>/<audio> 等子资源请求）
      if (seg[3] === 'cover' && seg.length === 4 && m === 'GET') {
        const book = await getBook(id);
        if (!book) throw new HttpError(404, '书籍不存在');
        if (book.coverFile) {
          const asset = await idbGet('assets', `${id}/${book.coverFile}`);
          if (asset) return blobResponse(asset, asset.type || mimeByName(book.coverFile));
        }
        return blobResponse(new Blob([makeFallbackCover(book)], { type: 'image/svg+xml;charset=utf-8' }), 'image/svg+xml; charset=utf-8');
      }
      if (seg[3] === 'file' && seg.length === 4 && m === 'GET') {
        const book = await getBook(id);
        if (!book) throw new HttpError(404, '书籍不存在');
        const file = await idbGet('files', id);
        if (!file) throw new HttpError(404, '原始文件不存在');
        return blobResponse(file, file.type || mimeByName(book.fileName || ''));
      }
      if (seg[3] === 'assets' && m === 'GET') {
        const book = await getBook(id);
        if (!book) throw new HttpError(404, '书籍不存在');
        let key = '';
        let mime = '';
        if (seg[4] === 'comic' && seg[5]) {
          key = `${id}/comic/${seg[5]}`;
          mime = mimeByName(seg[5]);
        } else if (seg[4] && seg.length === 5) {
          key = `${id}/${seg[4]}`;
          mime = mimeByName(seg[4]);
        }
        if (!key) throw new HttpError(404, '资源不存在');
        const asset = await idbGet('assets', key);
        if (!asset) throw new HttpError(404, '资源不存在');
        return blobResponse(asset, asset.type || mime);
      }
    }

    throw new HttpError(404, '接口不存在');
  } catch (err) {
    const status = err instanceof HttpError ? err.status : (Number(err?.status) || 500);
    const message = err?.message || '本地服务错误';
    if (status >= 500) console.error('[mobile-backend]', err);
    return fail(status, message);
  }
}

export { DEFAULT_SETTINGS, SUPPORTED_EXTENSIONS };
