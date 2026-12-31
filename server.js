import express from 'express';
import multer from 'multer';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import AdmZip from 'adm-zip';
import { db, initDb, getDataDir, BOOKS_DIR, listAutoBackups, createAutoBackup } from './src/db.js';
import { parseBook, isSupported, SUPPORTED_EXTENSIONS } from './src/parsers/index.js';
import { ensureDir, newId, safeFileName, stripTags } from './src/utils.js';
import { lookup as lookupDict, fetchAudio } from './src/dict.js';

const ROOT = path.dirname(fileURLToPath(import.meta.url));

const app = express();
app.use(express.json({ limit: '5mb' }));
app.use(express.static(path.join(ROOT, 'public')));
app.use('/vendor/pdfjs', express.static(path.join(ROOT, 'node_modules', 'pdfjs-dist', 'build')));
app.use('/vendor/pdfjs-cmaps', express.static(path.join(ROOT, 'node_modules', 'pdfjs-dist', 'cmaps')));
app.use('/vendor/pdfjs-fonts', express.static(path.join(ROOT, 'node_modules', 'pdfjs-dist', 'standard_fonts')));

const upload = multer({
  storage: multer.diskStorage({
    destination: (req, file, cb) => cb(null, ensureDir(path.join(getDataDir(), 'tmp'))),
    filename: (req, file, cb) => cb(null, `${newId()}${path.extname(file.originalname)}`)
  }),
  limits: { fileSize: 300 * 1024 * 1024 }
});
// 备份文件上传（可较大）
const backupUpload = multer({
  storage: multer.diskStorage({
    destination: (req, file, cb) => cb(null, ensureDir(path.join(getDataDir(), 'tmp'))),
    filename: (req, file, cb) => cb(null, `backup-${newId()}.zip`)
  }),
  limits: { fileSize: 1024 * 1024 * 1024 }
});
const coverUpload = multer({
  storage: multer.diskStorage({
    destination: (req, file, cb) => cb(null, ensureDir(path.join(getDataDir(), 'tmp'))),
    filename: (req, file, cb) => cb(null, `cover-${newId()}${path.extname(file.originalname) || '.jpg'}`)
  }),
  limits: { fileSize: 20 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    if (!/^image\//i.test(file.mimetype || '')) return cb(new Error('封面必须是图片文件'));
    cb(null, true);
  }
});
const READ_STATUS = ['unread', 'reading', 'finished'];

function getBookDir(id) {
  return path.join(BOOKS_DIR, id);
}
function getAssetsDir(id) {
  return path.join(getBookDir(id), 'assets');
}
function getContentFile(id) {
  return path.join(getBookDir(id), 'content.json');
}
function getSearchFile(id) {
  return path.join(getBookDir(id), 'search.json');
}
/** 流式计算文件哈希：大文件导入时不再整份读进内存、也不会长时间卡住事件循环。 */
function sha256File(file) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(file);
    stream.on('data', chunk => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex')));
    stream.on('error', reject);
  });
}
function readContent(id) {
  const file = getContentFile(id);
  return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : [];
}
function readSearchIndex(id) {
  const file = getSearchFile(id);
  return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : [];
}
const PKG_VERSION = (() => {
  try { return JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version || '1.0.0'; }
  catch { return '1.0.0'; }
})();
function bookSummary(b) {
  return {
    id: b.id,
    title: b.title,
    author: b.author,
    format: b.format,
    type: b.type,
    tags: b.tags || [],
    progress: b.progress || 0,
    readingStatus: b.readingStatus || (b.progress >= 0.995 ? 'finished' : b.progress > 0 ? 'reading' : 'unread'),
    lastReadAt: b.lastReadAt || null,
    cover: `/api/books/${b.id}/cover?v=${b.coverFile || ''}`
  };
}

function escapeXml(s) {
  return String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&apos;');
}

function makeFallbackCover(book) {
  const palettes = {
    EPUB: ['#3b6ea5', '#1b3a5c'],
    PDF: ['#b85042', '#6e2620'],
    MOBI: ['#4a7c59', '#20402c'],
    AZW: ['#4a7c59', '#20402c'],
    AZW3: ['#4a7c59', '#20402c'],
    TXT: ['#7a6a53', '#3d3428'],
    MD: ['#7a6a53', '#3d3428'],
    FB2: ['#6b5b95', '#342a52'],
    CBZ: ['#c07a3e', '#6d3f18'],
    CBR: ['#c07a3e', '#6d3f18']
  };
  const [c1, c2] = palettes[book.format] || ['#5b7c99', '#2c4359'];
  const title = String(book.title || '未命名书籍');
  const lines = [];
  for (let i = 0; i < title.length && lines.length < 4; i += 10) {
    lines.push(title.slice(i, i + 10));
  }
  const titleSvg = lines.map((line, i) =>
    `<text x="60" y="${250 + i * 42}" font-size="27" font-family="serif" fill="#ffffff" font-weight="600">${escapeXml(line)}</text>`
  ).join('');
  const author = escapeXml((book.author || '').slice(0, 24));
  return `<svg xmlns="http://www.w3.org/2000/svg" width="400" height="600" viewBox="0 0 400 600">
  <defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${c1}"/><stop offset="1" stop-color="${c2}"/></linearGradient></defs>
  <rect width="400" height="600" fill="url(#g)"/>
  <rect x="18" y="18" width="364" height="564" fill="none" stroke="#ffffff" stroke-opacity="0.22" stroke-width="1.5"/>
  <line x1="60" y1="210" x2="130" y2="210" stroke="#ffffff" stroke-opacity="0.7" stroke-width="3"/>
  ${titleSvg}
  <text x="60" y="492" font-size="16" font-family="sans-serif" fill="#ffffff" fill-opacity="0.82">${author}</text>
  <text x="60" y="540" font-size="13" font-family="sans-serif" fill="#ffffff" fill-opacity="0.55" letter-spacing="2">${escapeXml(book.format || 'BOOK')}</text>
</svg>`;
}

/** 图片型 MOBI/AZW 实际是逐页漫画：转换为漫画阅读模式，桌面端才能使用双页、适宽/适高、拖动缩放等交互。 */
function imageOnlyMobiPages(contents, bookId) {
  if (!Array.isArray(contents) || contents.length < 2) return null;
  const pages = [];
  for (const chapter of contents) {
    const html = String(chapter?.html || '');
    const imgs = [...html.matchAll(/<img\b[^>]*\bsrc=["']([^"']+)["'][^>]*>/gi)];
    const plain = html.replace(/<style[\s\S]*?<\/style>/gi, '').replace(/<[^>]+>/g, '').replace(/&nbsp;/gi, '').replace(/\s+/g, '');
    if (imgs.length !== 1 || plain.length >= 20) return null;
    let url = imgs[0][1].replace(/&amp;/g, '&');
    if (!/^https?:/i.test(url) && !url.startsWith('/')) url = `/api/books/${bookId}/assets/${encodeURIComponent(url)}`;
    pages.push({ index: pages.length, url, title: `第 ${pages.length + 1} 页` });
  }
  return pages;
}

function applyMobiComicConversion(target, pages) {
  target.type = 'comic';
  target.pages = pages;
  target.pageCount = pages.length;
  target.chapters = [{ id: 'c0', index: 0, spineIndex: 0, title: '全本', selector: '', level: 0 }];
  target.chapterCount = 1;
  target.position = { chapterIndex: 0, spineIndex: 0, scrollRatio: 0, page: 1, zoom: 1.2 };
}

async function importBookFile(sourcePath, originalName) {
  const fileName = safeFileName(originalName || path.basename(sourcePath));
  if (!isSupported(fileName)) {
    throw new Error(`不支持的格式：${path.extname(fileName) || fileName}`);
  }
  const sourceSize = (await fs.promises.stat(sourcePath)).size;
  const fileHash = await sha256File(sourcePath);
  let existing = db.books.find(b => b.fileHash === fileHash) || null;
  if (!existing) {
    // 兼容旧记录：早期版本没有保存 fileHash，按同尺寸逐个补算（异步，不阻塞事件循环）
    for (const b of db.books) {
      if (b.fileHash || b.fileSize !== sourceSize) continue;
      try {
        const dir = getBookDir(b.id);
        const stored = fs.readdirSync(dir).find(n => /^source\.[^.]+$/i.test(n));
        if (!stored) continue;
        const storedHash = await sha256File(path.join(dir, stored));
        b.fileHash = storedHash;
        if (storedHash === fileHash) { existing = b; break; }
      } catch { /* 旧记录缺少源文件时忽略 */ }
    }
  }
  if (existing) return { book: existing, skipped: true };

  const id = newId();
  const bookDir = getBookDir(id);
  const assetsDir = getAssetsDir(id);
  ensureDir(assetsDir);

  const ext = path.extname(fileName);
  const storedPath = path.join(bookDir, `source${ext}`);
  await fs.promises.copyFile(sourcePath, storedPath);

  let parsed;
  try {
    parsed = await parseBook(storedPath, { bookId: id, assetsDir, filePath: storedPath, originalName: fileName });
  } catch (err) {
    fs.rmSync(bookDir, { recursive: true, force: true });
    throw err;
  }

  // 持久化章节内容（reflowable）与搜索索引（pdf）
  if (parsed.type === 'reflowable') {
    const contents = [];
    for (let i = 0; i < parsed.spineCount; i++) {
      contents.push(await parsed.loadSpineChapter(i));
    }
    const mobiPages = /^\.(mobi|azw|azw3)$/i.test(ext) ? imageOnlyMobiPages(contents, id) : null;
    if (mobiPages) applyMobiComicConversion(parsed, mobiPages);
    else fs.writeFileSync(getContentFile(id), JSON.stringify(contents));
  } else if (parsed.type === 'pdf' && parsed.pageTexts?.length) {
    fs.writeFileSync(getSearchFile(id), JSON.stringify(parsed.pageTexts));
  }
  const coverFile = parsed.resolveCover?.() || parsed.coverFile || null;

  const stat = fs.statSync(storedPath);
  const firstChapter = parsed.chapters[0];
  const book = {
    id,
    ...parsed.meta,
    format: ext.replace('.', '').toUpperCase(),
    type: parsed.type,
    fileName,
    fileSize: stat.size,
    fileHash,
    coverFile,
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
  db.addBook(book);
  return { book, skipped: false };
}

const SKIP_SCAN_DIRS = new Set(['$recycle.bin', 'system volume information', 'node_modules', '__pycache__']);

/**
 * 递归收集可导入的电子书。相比逐文件 import，这一步只做目录枚举、不解析内容，
 * 因此前端可以先拿到完整清单，再逐本导入并显示进度（大批量不会"没反应"）。
 * 单个子目录不可读（权限/被占用）只记录错误，不影响其余目录。
 */
async function scanBookFiles(dir, recursive = true) {
  const files = [];
  const errors = [];
  const visited = new Set();
  async function walk(current) {
    let real = current;
    try { real = await fs.promises.realpath(current); } catch { /* 保持原路径 */ }
    if (visited.has(real)) return; // 目录符号链接/junction 成环保护
    visited.add(real);
    let entries;
    try { entries = await fs.promises.readdir(current, { withFileTypes: true }); }
    catch (err) { errors.push({ path: current, error: err.message }); return; }
    for (const entry of entries) {
      if (entry.name.startsWith('.') || SKIP_SCAN_DIRS.has(entry.name.toLowerCase())) continue;
      const full = path.join(current, entry.name);
      let isDir = entry.isDirectory();
      let isFile = entry.isFile();
      if (!isDir && !isFile && entry.isSymbolicLink()) {
        try {
          const st = await fs.promises.stat(full);
          isDir = st.isDirectory();
          isFile = st.isFile();
        } catch { continue; }
      }
      if (isDir) {
        if (recursive) await walk(full);
        continue;
      }
      if (!isFile || !isSupported(entry.name)) continue;
      let size = null;
      try { size = (await fs.promises.stat(full)).size; } catch { /* 大小仅用于展示 */ }
      files.push({ path: full, name: entry.name, relPath: path.relative(dir, full), size });
    }
  }
  await walk(dir);
  files.sort((a, b) => a.relPath.localeCompare(b.relPath, 'zh-CN', { numeric: true }));
  return { files, errors };
}

function isDirectorySafe(p) {
  try { return fs.statSync(p).isDirectory(); } catch { return false; }
}

/**
 * 把「文件夹 / 文件路径」展开成待导入清单。
 * - dir: 扫描该目录（recursive 默认 true）
 * - paths: 文件直接收录；目录递归展开（拖入文件夹也能用）
 */
async function collectImportPlan({ dir, paths, recursive = true } = {}) {
  const files = [];
  const skipped = [];
  const errors = [];
  const seen = new Set();
  const addFound = (found, baseDir) => {
    for (const f of found) {
      const abs = path.resolve(f.path);
      if (seen.has(abs)) continue;
      seen.add(abs);
      files.push({ ...f, path: abs, relPath: path.relative(baseDir, abs) || f.name });
    }
  };
  const walkDir = async (d) => {
    const plan = await scanBookFiles(d, recursive);
    addFound(plan.files, d);
    errors.push(...plan.errors);
  };
  if (dir) {
    if (typeof dir !== 'string' || !path.isAbsolute(dir) || !isDirectorySafe(dir)) {
      throw Object.assign(new Error('请选择有效的文件夹'), { status: 400 });
    }
    await walkDir(dir);
  }
  if (Array.isArray(paths)) {
    for (const p of paths) {
      if (typeof p !== 'string' || !path.isAbsolute(p) || !fs.existsSync(p)) {
        skipped.push({ path: String(p), reason: '文件不存在' });
        continue;
      }
      if (isDirectorySafe(p)) { await walkDir(p); continue; }
      if (!isSupported(p)) { skipped.push({ path: p, reason: '不支持的格式' }); continue; }
      let st;
      try { st = await fs.promises.stat(p); } catch { skipped.push({ path: p, reason: '无法读取' }); continue; }
      if (!st.isFile()) { skipped.push({ path: p, reason: '不是文件' }); continue; }
      const abs = path.resolve(p);
      if (seen.has(abs)) continue;
      seen.add(abs);
      files.push({ path: abs, name: path.basename(abs), relPath: path.basename(abs), size: st.size });
    }
  }
  files.sort((a, b) => String(a.relPath).localeCompare(String(b.relPath), 'zh-CN', { numeric: true }));
  return { files, skipped, errors };
}

function importResultPayload(fileName, r) {
  if (r?.error) return { fileName, error: r.error };
  return { fileName, skipped: !!r?.skipped, book: bookSummary(r.book) };
}

function buildPathCrumbs(dir) {
  const crumbs = [];
  let cur = dir;
  for (;;) {
    const parent = path.dirname(cur);
    crumbs.unshift({ name: parent === cur ? cur : (path.basename(cur) || cur), path: cur });
    if (parent === cur) break;
    cur = parent;
  }
  return crumbs;
}

// ---------- API ----------
app.get('/api/health', (req, res) => res.json({ ok: true, formats: SUPPORTED_EXTENSIONS }));

app.get('/api/books', (req, res) => {
  const list = db.books.map(b => {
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
  });
  res.json({ books: list });
});

app.post('/api/books/import', upload.array('files', 500), async (req, res) => {
  const files = req.files || [];
  if (!files.length) return res.status(400).json({ error: '请选择要导入的文件' });
  const results = [];
  for (const file of files) {
    const decoded = Buffer.from(file.originalname, 'latin1').toString('utf8');
    const displayName = decoded !== file.originalname ? decoded : file.originalname;
    try {
      const r = await importBookFile(file.path, displayName);
      results.push(importResultPayload(displayName, r));
    } catch (err) {
      console.error('[import]', displayName, err);
      results.push({ fileName: displayName, error: err.message });
    } finally {
      try { fs.unlinkSync(file.path); } catch { /* ignore */ }
    }
  }
  res.json({ results });
});

app.post('/api/import/local', async (req, res) => {
  const paths = Array.isArray(req.body?.paths) ? req.body.paths : [];
  const results = [];
  for (const file of paths) {
    if (typeof file !== 'string' || !path.isAbsolute(file) || !fs.existsSync(file)) {
      results.push({ fileName: String(file), error: '文件不存在' });
      continue;
    }
    try {
      const r = await importBookFile(file, path.basename(file));
      results.push(importResultPayload(path.basename(file), r));
    } catch (err) {
      results.push({ fileName: path.basename(file), error: err.message });
    }
  }
  res.json({ results });
});

/** 只做扫描/展开，不解析内容：返回待导入文件清单，由前端逐本发导入请求。 */
app.post('/api/import/plan', async (req, res) => {
  try {
    const plan = await collectImportPlan({
      dir: req.body?.dir,
      paths: Array.isArray(req.body?.paths) ? req.body.paths : undefined,
      recursive: req.body?.recursive !== false
    });
    res.json(plan);
  } catch (err) {
    res.status(err.status || 500).json({ error: err.message });
  }
});

/** 本机文件夹浏览器：不传 path 返回快捷入口与磁盘根，传 path 列出子文件夹。 */
app.get('/api/fs/dirs', async (req, res) => {
  const raw = typeof req.query.path === 'string' ? req.query.path.trim() : '';
  const dirOnly = async (p) => { try { return (await fs.promises.stat(p)).isDirectory(); } catch { return false; } };
  if (!raw) {
    const roots = [];
    const home = os.homedir();
    const shortcuts = [
      ['主目录', home],
      ['桌面', path.join(home, 'Desktop')],
      ['文档', path.join(home, 'Documents')],
      ['下载', path.join(home, 'Downloads')]
    ];
    for (const [name, p] of shortcuts) {
      if (p && await dirOnly(p)) roots.push({ name, path: p, kind: 'shortcut' });
    }
    if (process.platform === 'win32') {
      for (let i = 0; i < 26; i++) {
        const drive = `${String.fromCharCode(65 + i)}:\\`;
        if (await dirOnly(drive)) roots.push({ name: drive, path: drive, kind: 'drive' });
      }
    } else if (await dirOnly('/')) {
      roots.push({ name: '/', path: '/', kind: 'drive' });
    }
    return res.json({ path: '', parent: null, crumbs: [], dirs: roots, root: true });
  }
  if (!path.isAbsolute(raw) || !(await dirOnly(raw))) return res.status(400).json({ error: '文件夹不存在或不可访问' });
  const dir = path.resolve(raw);
  let entries;
  try { entries = await fs.promises.readdir(dir, { withFileTypes: true }); }
  catch (err) { return res.status(400).json({ error: `读取文件夹失败：${err.message}` }); }
  const dirs = [];
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    let ok = entry.isDirectory();
    if (!ok && entry.isSymbolicLink()) {
      try { ok = (await fs.promises.stat(full)).isDirectory(); } catch { ok = false; }
    }
    if (ok) dirs.push({ name: entry.name, path: full, kind: 'dir' });
  }
  dirs.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN', { numeric: true }));
  const parent = path.dirname(dir);
  res.json({ path: dir, parent: parent === dir ? null : parent, crumbs: buildPathCrumbs(dir), dirs, root: false });
});

app.post('/api/import/directory', async (req, res) => {
  const { dir, recursive = true } = req.body || {};
  if (!dir || !path.isAbsolute(dir) || !fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) {
    return res.status(400).json({ error: '请提供有效的绝对目录路径' });
  }
  try {
    const { files } = await collectImportPlan({ dir, recursive });
    const results = [];
    for (const file of files) {
      try {
        const r = await importBookFile(file.path, file.name);
        results.push(importResultPayload(file.name, r));
      } catch (err) {
        results.push({ fileName: file.name, error: err.message });
      }
    }
    res.json({ results });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/books/:id', (req, res) => {
  const book = db.getBook(req.params.id);
  if (!book) return res.status(404).json({ error: '书籍不存在' });
  res.json({ ...book, cover: `/api/books/${book.id}/cover` });
});

// 编辑书籍信息：书名 / 作者 / 阅读状态 / 标签
app.patch('/api/books/:id', (req, res) => {
  const book = db.getBook(req.params.id);
  if (!book) return res.status(404).json({ error: '书籍不存在' });
  const patch = {};
  if (req.body.title !== undefined) {
    const title = String(req.body.title).trim().slice(0, 200);
    if (!title) return res.status(400).json({ error: '书名不能为空' });
    patch.title = title;
  }
  if (req.body.author !== undefined) patch.author = String(req.body.author).trim().slice(0, 120) || '未知作者';
  if (req.body.readingStatus !== undefined) {
    if (!READ_STATUS.includes(req.body.readingStatus)) return res.status(400).json({ error: '无效的阅读状态' });
    patch.readingStatus = req.body.readingStatus;
    if (req.body.readingStatus === 'finished') patch.progress = 1;
    if (req.body.readingStatus === 'unread') {
      patch.progress = 0;
      patch.position = { chapterIndex: 0, spineIndex: 0, scrollRatio: 0, page: 1, zoom: 1.2 };
    }
  }
  if (req.body.tags !== undefined) {
    const raw = Array.isArray(req.body.tags) ? req.body.tags : String(req.body.tags).split(/[,，;；]/);
    patch.tags = [...new Set(raw.map(t => String(t).trim().slice(0, 24)).filter(Boolean))].slice(0, 12);
  }
  if (req.body.description !== undefined) patch.description = String(req.body.description).slice(0, 4000);
  db.updateBook(book.id, patch);
  res.json({ ...book, ...patch, cover: `/api/books/${book.id}/cover` });
});

// 上传自定义封面
app.post('/api/books/:id/cover', coverUpload.single('cover'), (req, res) => {
  const book = db.getBook(req.params.id);
  if (!book) return res.status(404).json({ error: '书籍不存在' });
  if (!req.file) return res.status(400).json({ error: '请选择封面图片' });
  const ext = path.extname(req.file.originalname) || '.jpg';
  const name = `cover-custom${ext}`;
  try {
    ensureDir(getAssetsDir(book.id));
    fs.copyFileSync(req.file.path, path.join(getAssetsDir(book.id), name));
    db.updateBook(book.id, { coverFile: name });
    res.json({ ok: true, cover: `/api/books/${book.id}/cover?v=${Date.now()}` });
  } catch (err) {
    res.status(500).json({ error: err.message });
  } finally {
    try { fs.unlinkSync(req.file.path); } catch { /* ignore */ }
  }
});

// 移除书籍：默认连导入副本一起删除；keepFiles=1 只从书架移除保留文件
app.delete('/api/books/:id', (req, res) => {
  const book = db.getBook(req.params.id);
  if (!book) return res.status(404).json({ error: '书籍不存在' });
  const keepFiles = req.query.keepFiles === '1' || req.query.keepFiles === 'true';
  db.removeBook(book.id);
  if (!keepFiles) {
    try { fs.rmSync(getBookDir(book.id), { recursive: true, force: true }); } catch { /* ignore */ }
  }
  res.json({ ok: true, keepFiles });
});

app.get('/api/books/:id/cover', (req, res) => {
  const book = db.getBook(req.params.id);
  if (!book) return res.status(404).end();
  if (book.coverFile) {
    const target = path.join(getAssetsDir(book.id), book.coverFile);
    if (fs.existsSync(target)) return res.sendFile(target);
  }
  res.type('image/svg+xml').send(makeFallbackCover(book));
});

app.get('/api/books/:id/file', (req, res) => {
  const book = db.getBook(req.params.id);
  if (!book) return res.status(404).end();
  const target = path.join(getBookDir(book.id), `source${path.extname(book.fileName)}`);
  if (!fs.existsSync(target)) return res.status(404).end();
  res.sendFile(target);
});

app.get('/api/books/:id/assets/comic/:name', (req, res) => {
  const book = db.getBook(req.params.id);
  if (!book) return res.status(404).end();
  const target = path.join(getAssetsDir(book.id), 'comic', path.basename(req.params.name));
  if (!fs.existsSync(target)) return res.status(404).end();
  res.sendFile(target);
});

app.get('/api/books/:id/assets/:name', (req, res) => {
  const book = db.getBook(req.params.id);
  if (!book) return res.status(404).end();
  const target = path.join(getAssetsDir(book.id), path.basename(req.params.name));
  if (!fs.existsSync(target)) return res.status(404).end();
  res.sendFile(target);
});

app.get('/api/books/:id/chapter/:index', (req, res) => {
  const book = db.getBook(req.params.id);
  if (!book) return res.status(404).json({ error: '书籍不存在' });
  const index = Number(req.params.index);
  const chapter = book.chapters[index];
  if (!chapter) return res.status(404).json({ error: '章节不存在' });
  if (book.type !== 'reflowable') return res.json({ html: '', css: '', chapter });
  const contents = readContent(book.id);
  const data = contents[chapter.spineIndex] || { html: '', css: '' };
  res.json({ html: data.html, css: data.css, chapter });
});

app.get('/api/books/:id/search', (req, res) => {
  const book = db.getBook(req.params.id);
  if (!book) return res.status(404).json({ error: '书籍不存在' });
  const q = String(req.query.q || '').trim().toLowerCase();
  if (!q) return res.json({ results: [] });
  const results = [];
  const snippet = (text, pos) => text.slice(Math.max(0, pos - 40), pos + q.length + 70).trim();

  if (book.type === 'reflowable') {
    const contents = readContent(book.id);
    for (let i = 0; i < book.chapters.length && results.length < 80; i++) {
      const ch = book.chapters[i];
      const text = stripTags(contents[ch.spineIndex]?.html || '');
      const pos = text.toLowerCase().indexOf(q);
      if (pos >= 0) {
        results.push({ chapterIndex: i, title: ch.title, snippet: snippet(text, pos), position: pos });
      }
    }
  } else if (book.type === 'pdf') {
    const texts = readSearchIndex(book.id);
    for (let i = 0; i < texts.length && results.length < 80; i++) {
      const pos = texts[i].toLowerCase().indexOf(q);
      if (pos >= 0) {
        results.push({ page: i + 1, title: `第 ${i + 1} 页`, snippet: snippet(texts[i], pos) });
      }
    }
  }
  res.json({ results });
});

app.post('/api/books/:id/progress', (req, res) => {
  const book = db.getBook(req.params.id);
  if (!book) return res.status(404).json({ error: '书籍不存在' });
  const progress = Math.min(1, Math.max(0, Number(req.body.progress ?? book.progress)));
  const patch = {
    position: { ...book.position, ...(req.body.position || {}) },
    progress,
    lastReadAt: new Date().toISOString()
  };
  if (!book.readingStatus || book.readingStatus === 'unread') {
    if (progress > 0.005) patch.readingStatus = 'reading';
  }
  // 记录阅读时长统计（按本地日期）
  const seconds = Math.min(120, Math.max(0, Number(req.body.seconds || 0)));
  if (seconds > 0) {
    const d = new Date();
    const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    db.stats.byDay[key] = (db.stats.byDay[key] || 0) + Math.round(seconds);
    db.stats.byBook[book.id] = (db.stats.byBook[book.id] || 0) + Math.round(seconds);
  }
  db.updateBook(book.id, patch);
  res.json({ ok: true, progress: patch.progress, position: patch.position, readingStatus: book.readingStatus });
});

app.post('/api/books/:id/bookmarks', (req, res) => {
  const book = db.getBook(req.params.id);
  if (!book) return res.status(404).json({ error: '书籍不存在' });
  const item = {
    id: newId(),
    chapterIndex: Number(req.body.chapterIndex || 0),
    spineIndex: Number(req.body.spineIndex || 0),
    title: String(req.body.title || ''),
    excerpt: String(req.body.excerpt || '').slice(0, 200),
    scrollRatio: Number(req.body.scrollRatio || 0),
    page: Number(req.body.page || 1),
    createdAt: new Date().toISOString()
  };
  book.bookmarks = book.bookmarks || [];
  book.bookmarks.push(item);
  db.save();
  res.status(201).json(item);
});

app.delete('/api/books/:id/bookmarks/:bid', (req, res) => {
  const book = db.getBook(req.params.id);
  if (!book) return res.status(404).json({ error: '书籍不存在' });
  const item = (book.bookmarks || []).find(b => b.id === req.params.bid);
  if (!item) return res.status(404).json({ error: '书签不存在或已被删除' });
  book.bookmarks = book.bookmarks.filter(b => b.id !== req.params.bid);
  db.save();
  res.json({ ok: true, item });
});

// ---------- 标注 / 笔记：字段规范化（样式、标签、星标、原文锚点） ----------
const HL_COLORS = ['yellow', 'green', 'pink', 'blue', 'purple', 'orange'];
const HL_STYLES = ['highlight', 'underline', 'wavy', 'strike'];
function normalizeTags(raw) {
  const src = Array.isArray(raw) ? raw : (raw === undefined || raw === null ? [] : [raw]);
  const parts = [];
  for (const item of src) {
    for (const p of String(item == null ? '' : item).split(/[,，、;；\n]+/)) parts.push(p);
  }
  const out = [];
  for (const part of parts) {
    const tag = part.replace(/^[#＃\s]+/, '').replace(/\s+/g, ' ').trim().slice(0, 12);
    if (!tag || out.includes(tag)) continue;
    out.push(tag);
    if (out.length >= 6) break;
  }
  return out;
}
function normalizeQuote(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const start = Number(raw.start);
  const end = Number(raw.end);
  if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end <= start || end > 5000000) return null;
  return {
    start: Math.floor(start),
    end: Math.floor(end),
    prefix: String(raw.prefix || '').slice(-32),
    suffix: String(raw.suffix || '').slice(0, 32),
    occurrence: Math.max(0, Math.floor(Number(raw.occurrence) || 0))
  };
}
function normalizeHighlightAnchor(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const ratio = Number(raw.scrollRatio);
  const page = Number(raw.paginatedPage);
  if (!Number.isFinite(ratio) && !Number.isFinite(page)) return null;
  return {
    scrollRatio: Number.isFinite(ratio) ? Math.min(1, Math.max(0, ratio)) : 0,
    paginatedPage: Number.isFinite(page) ? Math.max(0, Math.floor(page)) : 0,
    viewMode: raw.viewMode === 'scroll' ? 'scroll' : 'paginated'
  };
}
function makeHighlightItem(raw) {
  const now = new Date().toISOString();
  const quote = normalizeQuote(raw.quote);
  const item = {
    id: newId(),
    chapterIndex: Number(raw.chapterIndex || 0),
    spineIndex: Number(raw.spineIndex || 0),
    text: String(raw.text || '').slice(0, 2000),
    color: HL_COLORS.includes(raw.color) ? raw.color : 'yellow',
    style: HL_STYLES.includes(raw.style) ? raw.style : 'highlight',
    note: String(raw.note || '').slice(0, 2000),
    tags: normalizeTags(raw.tags),
    starred: Boolean(raw.starred),
    createdAt: raw.createdAt || now,
    updatedAt: raw.createdAt || now
  };
  if (quote) item.quote = quote;
  const anchor = normalizeHighlightAnchor(raw.anchor);
  if (anchor) item.anchor = anchor;
  return item;
}

app.post('/api/books/:id/highlights', (req, res) => {
  const book = db.getBook(req.params.id);
  if (!book) return res.status(404).json({ error: '书籍不存在' });
  const item = makeHighlightItem(req.body || {});
  if (!item.text.trim() && !item.note.trim()) return res.status(400).json({ error: '标注和笔记内容均为空' });
  book.highlights = book.highlights || [];
  book.highlights.push(item);
  db.save();
  res.status(201).json(item);
});

app.patch('/api/books/:id/highlights/:hid', (req, res) => {
  const book = db.getBook(req.params.id);
  if (!book) return res.status(404).json({ error: '书籍不存在' });
  const item = (book.highlights || []).find(h => h.id === req.params.hid);
  if (!item) return res.status(404).json({ error: '标注不存在' });
  if (req.body.note !== undefined) item.note = String(req.body.note).slice(0, 2000);
  if (req.body.color !== undefined) {
    if (!HL_COLORS.includes(req.body.color)) return res.status(400).json({ error: '无效的标注颜色' });
    item.color = req.body.color;
  }
  if (req.body.style !== undefined) {
    if (!HL_STYLES.includes(req.body.style)) return res.status(400).json({ error: '无效的标注样式' });
    item.style = req.body.style;
  }
  if (req.body.tags !== undefined) item.tags = normalizeTags(req.body.tags);
  if (req.body.starred !== undefined) item.starred = Boolean(req.body.starred);
  if (req.body.quote !== undefined) {
    const q = normalizeQuote(req.body.quote);
    if (q) item.quote = q; else delete item.quote;
  }
  if (req.body.anchor !== undefined) {
    const anchor = normalizeHighlightAnchor(req.body.anchor);
    if (anchor) item.anchor = anchor; else delete item.anchor;
  }
  if (req.body.text !== undefined) item.text = String(req.body.text).slice(0, 2000);
  if (!item.text.trim() && !item.note.trim()) return res.status(400).json({ error: '标注和笔记内容均为空' });
  item.updatedAt = new Date().toISOString();
  db.save();
  res.json(item);
});

app.delete('/api/books/:id/highlights/:hid', (req, res) => {
  const book = db.getBook(req.params.id);
  if (!book) return res.status(404).json({ error: '书籍不存在' });
  const item = (book.highlights || []).find(h => h.id === req.params.hid);
  if (!item) return res.status(404).json({ error: '标注不存在或已被删除' });
  book.highlights = book.highlights.filter(h => h.id !== req.params.hid);
  db.save();
  res.json({ ok: true, item });
});

// 批量删除：清空全部或勾选多条时使用
app.post('/api/books/:id/highlights/bulk-delete', (req, res) => {
  const book = db.getBook(req.params.id);
  if (!book) return res.status(404).json({ error: '书籍不存在' });
  const ids = Array.isArray(req.body.ids) ? new Set(req.body.ids.map(String)) : null;
  const removed = (book.highlights || []).filter(h => !ids || ids.has(h.id));
  book.highlights = (book.highlights || []).filter(h => !removed.includes(h));
  db.save();
  res.json({ ok: true, items: removed });
});

// 批量修改（标星 / 取消标星 / 批量改样式或颜色）
app.post('/api/books/:id/highlights/bulk-patch', (req, res) => {
  const book = db.getBook(req.params.id);
  if (!book) return res.status(404).json({ error: '书籍不存在' });
  const ids = Array.isArray(req.body.ids) ? new Set(req.body.ids.map(String)) : null;
  if (!ids || !ids.size) return res.status(400).json({ error: '请选择要修改的标注' });
  const body = req.body.patch || {};
  const patch = {};
  if (body.starred !== undefined) patch.starred = Boolean(body.starred);
  if (body.tags !== undefined) patch.tags = normalizeTags(body.tags);
  if (body.color !== undefined && HL_COLORS.includes(body.color)) patch.color = body.color;
  if (body.style !== undefined && HL_STYLES.includes(body.style)) patch.style = body.style;
  if (!Object.keys(patch).length) return res.status(400).json({ error: '没有可更新的字段' });
  const items = [];
  for (const h of book.highlights || []) {
    if (!ids.has(h.id)) continue;
    Object.assign(h, patch);
    h.updatedAt = new Date().toISOString();
    items.push(h);
  }
  db.save();
  res.json({ ok: true, items });
});

// 撤销删除：恢复条目原本的 id、样式、标签、星标与时间
app.post('/api/books/:id/highlights/restore', (req, res) => {
  const book = db.getBook(req.params.id);
  if (!book) return res.status(404).json({ error: '书籍不存在' });
  const items = Array.isArray(req.body.items) ? req.body.items : (req.body.item ? [req.body.item] : []);
  if (!items.length) return res.status(400).json({ error: '没有可恢复的标注' });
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
  db.save();
  res.json({ ok: true, items: restored });
});

// ---------- 全库搜索（书名 / 作者 / 标签 / 笔记 / 正文片段） ----------
app.get('/api/library/search', (req, res) => {
  const q = String(req.query.q || '').trim();
  if (!q) return res.json({ books: [], notes: [], hits: [] });
  const lower = q.toLowerCase();
  const makeSnippet = (text, pos) => text.slice(Math.max(0, pos - 36), pos + q.length + 64).trim();
  const books = db.books
    .filter(b => `${b.title || ''} ${b.author || ''} ${(b.tags || []).join(' ')} ${b.fileName || ''}`.toLowerCase().includes(lower))
    .slice(0, 20)
    .map(bookSummary);
  const notes = [];
  for (const b of db.books) {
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
  for (const b of db.books) {
    if (hits.length >= 60) break;
    if (b.type === 'reflowable') {
      let contents = [];
      try { contents = readContent(b.id); } catch { continue; }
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
      let texts = [];
      try { texts = readSearchIndex(b.id); } catch { continue; }
      for (let i = 0; i < texts.length && hits.length < 60; i++) {
        const pos = (texts[i] || '').toLowerCase().indexOf(lower);
        if (pos >= 0) {
          hits.push({
            bookId: b.id, bookTitle: b.title, kind: 'pdf',
            page: i + 1, title: `第 ${i + 1} 页`, snippet: makeSnippet(texts[i], pos)
          });
        }
      }
    }
  }
  res.json({ books, notes: notes.slice(0, 40), hits });
});

// ---------- 划词查词（服务端聚合汉典 / 有道，前端只负责渲染） ----------
app.get('/api/dict', async (req, res) => {
  const raw = String(req.query.q || '').trim().slice(0, 80);
  if (!raw) return res.status(400).json({ error: '请输入要查询的字词' });
  try {
    const result = await lookupDict(raw);
    res.json(result);
  } catch (err) {
    if (err && err.status) return res.status(err.status).json({ error: err.message });
    res.status(502).json({ error: `词典查询失败：${err?.message || '未知错误'}` });
  }
});

// 发音代理：只允许汉典音频与有道发音接口，避免成为开放代理
app.get('/api/dict/audio', async (req, res) => {
  const u = String(req.query.u || '');
  if (!/^https:\/\//.test(u)) return res.status(400).end();
  try {
    const out = await fetchAudio(u);
    if (!out) return res.status(404).end();
    res.set('Content-Type', out.type);
    res.set('Cache-Control', 'public, max-age=86400');
    res.send(out.buf);
  } catch {
    res.status(502).end();
  }
});

// ---------- 阅读统计 ----------
app.get('/api/stats', (req, res) => {
  const stats = db.stats || { byDay: {}, byBook: {} };
  const dayKey = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const now = new Date();
  const today = dayKey(now);
  const days = [];
  for (let i = 29; i >= 0; i--) {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - i);
    const key = dayKey(d);
    days.push({ date: key, label: `${d.getMonth() + 1}/${d.getDate()}`, seconds: stats.byDay[key] || 0 });
  }
  const totalSeconds = Object.values(stats.byDay).reduce((s, v) => s + (Number(v) || 0), 0);
  let streak = 0;
  const cursor = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  if (!stats.byDay[today]) cursor.setDate(cursor.getDate() - 1);
  while (stats.byDay[dayKey(cursor)] > 0) {
    streak++;
    cursor.setDate(cursor.getDate() - 1);
  }
  const weekSeconds = days.slice(-7).reduce((s, d) => s + d.seconds, 0);
  const books = db.books.map(b => ({
    id: b.id, title: b.title, author: b.author,
    seconds: stats.byBook[b.id] || 0,
    progress: b.progress || 0,
    readingStatus: b.readingStatus || (b.progress >= 0.995 ? 'finished' : b.progress > 0 ? 'reading' : 'unread')
  }));
  const topBooks = books.filter(b => b.seconds > 0).sort((a, b) => b.seconds - a.seconds).slice(0, 6);
  const finished = books.filter(b => b.readingStatus === 'finished');
  res.json({
    today, days, totalSeconds, weekSeconds, todaySeconds: stats.byDay[today] || 0,
    streak, bookCount: books.length,
    readingCount: books.filter(b => b.readingStatus === 'reading').length,
    finishedCount: finished.length,
    finishedBooks: finished.slice(0, 8),
    topBooks
  });
});

// ---------- 备份 / 恢复 ----------
function copyDirRecursive(src, dest) {
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const from = path.join(src, entry.name);
    const to = path.join(dest, entry.name);
    if (entry.isDirectory()) copyDirRecursive(from, to);
    else if (entry.isFile()) fs.copyFileSync(from, to);
  }
}
function buildBackupBuffer() {
  const zip = new AdmZip();
  const dataDir = getDataDir();
  const dbFile = path.join(dataDir, 'db.json');
  if (fs.existsSync(dbFile)) zip.addLocalFile(dbFile);
  if (fs.existsSync(BOOKS_DIR)) zip.addLocalFolder(BOOKS_DIR, 'books');
  return zip.toBuffer();
}
function restoreFromBackupBuffer(buffer) {
  const zip = new AdmZip(buffer);
  const dbEntry = zip.getEntry('db.json');
  if (!dbEntry) throw new Error('备份文件缺少 db.json，可能不是墨阅备份');
  const parsed = JSON.parse(zip.readAsText(dbEntry));
  if (!parsed || !Array.isArray(parsed.books)) throw new Error('备份中的书库数据格式不正确');
  const dataDir = getDataDir();
  const tmpDir = path.join(dataDir, 'tmp', `restore-${Date.now()}`);
  ensureDir(tmpDir);
  zip.extractAllTo(tmpDir, true);
  // 先完整解压 / 复制到暂存目录，再与当前书库交换目录，避免中途失败把原书库清空
  const srcBooks = path.join(tmpDir, 'books');
  const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const staging = path.join(dataDir, `books.restore-${stamp}`);
  const oldDir = path.join(dataDir, `books.old-${stamp}`);
  let movedOld = false;
  try {
    if (fs.existsSync(srcBooks)) copyDirRecursive(srcBooks, staging);
    else ensureDir(staging);
    if (fs.existsSync(BOOKS_DIR)) {
      fs.renameSync(BOOKS_DIR, oldDir);
      movedOld = true;
    }
    fs.renameSync(staging, BOOKS_DIR);
    fs.copyFileSync(path.join(tmpDir, 'db.json'), path.join(dataDir, 'db.json'));
  } catch (err) {
    try { if (movedOld && !fs.existsSync(BOOKS_DIR)) fs.renameSync(oldDir, BOOKS_DIR); } catch { /* ignore */ }
    try { fs.rmSync(staging, { recursive: true, force: true }); } catch { /* ignore */ }
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* ignore */ }
    throw err;
  }
  try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* ignore */ }
  if (movedOld) { try { fs.rmSync(oldDir, { recursive: true, force: true }); } catch { /* ignore */ } }
  initDb(dataDir);
  return { books: db.books.length, settings: Object.keys(db.settings).length };
}
app.get('/api/backup/export', (req, res) => {
  try {
    const buf = buildBackupBuffer();
    const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, '');
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', `attachment; filename="inkreader-backup-${stamp}.zip"`);
    res.send(buf);
  } catch (err) {
    res.status(500).json({ error: `导出失败：${err.message}` });
  }
});
app.post('/api/backup/import', backupUpload.single('backup'), (req, res) => {
  if (!req.file) return res.status(400).json({ error: '请选择备份文件' });
  try {
    const result = restoreFromBackupBuffer(fs.readFileSync(req.file.path));
    res.json({ ok: true, ...result });
  } catch (err) {
    res.status(400).json({ error: `恢复失败：${err.message}` });
  } finally {
    try { fs.unlinkSync(req.file.path); } catch { /* ignore */ }
  }
});
app.get('/api/backup/auto', (req, res) => {
  res.json({ backups: listAutoBackups(), intervalMinutes: 5, keep: 8 });
});
app.post('/api/backup/auto-create', (req, res) => {
  res.json({ ok: true, backups: createAutoBackup() });
});
app.post('/api/backup/auto-restore', (req, res) => {
  try {
    const name = String(req.body?.name || '');
    if (!/^db-\d{14}\.json$/.test(name) || !listAutoBackups().some(b => b.name === name)) {
      return res.status(404).json({ error: '自动快照不存在' });
    }
    const dataDir = getDataDir();
    fs.copyFileSync(path.join(dataDir, 'auto-backups', name), path.join(dataDir, 'db.json'));
    initDb(dataDir);
    res.json({ ok: true, books: db.books.length });
  } catch (err) {
    res.status(500).json({ error: `自动快照恢复失败：${err.message}` });
  }
});
app.post('/api/backup/webdav-upload', async (req, res) => {
  try {
    const buf = buildBackupBuffer();
    const base = String(req.body?.url || '').trim().replace(/\/+$/, '');
    if (!/^https?:\/\//i.test(base)) return res.status(400).json({ error: '请填写有效的 WebDAV 地址（http/https）' });
    const target = `${base}/inkreader-backup.zip`;
    const auth = req.body?.user ? 'Basic ' + Buffer.from(`${req.body.user}:${req.body.pass || ''}`).toString('base64') : undefined;
    const r = await fetch(target, { method: 'PUT', body: buf, headers: { ...(auth ? { Authorization: auth } : {}), 'Content-Type': 'application/zip' } });
    if (!r.ok && r.status !== 201 && r.status !== 204) throw new Error(`服务器返回 ${r.status}`);
    res.json({ ok: true, size: buf.length });
  } catch (err) {
    res.status(500).json({ error: `上传失败：${err.message}` });
  }
});
app.post('/api/backup/webdav-restore', async (req, res) => {
  try {
    const base = String(req.body?.url || '').trim().replace(/\/+$/, '');
    if (!/^https?:\/\//i.test(base)) return res.status(400).json({ error: '请填写有效的 WebDAV 地址（http/https）' });
    const auth = req.body?.user ? 'Basic ' + Buffer.from(`${req.body.user}:${req.body.pass || ''}`).toString('base64') : undefined;
    const r = await fetch(`${base}/inkreader-backup.zip`, { headers: auth ? { Authorization: auth } : {} });
    if (!r.ok) throw new Error(`服务器返回 ${r.status}`);
    const result = restoreFromBackupBuffer(Buffer.from(await r.arrayBuffer()));
    res.json({ ok: true, ...result });
  } catch (err) {
    res.status(500).json({ error: `云端恢复失败：${err.message}` });
  }
});
function syncKey(b) { return b.fileHash || `${b.fileName}:${b.fileSize}`; }
function syncRecord(b) {
  return {
    fileName: b.fileName, fileSize: b.fileSize || 0, fileHash: b.fileHash || '',
    progress: b.progress || 0, readingStatus: b.readingStatus || 'unread', lastReadAt: b.lastReadAt || null,
    position: b.position || {}, tags: b.tags || [], bookmarks: b.bookmarks || [], highlights: b.highlights || [], updatedAt: new Date().toISOString()
  };
}
function remoteFileUrl(base, r) {
  const ext = (/^\.[a-z0-9]{1,8}$/i.exec(path.extname(String(r.fileName || ''))) || [''])[0];
  return `${base}/inkreader-files/${r.fileHash}${ext}`;
}
function localSourcePath(b) {
  try {
    const dir = getBookDir(b.id);
    const name = fs.readdirSync(dir).find(n => /^source\.[^.]+$/i.test(n));
    return name ? path.join(dir, name) : null;
  } catch { return null; }
}
function applyRemoteMetadata(b, r) {
  if (!r) return;
  b.progress = r.progress ?? b.progress; b.readingStatus = r.readingStatus || b.readingStatus;
  b.lastReadAt = r.lastReadAt || b.lastReadAt; b.position = r.position || b.position;
  b.tags = [...new Set([...(b.tags || []), ...(r.tags || [])])];
  b.bookmarks = mergeById(b.bookmarks || [], r.bookmarks || []).sort((a, c) => String(a.createdAt || '').localeCompare(String(c.createdAt || '')));
  b.highlights = mergeById(b.highlights || [], r.highlights || []);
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
app.post('/api/backup/webdav-sync', async (req, res) => {
  try {
    const base = String(req.body?.url || '').trim().replace(/\/+$/, '');
    if (!/^https?:\/\//i.test(base)) return res.status(400).json({ error: '请填写有效的 WebDAV 地址（http/https）' });
    const target = `${base}/inkreader-sync.json`;
    const auth = req.body?.user ? 'Basic ' + Buffer.from(`${req.body.user}:${req.body.pass || ''}`).toString('base64') : undefined;
    const headers = auth ? { Authorization: auth } : {};
    let remote = { version: 1, books: {} };
    const get = await fetch(target, { headers });
    if (get.ok) {
      try { remote = await get.json(); } catch { remote = { version: 1, books: {} }; }
    } else if (get.status !== 404) throw new Error(`读取远端失败：HTTP ${get.status}`);
    if (!remote || typeof remote.books !== 'object') remote = { version: 1, books: {} };
    const remoteMap = remote.books && !Array.isArray(remote.books) ? remote.books : {};
    const next = { ...remoteMap };
    const deleted = { ...(remote.deleted && typeof remote.deleted === 'object' ? remote.deleted : {}) };
    for (const [key, time] of Object.entries(db.tombstones || {})) {
      if (!deleted[key] || String(time) > String(deleted[key])) {
        const revived = remoteMap[key] && Date.parse(remoteMap[key].updatedAt || 0) > Date.parse(time);
        if (!revived) deleted[key] = time;
      }
    }
    const removed = new Set();
    const localKeys = new Set();
    let matched = 0, updated = 0, removedCount = 0, uploaded = 0, downloaded = 0;
    for (const b of db.books) {
      const key = syncKey(b); const r = remoteMap[key];
      localKeys.add(key);
      const activity = Math.max(
        Date.parse(b.addedAt || 0) || 0, Date.parse(b.lastReadAt || 0) || 0,
        ...(b.highlights || []).map(h => Date.parse(h.updatedAt || h.createdAt || 0) || 0),
        ...(b.bookmarks || []).map(x => Date.parse(x.createdAt || 0) || 0)
      );
      if (deleted[key] && activity <= Date.parse(deleted[key])) {
        removed.add(b.id); removedCount++; delete next[key]; continue;
      }
      if (deleted[key]) delete deleted[key];
      if (r) {
        matched++;
        const localNew = String(b.lastReadAt || '') >= String(r.lastReadAt || '');
        if (!localNew) {
          b.progress = r.progress ?? b.progress; b.readingStatus = r.readingStatus || b.readingStatus;
          b.lastReadAt = r.lastReadAt || b.lastReadAt; b.position = r.position || b.position; updated++;
        }
        b.tags = [...new Set([...(b.tags || []), ...(r.tags || [])])];
        b.bookmarks = mergeById(b.bookmarks || [], r.bookmarks || []).sort((a, c) => String(a.createdAt || '').localeCompare(String(c.createdAt || '')));
        b.highlights = mergeById(b.highlights || [], r.highlights || []);
      }
      let stored = Boolean(r?.stored);
      if (b.fileHash && !stored) {
        const src = localSourcePath(b);
        if (src) {
          const up = await fetch(remoteFileUrl(base, { ...syncRecord(b), fileHash: b.fileHash, fileName: b.fileName }), { method: 'PUT', headers: { ...headers, 'Content-Type': 'application/octet-stream' }, body: fs.readFileSync(src) });
          if (!up.ok && up.status !== 201 && up.status !== 204) throw new Error(`上传原文件失败：HTTP ${up.status}`);
          stored = true; uploaded++;
        }
      }
      next[key] = { ...syncRecord(b), stored };
    }
    const kept = db.books.filter(b => !removed.has(b.id));
    db.books.splice(0, db.books.length, ...kept);
    for (const key of Object.keys(next)) if (!localKeys.has(key) && deleted[key]) delete next[key];
    // 仅在远端确实保存了原文件且本机没有同内容书籍时，自动下载并导入。
    for (const r of Object.values(next)) {
      if (!r?.stored || !r.fileHash || r.fileHash.length < 32 || db.books.some(b => b.fileHash === r.fileHash)) continue;
      const down = await fetch(remoteFileUrl(base, r), { headers });
      if (!down.ok) continue;
      const temp = path.join(getDataDir(), 'tmp', `sync-${crypto.randomBytes(6).toString('hex')}${path.extname(r.fileName || '')}`);
      ensureDir(path.dirname(temp));
      fs.writeFileSync(temp, Buffer.from(await down.arrayBuffer()));
      try {
        const imported = await importBookFile(temp, r.fileName || `synced-${r.fileHash}`.slice(0, 60));
        if (!imported.skipped) { applyRemoteMetadata(imported.book, r); downloaded++; }
      } finally { try { fs.unlinkSync(temp); } catch { /* ignore */ } }
    }
    const cutoff = Date.now() - 180 * 24 * 3600 * 1000;
    for (const [key, time] of Object.entries(deleted)) if (Date.parse(time) < cutoff) delete deleted[key];
    db.setTombstones(deleted);
    db.save();
    const payload = JSON.stringify({ version: 1, updatedAt: new Date().toISOString(), books: next, deleted });
    const put = await fetch(target, { method: 'PUT', headers: { ...headers, 'Content-Type': 'application/json; charset=utf-8' }, body: payload });
    if (!put.ok && put.status !== 201 && put.status !== 204) throw new Error(`写入远端失败：HTTP ${put.status}`);
    res.json({ ok: true, matched, updated, removed: removedCount, uploaded, downloaded, remoteOnly: Object.keys(next).filter(k => !db.books.some(b => syncKey(b) === k)).length });
  } catch (err) { res.status(500).json({ error: `增量同步失败：${err.message}` }); }
});

// ---------- 检查更新（读取可配置的 JSON 更新源） ----------
async function fetchJsonWithTimeout(url, ms = 6500) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms);
  try {
    const r = await fetch(url, { signal: ctrl.signal, headers: { 'User-Agent': 'Mozilla/5.0 InkReader' } });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return await r.json();
  } finally {
    clearTimeout(timer);
  }
}
app.get('/api/update/check', async (req, res) => {
  const url = String(db.settings.updateUrl || '').trim();
  if (!url) return res.json({ current: PKG_VERSION, hasUpdate: false, configured: false });
  try {
    const info = await fetchJsonWithTimeout(url, 8000);
    const latest = String(info.version || '').trim();
    const cmp = (a, b) => {
      const pa = a.split('.').map(Number), pb = b.split('.').map(Number);
      for (let i = 0; i < 3; i++) { if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) - (pb[i] || 0); }
      return 0;
    };
    res.json({
      current: PKG_VERSION, configured: true,
      latest: latest || PKG_VERSION,
      hasUpdate: Boolean(latest) && cmp(latest, PKG_VERSION) > 0,
      url: info.url || '', notes: info.notes || ''
    });
  } catch (err) {
    res.status(502).json({ error: `检查更新失败：${err.message}` });
  }
});

app.get('/api/settings', (req, res) => res.json(db.settings));
app.put('/api/settings', (req, res) => res.json(db.updateSettings(req.body || {})));

app.use((err, req, res, next) => {
  console.error('[server]', err);
  if (err instanceof multer.MulterError) {
    return res.status(400).json({ error: err.code === 'LIMIT_FILE_SIZE' ? '文件超过 300MB 限制' : err.message });
  }
  res.status(500).json({ error: err.message || '服务器错误' });
});

export function startServer({ port = Number(process.env.PORT || 3000), dataDir } = {}) {
  initDb(dataDir);
  return repairBrokenReflowableBooks().then(() => new Promise((resolve, reject) => {
    const server = app.listen(port, '127.0.0.1', () => {
      const actualPort = server.address().port;
      console.log(`\n  电子书阅读器已启动: http://localhost:${actualPort}`);
      console.log(`  支持格式: ${SUPPORTED_EXTENSIONS.join(', ')}`);
      console.log(`  数据目录: ${getDataDir()}\n`);
      resolve({ server, port: actualPort });
    });
    server.on('error', reject);
  }));
}

/** 修复旧版解析器留下的“0 章节”记录：从已落盘的 source 原文件重新解析，不触碰阅读进度和笔记。 */
async function repairBrokenReflowableBooks() {
  for (const book of db.books) {
    if (book?.type !== 'reflowable') continue;
    const isMobi = /^(mobi|azw|azw3)$/i.test(String(book.format || '')) || /\.(mobi|azw|azw3)$/i.test(String(book.fileName || ''));
    // 已导入过的图片型 MOBI：无需重新导入，直接从章节缓存升级为漫画模式。
    if (isMobi) {
      try {
        const cached = JSON.parse(fs.readFileSync(getContentFile(book.id), 'utf8'));
        const pages = imageOnlyMobiPages(cached, book.id);
        if (pages) {
          applyMobiComicConversion(book, pages);
          db.save();
          console.log(`[repair] 已将图片型 MOBI 升级为漫画模式：${book.title || book.fileName}（${pages.length} 页）`);
          continue;
        }
      } catch { /* 缓存缺失时继续走损坏记录重解析 */ }
    }
    if (Array.isArray(book.chapters) && book.chapters.length) continue;
    try {
      const dir = getBookDir(book.id);
      const stored = fs.existsSync(dir) ? fs.readdirSync(dir).find(n => /^source\.[^.]+$/i.test(n)) : null;
      if (!stored) continue;
      const storedPath = path.join(dir, stored);
      const assetsDir = getAssetsDir(book.id);
      ensureDir(assetsDir);
      const fileName = book.fileName || stored.replace(/^source/, 'book');
      const parsed = await parseBook(storedPath, { bookId: book.id, assetsDir, filePath: storedPath, originalName: fileName });
      if (parsed.type !== 'reflowable' || !parsed.chapters?.length) continue;
      const contents = [];
      for (let i = 0; i < parsed.spineCount; i++) contents.push(await parsed.loadSpineChapter(i));
      const mobiPages = isMobi ? imageOnlyMobiPages(contents, book.id) : null;
      if (mobiPages) {
        applyMobiComicConversion(book, mobiPages);
      } else {
        fs.writeFileSync(getContentFile(book.id), JSON.stringify(contents));
        const first = parsed.chapters[0];
        Object.assign(book, parsed.meta || {}, {
          type: parsed.type,
          chapters: parsed.chapters,
          chapterCount: parsed.chapters.length,
          coverFile: parsed.resolveCover?.() || parsed.coverFile || book.coverFile || null,
          position: { ...(book.position || {}), chapterIndex: 0, spineIndex: first?.spineIndex ?? 0 }
        });
      }
      db.save();
      console.log(mobiPages
        ? `[repair] 已恢复并升级图片型 MOBI：${book.title || fileName}（${mobiPages.length} 页）`
        : `[repair] 已恢复 0 章节书籍：${book.title || fileName}（${parsed.chapters.length} 章）`);
    } catch (err) {
      console.warn(`[repair] 修复书籍 ${book.id} 失败：`, err?.message || err);
    }
  }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) startServer();
