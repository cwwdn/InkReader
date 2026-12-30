import fs from 'node:fs';
import path from 'node:path';
import { ensureDir } from './utils.js';

let DATA_DIR = path.resolve(process.cwd(), 'data');
let DB_FILE = path.join(DATA_DIR, 'db.json');
export let BOOKS_DIR = path.join(DATA_DIR, 'books');

export function getDataDir() {
  return DATA_DIR;
}

const DEFAULT_SETTINGS = {
  theme: 'light',          // light | sepia | green | cyan | rose | gray | dark | darkgreen
  customBg: '',            // 自定义书页底色 #rrggbb，空则跟随主题
  pageEffect: 'flip',      // flip | fade | slide | none
  pdfTrim: false,          // 自动裁剪 PDF 页面空白边缘
  pdfFlow: 'single',       // single | continuous（PDF 纵向连续滚动）
  webdavAuto: false,       // WebDAV 自动增量同步进度与笔记
  customFontName: '',
  fontSize: 18,
  lineHeight: 1.85,
  fontFamily: 'serif',     // serif | sans | kai
  contentWidth: 760,
  paragraphSpacing: 0.9,
  viewMode: 'scroll',      // scroll | paginated
  pageMode: 'spread',      // single | spread
  coverSingle: true,       // 双页时封面/首页单独成页
  comicDirection: 'ltr',   // ltr | rtl（日漫右翻）
  indent: true,            // 首行缩进
  pageMargin: 28,          // 页边距 px
  brightness: 100,         // 阅读亮度 60~120%
  autoScrollSpeed: 28,     // 自动滚屏速度 px/s
  showStatusBar: true,
  ttsRate: 1,
  themeAuto: 'off',        // off | system | schedule
  themeDay: 'light',       // 白天主题
  themeNight: 'dark',      // 夜间主题
  shelfTheme: 'wood',      // 书架外观：wood | classic | ink | frost | cream | celadon | midnight | amber
  shortcuts: {},           // 自定义快捷键 { action: combo }
  closeToTray: false,      // 关闭窗口时最小化到托盘
  updateUrl: '',           // 可选：更新检查地址（JSON: {version,url,notes}）
  webdavUrl: '',
  webdavUser: '',
  webdavPass: ''
};

const DEFAULT_STATS = { byDay: {}, byBook: {} };

let state = { books: [], settings: { ...DEFAULT_SETTINGS }, stats: { ...DEFAULT_STATS }, tombstones: {} };
let writeQueue = Promise.resolve();
let lastAutoBackupAt = 0;
const AUTO_BACKUP_INTERVAL = 5 * 60 * 1000;
const AUTO_BACKUP_KEEP = 8;

function writeAutoSnapshot(snapshot) {
  try {
    const dir = path.join(DATA_DIR, 'auto-backups');
    ensureDir(dir);
    const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
    fs.writeFileSync(path.join(dir, `db-${stamp}.json`), snapshot, 'utf8');
    const files = fs.readdirSync(dir).filter(n => /^db-\d{14}\.json$/.test(n)).sort();
    while (files.length > AUTO_BACKUP_KEEP) {
      try { fs.unlinkSync(path.join(dir, files.shift())); } catch { /* ignore */ }
    }
  } catch (err) { console.warn('[db] 自动快照失败:', err.message); }
}
function maybeAutoSnapshot(snapshot) {
  const now = Date.now();
  if (now - lastAutoBackupAt < AUTO_BACKUP_INTERVAL) return;
  lastAutoBackupAt = now;
  writeAutoSnapshot(snapshot);
}
export function listAutoBackups() {
  try {
    const dir = path.join(DATA_DIR, 'auto-backups');
    return fs.readdirSync(dir).filter(n => /^db-\d{14}\.json$/.test(n)).sort().reverse().map(name => {
      const st = fs.statSync(path.join(dir, name));
      return { name, size: st.size, time: st.mtime.toISOString() };
    });
  } catch { return []; }
}
export function createAutoBackup() {
  const snapshot = JSON.stringify(state, null, 2);
  lastAutoBackupAt = Date.now();
  writeAutoSnapshot(snapshot);
  return listAutoBackups();
}

export function initDb(dataDir) {
  if (dataDir) {
    DATA_DIR = path.resolve(dataDir);
    DB_FILE = path.join(DATA_DIR, 'db.json');
    BOOKS_DIR = path.join(DATA_DIR, 'books');
  }
  ensureDir(DATA_DIR);
  ensureDir(BOOKS_DIR);
  lastAutoBackupAt = 0;
  if (fs.existsSync(DB_FILE)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
      state = {
        books: Array.isArray(parsed.books) ? parsed.books : [],
        settings: { ...DEFAULT_SETTINGS, ...(parsed.settings || {}) },
        stats: {
          byDay: { ...(parsed.stats?.byDay || {}) },
          byBook: { ...(parsed.stats?.byBook || {}) }
        },
        tombstones: { ...(parsed.tombstones || {}) }
      };
    } catch (err) {
      console.warn('[db] 读取数据库失败，使用空库:', err.message);
    }
  }
  save();
}

export function save() {
  const snapshot = JSON.stringify(state, null, 2);
  const targetFile = DB_FILE;
  maybeAutoSnapshot(snapshot);
  writeQueue = writeQueue.then(() => {
    const tmp = targetFile + '.tmp';
    fs.writeFileSync(tmp, snapshot, 'utf8');
    fs.renameSync(tmp, targetFile);
  }).catch(err => console.error('[db] 保存失败:', err));
  return writeQueue;
}

export const db = {
  get books() { return state.books; },
  get settings() { return state.settings; },
  get stats() { return state.stats; },
  get tombstones() { return state.tombstones; },
  setTombstones(map) { state.tombstones = { ...(map || {}) }; },
  save,
  getBook(id) { return state.books.find(b => b.id === id); },
  addBook(book) {
    state.books.unshift(book);
    save();
    return book;
  },
  removeBook(id) {
    const idx = state.books.findIndex(b => b.id === id);
    if (idx >= 0) {
      const b = state.books[idx];
      const key = b.fileHash || `${b.fileName}:${b.fileSize}`;
      state.tombstones = { ...state.tombstones, [key]: new Date().toISOString() };
      const cutoff = Date.now() - 180 * 24 * 3600 * 1000;
      for (const [k, t] of Object.entries(state.tombstones)) if (Date.parse(t) < cutoff) delete state.tombstones[k];
      state.books.splice(idx, 1);
    }
    save();
  },
  updateBook(id, patch) {
    const book = this.getBook(id);
    if (!book) return null;
    Object.assign(book, patch);
    save();
    return book;
  },
  updateSettings(patch) {
    Object.assign(state.settings, patch);
    save();
    return state.settings;
  }
};
