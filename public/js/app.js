import { api } from './api.js';
import { Reader, readerFontValue } from './reader.js';

const $ = (id) => document.getElementById(id);
const COMPACT_LAYOUT_QUERY = '(max-width: 900px), (hover: none) and (pointer: coarse) and (max-width: 1200px)';
const usesCompactLayout = () => Boolean(window.matchMedia?.(COMPACT_LAYOUT_QUERY).matches);
const THEME_NAMES = {
  light: '纸白', sepia: '米黄护眼', green: '豆沙绿', cyan: '天青',
  rose: '淡粉', gray: '浅灰', ivory: '象牙白', lavender: '藕荷',
  dark: '夜间', darkgreen: '墨绿夜读', nightblue: '藏蓝夜读', oled: '纯黑省电'
};
const THEME_ORDER = ['light', 'sepia', 'green', 'cyan', 'rose', 'gray', 'ivory', 'lavender', 'dark', 'darkgreen', 'nightblue', 'oled'];
// 书架外观主题（只作用于书架与界面，不改变阅读背景）
const SHELF_THEMES = [
  { id: 'wood', name: '古木书阁', desc: '实木书架 · 暖光藏书', tone: 'dark',
    swatch: { bg: '#2b1a10', top: '#1d120b', c1: '#d9a05b', c2: '#8a4b2f', c3: '#c9b08a', accent: '#d9a05b' } },
  { id: 'classic', name: '经典原木', desc: '清爽留白 · 原有风格', tone: 'light',
    swatch: { bg: '#f5f3ee', top: '#ffffff', c1: '#3f6b5c', c2: '#c7a677', c3: '#61728f', accent: '#2f6b59' } },
  { id: 'ink', name: '宣纸墨韵', desc: '文人书房 · 朱砂点睛', tone: 'light',
    swatch: { bg: '#f1ebdf', top: '#fbf7ef', c1: '#b23a2b', c2: '#445242', c3: '#8a7558', accent: '#b23a2b' } },
  { id: 'frost', name: '晨雾玻璃', desc: '磨砂柔光 · 靛蓝点题', tone: 'light',
    swatch: { bg: '#e8ecfa', top: '#ffffff', c1: '#6b74ff', c2: '#ffb8a8', c3: '#8fe0cd', accent: '#5b5bd6' } },
  { id: 'cream', name: '奶油报刊', desc: '暖白纸感 · 陶土点缀', tone: 'light',
    swatch: { bg: '#f6efe2', top: '#fdf9f1', c1: '#c0562b', c2: '#2a2118', c3: '#d8b98a', accent: '#c0562b' } },
  { id: 'celadon', name: '青瓷松烟', desc: '清雅青瓷 · 松绿留白', tone: 'light',
    swatch: { bg: '#e6efea', top: '#f4faf7', c1: '#1f6f63', c2: '#6fa898', c3: '#b7d2c5', accent: '#1f6f63' } },
  { id: 'midnight', name: '午夜靛蓝', desc: '深邃夜读 · 流金细节', tone: 'dark',
    swatch: { bg: '#0c1226', top: '#131b31', c1: '#e2b566', c2: '#5c6fd6', c3: '#a06ad0', accent: '#e2b566' } },
  { id: 'amber', name: '琥珀书房', desc: '深棕皮革 · 暖光琥珀', tone: 'dark',
    swatch: { bg: '#1a130e', top: '#221913', c1: '#e09a4e', c2: '#a8552f', c3: '#d6b88c', accent: '#e09a4e' } }
];
const SHELF_THEME_IDS = SHELF_THEMES.map(t => t.id);
const STATUS_LABELS = { unread: '未读', reading: '在读', finished: '已读完' };
let settings = {
  theme: 'light', fontSize: 18, lineHeight: 1.85, fontFamily: 'serif', contentWidth: 760,
  paragraphSpacing: 0.9, viewMode: 'scroll', pageMode: 'spread', coverSingle: true,
  comicDirection: 'ltr', indent: true, pageMargin: 28, brightness: 100,
  autoScrollSpeed: 28, showStatusBar: true, ttsRate: 1,
  pageEffect: 'flip', customBg: '',
  pdfTrim: false,
  pdfFlow: 'single',
  comicFlow: 'single',
  webdavAuto: false,
  customFontName: '',
  themeAuto: 'off', themeDay: 'light', themeNight: 'dark', shelfTheme: 'wood', shortcuts: {},
  closeToTray: false, updateUrl: '', webdavUrl: '', webdavUser: '', webdavPass: ''
};
let books = [];
let activeFormat = 'ALL';
let activeStatus = 'ALL';
let activeTag = 'ALL';
let activeReader = null;
let shelfView = localStorage.getItem('inkreader.shelfView') === 'list' ? 'list' : 'grid';
let batchMode = false;
const batchSelected = new Set();
let editBookId = null;
let editCoverFile = null;
let bookMenuEl = null;
let isAlwaysOnTop = false;
let globalSearchTimer = null;
let globalSearchSeq = 0;
let globalSearchData = null;
let themeScheduleTimer = null;
let customFontFace = null;
function fontStoreRequest(mode, fn) {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open('inkreader-fonts', 1);
    req.onupgradeneeded = () => { if (!req.result.objectStoreNames.contains('fonts')) req.result.createObjectStore('fonts'); };
    req.onerror = () => reject(req.error || new Error('字体存储不可用'));
    req.onsuccess = () => {
      const db = req.result;
      const tx = db.transaction('fonts', mode);
      const r = fn(tx.objectStore('fonts'));
      if (r) { r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error); }
      tx.oncomplete = () => { db.close(); if (!r) resolve(); };
      tx.onerror = () => { db.close(); reject(tx.error); };
    };
  });
}
async function loadStoredCustomFont() {
  try {
    const rec = await fontStoreRequest('readonly', os => os.get('custom'));
    if (!rec?.buffer) return false;
    const face = new FontFace('InkReaderCustom', rec.buffer);
    await face.load();
    if (customFontFace) document.fonts.delete(customFontFace);
    document.fonts.add(face); customFontFace = face;
    return rec.name || '自定义字体';
  } catch { return false; }
}
function syncCustomFontUi(name = '') {
  $('customFontStatus').textContent = name ? `当前：${name}（仅本机）` : '支持 TTF / OTF / WOFF，仅保存在本机';
  $('customFontClearBtn').hidden = !name;
  const btn = document.querySelector('#fontFamilyOptions [data-val="custom"]');
  if (btn) btn.title = name ? `自定义字体：${name}` : '导入本机字体后选择';
}
function detectSystemFont(names) {
  try {
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    const probe = 'mmmmmmmmmmlliWW中文阅读测试';
    return names.some(name => ['monospace', 'serif', 'sans-serif'].some(base => {
      ctx.font = `40px ${base}`; const w0 = ctx.measureText(probe).width;
      ctx.font = `40px "${name}", ${base}`; return Math.abs(ctx.measureText(probe).width - w0) > 0.1;
    }));
  } catch { return true; }
}
function markSystemFonts() {
  const checks = {
    serif: ['Noto Serif SC', 'Source Han Serif SC', 'Songti SC', 'STSong', 'SimSun', 'Georgia'],
    sans: ['PingFang SC', 'Microsoft YaHei', 'Segoe UI', 'Noto Sans SC'],
    kai: ['Kaiti SC', 'STKaiti', 'KaiTi', '楷体'],
    fangsong: ['FangSong', 'STFangsong', '仿宋', 'FangSong_GB2312'],
    rounded: ['Yuanti SC', 'YouYuan', '幼圆', 'Hiragino Maru Gothic ProN'],
    ming: ['Noto Serif CJK TC', 'Source Han Serif TC', 'Songti TC', 'PMingLiU', 'MingLiU'],
  };
  for (const [id, names] of Object.entries(checks)) {
    const ok = detectSystemFont(names);
    const btn = document.querySelector(`#fontFamilyOptions [data-val="${id}"]`);
    if (!btn) continue;
    btn.classList.toggle('unavailable', !ok);
    btn.title = ok ? '' : '本机未检测到这类系统字体，将使用回退字体；可导入自定义字体';
  }
}

function toast(msg, isError = false, action = null) {
  // 手机端已有选中态、数值标签和图标反馈；字号/主题等连续操作不再逐条弹提示。
  // 错误、可撤销操作以及导入结果仍保留 toast。
  if (usesCompactLayout() && !isError && !action &&
      /^(字号 |已切换为|已退出|已进入|书架外观|阅读背景|继续朗读|开始朗读|从选中位置开始朗读|自动滚屏已开启|书签已添加|已恢复 \d+ 条|笔记已保存|笔记已更新|笔记已复制)/.test(String(msg))) return;
  const el = document.createElement('div');
  el.className = `toast${isError ? ' error' : ''}`;
  const label = document.createElement('span');
  label.textContent = msg;
  el.appendChild(label);
  if (action && action.label) {
    const btn = document.createElement('button');
    btn.className = 'toast-action';
    btn.textContent = action.label;
    btn.onclick = () => { el.remove(); action.onClick?.(); };
    el.appendChild(btn);
  }
  const box = $('toastContainer');
  box.appendChild(el);
  while (box.children.length > 3) box.firstElementChild.remove();
  setTimeout(() => el.remove(), action ? 6000 : 3600);
}

// 通用确认弹窗（书架与阅读页共用 #confirmModal）
function confirmDialog({ title, text, okLabel = '确认', onOk }) {
  $('confirmTitle').textContent = title;
  $('confirmText').textContent = text;
  $('confirmOkBtn').textContent = okLabel;
  $('confirmCancelBtn').onclick = () => { $('confirmModal').hidden = true; };
  $('confirmOkBtn').onclick = async () => {
    $('confirmModal').hidden = true;
    await onOk?.();
  };
  $('confirmModal').hidden = false;
}

// 导入期间关闭弹窗只会把进度藏起来，后台仍在上传，用户既看不到结果也没有取消入口。
// 桌面关闭按钮、遮罩和 Esc，以及安卓返回键统一走这里：先明确取消，再允许关闭。
function tryCloseImportModal() {
  if (importQueue.active) {
    toast('正在导入，请等待完成或先点「取消」', true);
    return false;
  }
  $('importModal').hidden = true;
  return true;
}
window.__inkTryCloseImport = tryCloseImportModal;

// ---------- 主题（含自动切换） ----------
function systemPrefersDark() {
  return Boolean(window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches);
}
function resolveTheme() {
  if (settings.themeAuto === 'system') {
    return systemPrefersDark() ? (settings.themeNight || 'dark') : (settings.themeDay || 'light');
  }
  if (settings.themeAuto === 'schedule') {
    const h = new Date().getHours();
    return (h >= 19 || h < 7) ? (settings.themeNight || 'dark') : (settings.themeDay || 'light');
  }
  return settings.theme;
}
function applyTheme() {
  const root = document.documentElement;
  const theme = resolveTheme();
  root.dataset.theme = theme;
  document.querySelectorAll('#themeOptions .theme-chip').forEach(btn =>
    btn.classList.toggle('active', btn.dataset.themeVal === theme));
  const auto = settings.themeAuto || 'off';
  $('themeVal').textContent = `${THEME_NAMES[theme] || theme}${auto !== 'off' ? ' · 自动' : ''}`;
  document.querySelectorAll('#themeAutoOptions button').forEach(btn =>
    btn.classList.toggle('active', btn.dataset.val === auto));
  if ($('themeDaySelect')) {
    $('themeDaySelect').value = settings.themeDay || 'light';
    $('themeNightSelect').value = settings.themeNight || 'dark';
    $('autoThemeHint').textContent = auto === 'system'
      ? '跟随系统亮暗切换：系统亮色时用「白天」主题，暗色时用「夜间」主题。'
      : auto === 'schedule'
        ? '19:00–07:00 使用「夜间」主题，其余时间使用「白天」主题。'
        : '关闭时使用上方手动选择的主题；选择「跟随系统」或「按时间」后自动切换。';
  }
  const cb = settings.customBg;
  if (cb && /^#[0-9a-fA-F]{6}$/.test(cb)) {
    root.classList.add('custom-bg');
    root.style.setProperty('--reader-bg', cb);
    const r = parseInt(cb.slice(1, 3), 16), g = parseInt(cb.slice(3, 5), 16), b = parseInt(cb.slice(5, 7), 16);
    const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
    root.style.setProperty('--reader-text', lum > 0.55 ? '#272522' : '#e8e6e1');
    $('customBgInput').value = cb;
    $('customBgHint').textContent = `已启用自定义底色 ${cb.toUpperCase()}`;
  } else {
    root.classList.remove('custom-bg');
    root.style.removeProperty('--reader-bg');
    root.style.removeProperty('--reader-text');
    $('customBgHint').textContent = '仅改变书页颜色，界面仍跟随上方主题';
  }
}
function applyShelfTheme() {
  const raw = settings.shelfTheme || 'wood';
  const id = SHELF_THEME_IDS.includes(raw) ? raw : 'classic';
  const root = document.documentElement;
  if (id === 'classic') root.removeAttribute('data-shelf-theme');
  else root.dataset.shelfTheme = id;
  document.querySelectorAll('#shelfThemeGrid .shelf-theme-card').forEach(card =>
    card.classList.toggle('active', card.dataset.shelfThemeVal === id));
  const cur = SHELF_THEMES.find(t => t.id === id);
  $('shelfThemeBtn').classList.toggle('has-custom', id !== 'classic');
  $('shelfThemeBtn').title = id === 'classic' ? '书架外观' : `书架外观：${cur?.name || id}`;
}
function shelfThemeCardHtml(t) {
  const s = t.swatch;
  return `
    <button class="shelf-theme-card" data-shelf-theme-val="${t.id}" style="--p-bg:${s.bg};--p-top:${s.top};--p-c1:${s.c1};--p-c2:${s.c2};--p-c3:${s.c3};--p-accent:${s.accent}">
      <span class="stp-preview">
        <span class="stp-topbar"><i></i><i></i><i></i></span>
        <span class="stp-books"><i></i><i></i><i></i></span>
      </span>
      <span class="stp-info">
        <strong>${escapeHtml(t.name)}</strong>
        <em>${escapeHtml(t.desc)}</em>
      </span>
      <span class="stp-check" aria-hidden="true">✓</span>
    </button>`;
}
function renderShelfThemePanel() {
  const grid = $('shelfThemeGrid');
  if (!grid) return;
  grid.innerHTML = SHELF_THEMES.map(shelfThemeCardHtml).join('');
  grid.querySelectorAll('.shelf-theme-card').forEach(card => {
    card.onclick = () => {
      const id = card.dataset.shelfThemeVal;
      const t = SHELF_THEMES.find(x => x.id === id);
      saveSettings({ shelfTheme: id });
      toast(`书架外观：${t?.name || id}`);
    };
  });
}
function toggleShelfThemePanel(force) {
  const panel = $('shelfThemePanel');
  const show = force ?? panel.hidden;
  panel.hidden = !show;
  $('shelfThemeBtn').classList.toggle('active', show);
}
function cycleTheme() {
  const cur = resolveTheme();
  const next = THEME_ORDER[(THEME_ORDER.indexOf(cur) + 1) % THEME_ORDER.length];
  saveSettings({ theme: next, themeAuto: 'off' });
  toast(`阅读背景：${THEME_NAMES[next]}`);
}
function initAutoThemeWatch() {
  try {
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = () => { if ((settings.themeAuto || 'off') === 'system') applyTheme(); };
    mq.addEventListener?.('change', onChange);
  } catch { /* ignore */ }
  clearInterval(themeScheduleTimer);
  themeScheduleTimer = setInterval(() => {
    if ((settings.themeAuto || 'off') === 'schedule') applyTheme();
  }, 30000);
}
function applyReaderCss() {
  const root = document.documentElement;
  root.style.setProperty('--content-width', `${settings.contentWidth}px`);
  root.style.setProperty('--reader-font-size', `${settings.fontSize}px`);
  root.style.setProperty('--reader-line-height', settings.lineHeight);
  root.style.setProperty('--reader-para-spacing', `${settings.paragraphSpacing}em`);
  root.style.setProperty('--reader-font', readerFontValue(settings.fontFamily));
  root.style.setProperty('--reader-brightness', `${settings.brightness || 100}%`);
  $('fontSizeRange').value = settings.fontSize;
  $('fontSizeVal').textContent = `${settings.fontSize}px`;
  $('lineHeightRange').value = settings.lineHeight;
  $('lineHeightVal').textContent = Number(settings.lineHeight).toFixed(2);
  $('paraSpacingRange').value = settings.paragraphSpacing;
  $('paraSpacingVal').textContent = `${settings.paragraphSpacing}em`;
  $('contentWidthRange').value = settings.contentWidth;
  $('contentWidthVal').textContent = `${settings.contentWidth}px`;
  $('pageMarginRange').value = settings.pageMargin ?? 28;
  $('pageMarginVal').textContent = `${settings.pageMargin ?? 28}px`;
  $('brightnessRange').value = settings.brightness ?? 100;
  $('brightnessVal').textContent = `${settings.brightness ?? 100}%`;
  $('autoScrollSpeedRange').value = settings.autoScrollSpeed ?? 28;
  $('autoScrollSpeedVal').textContent = `${settings.autoScrollSpeed ?? 28} px/s`;
  $('ttsRateRange').value = settings.ttsRate;
  $('ttsRateVal').textContent = `${Number(settings.ttsRate).toFixed(1)}x`;
  const syncSeg = (sel, val) => document.querySelectorAll(`${sel} button`).forEach(b =>
    b.classList.toggle('active', b.dataset.val === String(val)));
  syncSeg('#fontFamilyOptions', settings.fontFamily);
  syncSeg('#viewModeOptions', settings.viewMode);
  syncSeg('#pageModeOptions', settings.pageMode || 'spread');
  syncSeg('#pageEffectOptions', settings.pageEffect || 'flip');
  const activeTurnMode = activeReader?.getTurnMode
    ? activeReader.getTurnMode()
    : (settings.viewMode === 'scroll' ? 'vscroll' : (settings.pageEffect || 'flip'));
  syncSeg('#turnModeOptions', activeTurnMode);
  syncSeg('#coverSingleOptions', settings.coverSingle === false ? 'no' : 'yes');
  syncSeg('#comicDirOptions', settings.comicDirection || 'ltr');
  syncSeg('#indentOptions', settings.indent === false ? 'no' : 'yes');
  $('spreadToggleBtn').classList.toggle('active', settings.pageMode !== 'single' && settings.viewMode === 'paginated');
}

let settingsSaveTimer = null;
async function saveSettings(patch) {
  Object.assign(settings, patch);
  applyTheme();
  applyShelfTheme();
  applyReaderCss();
  activeReader?.applySettings();
  clearTimeout(settingsSaveTimer);
  settingsSaveTimer = setTimeout(async () => {
    try { settings = await api.put('/api/settings', settings); }
    catch (err) {
      toast(`设置保存失败：${err.message}`, true, { label: '重试', onClick: () => saveSettings({}) });
    }
  }, 160);
}

function formatSize(bytes) {
  if (!bytes) return '0 B';
  const u = ['B', 'KB', 'MB', 'GB'];
  const i = Math.min(u.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  return `${(bytes / Math.pow(1024, i)).toFixed(i ? 1 : 0)} ${u[i]}`;
}
function escapeHtml(s) {
  return String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
function escapeAttr(s) {
  return escapeHtml(s).replace(/'/g, '&#39;');
}
function formatDate(iso) {
  if (!iso) return '尚未阅读';
  const d = new Date(iso);
  return `${d.getMonth() + 1}月${d.getDate()}日`;
}
function formatDuration(sec) {
  const s = Math.max(0, Math.round(sec || 0));
  if (s < 60) return `${s} 秒`;
  const h = Math.floor(s / 3600);
  const m = Math.round((s % 3600) / 60);
  return h ? `${h} 小时 ${m} 分` : `${m} 分钟`;
}
function statusOf(b) {
  return b.readingStatus || (b.progress >= 0.995 ? 'finished' : b.progress > 0 ? 'reading' : 'unread');
}

async function reloadSettingsFromServer() {
  try {
    settings = await api.get('/api/settings');
    const storedFont = await loadStoredCustomFont();
    syncCustomFontUi(storedFont || '');
    if (settings.fontFamily === 'custom' && !storedFont) {
      settings.fontFamily = 'serif';
      toast('未找到已保存的自定义字体，已回退到宋体', true);
    }
    applyTheme();
    applyShelfTheme();
    applyReaderCss();
  } catch { /* ignore */ }
}

async function loadBooks() {
  const { books: list } = await api.get('/api/books');
  books = list;
  if (batchMode) {
    for (const id of [...batchSelected]) if (!books.some(b => b.id === id)) batchSelected.delete(id);
  }
  renderStatusFilters();
  renderFilters();
  renderTagFilter();
  renderShelf();
}

// ---------- 书架筛选 / 渲染 ----------
function renderStatusFilters() {
  const counts = { ALL: books.length, reading: 0, unread: 0, finished: 0 };
  for (const b of books) counts[statusOf(b)] = (counts[statusOf(b)] || 0) + 1;
  const opts = [['ALL', '全部'], ['reading', '在读'], ['unread', '未读'], ['finished', '已读完']];
  $('statusFilters').innerHTML = opts.map(([val, label]) =>
    `<button class="chip ${activeStatus === val ? 'active' : ''}" data-status="${val}">${label} ${counts[val] || 0}</button>`).join('');
  $('statusFilters').querySelectorAll('.chip').forEach(btn => {
    btn.onclick = () => { activeStatus = btn.dataset.status; batchSelected.clear(); renderStatusFilters(); renderShelf(); };
  });
}
function renderFilters() {
  const formats = [...new Set(books.map(b => b.format))].sort();
  $('formatFilters').innerHTML = [
    `<button class="chip ${activeFormat === 'ALL' ? 'active' : ''}" data-fmt="ALL">全部格式</button>`,
    ...formats.map(f => `<button class="chip ${activeFormat === f ? 'active' : ''}" data-fmt="${f}">${f}</button>`)
  ].join('');
  $('formatFilters').querySelectorAll('.chip').forEach(btn => {
    btn.onclick = () => { activeFormat = btn.dataset.fmt; batchSelected.clear(); renderFilters(); renderShelf(); };
  });
}
function renderTagFilter() {
  const tags = [...new Set(books.flatMap(b => b.tags || []))].sort((a, b) => a.localeCompare(b, 'zh-CN'));
  if (activeTag !== 'ALL' && !tags.includes(activeTag)) activeTag = 'ALL';
  $('tagFilter').innerHTML = '<option value="ALL">全部标签</option>' +
    tags.map(t => `<option value="${escapeAttr(t)}">${escapeHtml(t)}</option>`).join('');
  $('tagFilter').value = activeTag;
}
function getVisibleBooks() {
  const q = $('shelfSearch').value.trim().toLowerCase();
  let list = books.filter(b => {
    if (activeFormat !== 'ALL' && b.format !== activeFormat) return false;
    if (activeStatus !== 'ALL' && statusOf(b) !== activeStatus) return false;
    if (activeTag !== 'ALL' && !(b.tags || []).includes(activeTag)) return false;
    if (q && !`${b.title} ${b.author} ${b.fileName || ''} ${(b.tags || []).join(' ')}`.toLowerCase().includes(q)) return false;
    return true;
  });
  const sort = $('sortSelect').value;
  list.sort((a, b) => {
    if (sort === 'title') return String(a.title).localeCompare(String(b.title), 'zh-CN');
    if (sort === 'author') return String(a.author).localeCompare(String(b.author), 'zh-CN');
    if (sort === 'added') return new Date(b.addedAt || 0) - new Date(a.addedAt || 0);
    if (sort === 'progress') return (b.progress || 0) - (a.progress || 0);
    return new Date(b.lastReadAt || 0) - new Date(a.lastReadAt || 0);
  });
  return list;
}
function bookCardHtml(b) {
  const st = statusOf(b);
  const checked = batchSelected.has(b.id);
  const tags = (b.tags || []).slice(0, 3);
  const moreTags = (b.tags || []).length > 3 ? `<span class="tag-chip">+${b.tags.length - 3}</span>` : '';
  const cover = b.cover || `/api/books/${b.id}/cover`;
  return `
    <div class="book-card ${batchMode && checked ? 'selected' : ''}" data-id="${b.id}">
      ${batchMode ? `<input type="checkbox" class="book-check" data-check="${b.id}" ${checked ? 'checked' : ''} aria-label="选择书籍" />` : ''}
      <span class="book-status status-${st}">${STATUS_LABELS[st]}</span>
      <div class="book-cover-wrap">
        <img src="${escapeAttr(cover)}" alt="${escapeAttr(b.title)}" loading="lazy" />
        <span class="format-badge">${escapeHtml(b.format)}</span>
        <div class="book-actions">
          <button class="card-action" data-more="${b.id}" title="更多操作" aria-label="更多操作">⋯</button>
        </div>
      </div>
      <span class="shelf-plank" aria-hidden="true"></span>
      <div class="book-meta">
        <h3 class="book-title" title="${escapeAttr(b.title)}">${escapeHtml(b.title)}</h3>
        <p class="book-author">${escapeHtml(b.author)}</p>
        <div class="book-progress-row">
          <div class="mini-track"><div class="mini-fill" style="width:${Math.round((b.progress || 0) * 100)}%"></div></div>
          <span class="book-progress-text">${b.progress ? `${Math.round(b.progress * 100)}%` : formatDate(b.lastReadAt)}</span>
        </div>
        ${tags.length ? `<div class="book-tags">${tags.map(t => `<span class="tag-chip">${escapeHtml(t)}</span>`).join('')}${moreTags}</div>` : ''}
      </div>
    </div>`;
}
function renderShelf() {
  const list = getVisibleBooks();
  const totalSize = books.reduce((s, b) => s + (b.fileSize || 0), 0);
  $('heroStats').textContent = `共 ${books.length} 本书 · 总容量 ${formatSize(totalSize)} · 已读完 ${books.filter(b => statusOf(b) === 'finished').length} 本 · ${books.filter(b => b.lastReadAt).length} 本已开始阅读`;
  const lastBook = books.filter(b => b.lastReadAt).sort((a, b) => new Date(b.lastReadAt) - new Date(a.lastReadAt))[0];
  const continueBtn = $('continueBtn');
  continueBtn.hidden = !lastBook;
  if (lastBook) {
    continueBtn.textContent = `继续阅读《${lastBook.title}》`;
    continueBtn.onclick = () => openBook(lastBook.id);
  }
  $('emptyState').hidden = books.length > 0;
  const grid = $('bookGrid');
  grid.hidden = books.length === 0;
  grid.classList.toggle('list', shelfView === 'list');
  $('viewToggleBtn').classList.toggle('active', shelfView === 'list');
  $('viewToggleBtn').title = shelfView === 'list' ? '切换为网格视图' : '切换为列表视图';
  if (books.length === 0) { grid.innerHTML = ''; }
  else if (!list.length) { grid.innerHTML = '<div class="list-empty" style="grid-column:1/-1">没有符合当前筛选条件的书籍</div>'; }
  else { grid.innerHTML = list.map(bookCardHtml).join(''); }

  // 批量栏
  $('batchBar').hidden = !batchMode;
  $('batchBtn').textContent = batchMode ? '完成' : '批量管理';
  $('batchBtn').classList.toggle('active', batchMode);
  $('batchCount').textContent = `已选 ${batchSelected.size} 本`;

  grid.querySelectorAll('.book-card').forEach(card => {
    card.onclick = (e) => {
      const id = card.dataset.id;
      if (e.target.closest('[data-more]')) { e.stopPropagation(); openBookMenu(id, e.target.closest('[data-more]')); return; }
      if (e.target.closest('[data-check]')) return;
      if (batchMode) {
        const cb = card.querySelector('.book-check');
        if (cb) cb.checked = !cb.checked;
        toggleBatchSelect(id, cb?.checked);
        return;
      }
      openBook(id);
    };
  });
  grid.querySelectorAll('.book-check').forEach(cb => {
    cb.onclick = (e) => e.stopPropagation();
    cb.onchange = () => toggleBatchSelect(cb.dataset.check, cb.checked);
  });
}

// ---------- 批量管理 ----------
function toggleBatchSelect(id, checked) {
  if (checked) batchSelected.add(id);
  else batchSelected.delete(id);
  const card = document.querySelector(`.book-card[data-id="${id}"]`);
  card?.classList.toggle('selected', checked);
  $('batchCount').textContent = `已选 ${batchSelected.size} 本`;
}
function setBatchMode(on) {
  batchMode = on;
  batchSelected.clear();
  if (on) closeBookMenu();
  renderShelf();
}
async function batchSetStatus(status) {
  const ids = [...batchSelected];
  if (!ids.length) { toast('请先勾选书籍', true); return; }
  try {
    await Promise.all(ids.map(id => api.patch(`/api/books/${id}`, { readingStatus: status })));
    toast(`已把 ${ids.length} 本书标为「${STATUS_LABELS[status]}」`);
    setBatchMode(false);
    await loadBooks();
  } catch (err) { toast(`操作失败：${err.message}`, true); }
}
function batchDelete() {
  const ids = [...batchSelected];
  if (!ids.length) { toast('请先勾选书籍', true); return; }
  confirmDialog({
    title: '批量删除书籍',
    text: `将彻底删除选中的 ${ids.length} 本书及其导入文件、笔记、书签与阅读记录，且不可恢复。你的原始电子书文件不受影响。`,
    okLabel: '删除',
    onOk: async () => {
      try {
        await Promise.all(ids.map(id => api.delete(`/api/books/${id}`)));
        toast(`已删除 ${ids.length} 本书`);
        setBatchMode(false);
        await loadBooks();
      } catch (err) { toast(`删除失败：${err.message}`, true); }
    }
  });
}
async function patchBook(id, patch) {
  try {
    await api.patch(`/api/books/${id}`, patch);
    await loadBooks();
  } catch (err) { toast(`操作失败：${err.message}`, true); }
}
function removeBook(id, keepFiles) {
  const b = books.find(x => x.id === id);
  if (!b) return;
  confirmDialog({
    title: keepFiles ? '从书架移除' : '彻底删除书籍',
    text: keepFiles
      ? `将《${b.title}》从书架移除，导入的文件副本保留在书库目录中。原始电子书文件不受影响。`
      : `将删除《${b.title}》以及书库中保存的导入文件、笔记、书签与阅读记录，且不可恢复。你的原始电子书文件不受影响。`,
    okLabel: keepFiles ? '移除' : '删除',
    onOk: async () => {
      try {
        await api.delete(`/api/books/${id}${keepFiles ? '?keepFiles=1' : ''}`);
        toast(keepFiles ? '已从书架移除' : '已彻底删除');
        await loadBooks();
      } catch (err) { toast(`操作失败：${err.message}`, true); }
    }
  });
}

// ---------- 书籍操作菜单 ----------
function closeBookMenu() {
  if (bookMenuEl) { bookMenuEl.remove(); bookMenuEl = null; }
  document.removeEventListener('mousedown', onBookMenuDocDown, true);
}
function onBookMenuDocDown(e) {
  if (bookMenuEl && !e.target.closest('#bookMenu')) closeBookMenu();
}
function openBookMenu(id, anchor) {
  closeBookMenu();
  const b = books.find(x => x.id === id);
  if (!b) return;
  const st = statusOf(b);
  const items = [
    ['打开阅读', () => openBook(id)],
    ['在新窗口打开', () => openBookWindow(id, false)],
    ['对照阅读（左右分屏）', () => openBookWindow(id, true)],
    ['编辑信息 / 标签 / 封面', () => openEditModal(id)],
    ['sep'],
    [st === 'finished' ? '标为在读' : '标为已读完', () => patchBook(id, { readingStatus: st === 'finished' ? 'reading' : 'finished' })],
    ['标为未读（重置进度）', () => patchBook(id, { readingStatus: 'unread' })],
    ['sep'],
    ['从书架移除（保留文件）', () => removeBook(id, true)],
    ['彻底删除（含导入文件）', () => removeBook(id, false), 'danger']
  ];
  const menu = document.createElement('div');
  menu.className = 'book-menu';
  menu.id = 'bookMenu';
  for (const it of items) {
    if (it[0] === 'sep') { const sep = document.createElement('div'); sep.className = 'menu-sep'; menu.appendChild(sep); continue; }
    const btn = document.createElement('button');
    btn.textContent = it[0];
    if (it[2]) btn.className = it[2];
    btn.onclick = (e) => { e.stopPropagation(); closeBookMenu(); it[1](); };
    menu.appendChild(btn);
  }
  document.body.appendChild(menu);
  bookMenuEl = menu;
  const r = anchor.getBoundingClientRect();
  const left = Math.max(8, Math.min(window.innerWidth - menu.offsetWidth - 8, r.left + r.width / 2 - menu.offsetWidth / 2));
  let top = r.bottom + 6;
  if (top + menu.offsetHeight > window.innerHeight - 8) top = Math.max(8, r.top - menu.offsetHeight - 6);
  menu.style.left = `${left}px`;
  menu.style.top = `${top}px`;
  setTimeout(() => document.addEventListener('mousedown', onBookMenuDocDown, true), 0);
}
function openBookWindow(id, tile) {
  if (window.electronAPI?.openWindow) {
    window.electronAPI.openWindow(id, { tile: !!tile });
    return;
  }
  const url = `${location.origin}/?book=${encodeURIComponent(id)}${tile ? '&tile=1' : ''}`;
  const w = window.open(url, `inkreader-${id}-${tile ? 'tile' : 'win'}`, tile ? 'width=760,height=860' : 'width=1100,height=840');
  if (tile && w) {
    try {
      w.moveTo(Math.round(screen.availWidth / 2), 60);
      w.resizeTo(Math.round(screen.availWidth / 2), Math.max(600, screen.availHeight - 100));
      window.resizeTo(Math.round(screen.availWidth / 2), Math.max(600, screen.availHeight - 100));
      window.moveTo(0, 60);
    } catch { /* 浏览器可能忽略窗口位置 */ }
  }
  if (!w) toast('浏览器拦截了新窗口，请允许弹出窗口后重试', true);
}

// ---------- 编辑书籍信息 ----------
function openEditModal(id) {
  const b = books.find(x => x.id === id);
  if (!b) return;
  editBookId = id;
  editCoverFile = null;
  $('editTitleInput').value = b.title || '';
  $('editAuthorInput').value = b.author || '';
  $('editStatusSelect').value = statusOf(b);
  $('editTagsInput').value = (b.tags || []).join('，');
  $('editCoverPreview').src = b.cover || `/api/books/${id}/cover`;
  $('editCoverInput').value = '';
  $('bookEditModal').hidden = false;
}
function closeEditModal() {
  $('bookEditModal').hidden = true;
  editBookId = null;
  editCoverFile = null;
}
async function saveEditModal() {
  if (!editBookId) return;
  const title = $('editTitleInput').value.trim();
  if (!title) { toast('书名不能为空', true); return; }
  const patch = {
    title,
    author: $('editAuthorInput').value.trim() || '未知作者',
    readingStatus: $('editStatusSelect').value,
    tags: $('editTagsInput').value.split(/[,，;；]/).map(t => t.trim()).filter(Boolean)
  };
  try {
    await api.patch(`/api/books/${editBookId}`, patch);
    if (editCoverFile) {
      const form = new FormData();
      form.append('cover', editCoverFile);
      const res = await fetch(`/api/books/${editBookId}/cover`, { method: 'POST', body: form });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `封面上传失败 (${res.status})`);
    }
    closeEditModal();
    toast('书籍信息已更新');
    await loadBooks();
  } catch (err) { toast(`保存失败：${err.message}`, true); }
}

// ---------- 全局搜索（书名 / 笔记 / 正文） ----------
function closeGlobalSearch() {
  $('globalSearchPanel').hidden = true;
  globalSearchData = null;
}
function scheduleGlobalSearch() {
  clearTimeout(globalSearchTimer);
  const q = $('shelfSearch').value.trim();
  if (!q) { closeGlobalSearch(); return; }
  globalSearchTimer = setTimeout(() => runGlobalSearch(q), 320);
}
async function runGlobalSearch(q) {
  const seq = ++globalSearchSeq;
  try {
    const data = await api.get(`/api/library/search?q=${encodeURIComponent(q)}`);
    if (seq !== globalSearchSeq) return;
    globalSearchData = data;
    renderGlobalSearch(data, q);
  } catch (err) {
    if (seq !== globalSearchSeq) return;
    $('globalSearchPanel').innerHTML = `<div class="gs-empty">搜索失败：${escapeHtml(err.message)}</div>`;
    $('globalSearchPanel').hidden = false;
  }
}
function markSnippet(text, q) {
  const src = String(text || '');
  const lower = src.toLowerCase();
  const ql = q.toLowerCase();
  const pos = lower.indexOf(ql);
  const esc = escapeHtml(src);
  if (pos < 0) return esc;
  const before = escapeHtml(src.slice(0, pos));
  const hit = escapeHtml(src.slice(pos, pos + q.length));
  const after = escapeHtml(src.slice(pos + q.length));
  return `${before}<span class="gs-mark">${hit}</span>${after}`;
}
function renderGlobalSearch(data, q) {
  const panel = $('globalSearchPanel');
  const parts = [];
  if (data.books?.length) {
    parts.push('<div class="gs-section-title">书籍</div>');
    for (const b of data.books.slice(0, 5)) {
      parts.push(`<div class="gs-item" data-gs-type="book" data-id="${b.id}">
        <div class="gs-title">${markSnippet(b.title, q)}</div>
        <div class="gs-sub">${escapeHtml(b.author)} · ${escapeHtml(b.format)}${(b.tags || []).length ? ' · ' + escapeHtml(b.tags.join(' / ')) : ''}</div>
      </div>`);
    }
  }
  if (data.notes?.length) {
    parts.push(`<div class="gs-section-title">笔记与高亮（${data.notes.length}）</div>`);
    for (const n of data.notes.slice(0, 6)) {
      const body = n.note ? n.note.slice(0, 90) : n.text.slice(0, 90);
      parts.push(`<div class="gs-item" data-gs-type="note" data-id="${n.id}" data-book="${n.bookId}">
        <div class="gs-title">${escapeHtml(n.bookTitle)} <span class="gs-sub">· ${escapeHtml(n.chapterTitle || '')}</span></div>
        <div class="gs-sub">${markSnippet(body, q)}</div>
      </div>`);
    }
  }
  if (data.hits?.length) {
    parts.push(`<div class="gs-section-title">正文片段（${data.hits.length}）</div>`);
    for (const h of data.hits.slice(0, 8)) {
      parts.push(`<div class="gs-item" data-gs-type="text" data-id="${h.bookId}" data-chapter="${h.chapterIndex ?? ''}" data-page="${h.page ?? ''}" data-snippet="${escapeAttr(h.snippet || '')}">
        <div class="gs-title">${escapeHtml(h.bookTitle)} <span class="gs-sub">· ${escapeHtml(h.title || '')}</span></div>
        <div class="gs-sub">${markSnippet(h.snippet, q)}</div>
      </div>`);
    }
  }
  if (!parts.length) {
    panel.innerHTML = `<div class="gs-empty">没有在书名、笔记或正文中找到「${escapeHtml(q)}」</div>`;
  } else {
    panel.innerHTML = parts.join('');
  }
  panel.hidden = false;
  panel.querySelectorAll('.gs-item').forEach(el => {
    el.onclick = () => {
      const type = el.dataset.gsType;
      closeGlobalSearch();
      if (type === 'book') { openBook(el.dataset.id); return; }
      if (type === 'note') { openBook(el.dataset.book, { kind: 'note', id: el.dataset.id }); return; }
      const chapter = el.dataset.chapter;
      const page = el.dataset.page;
      if (page) openBook(el.dataset.id, { kind: 'page', page: Number(page) });
      else openBook(el.dataset.id, { kind: 'text', chapterIndex: Number(chapter), text: q });
    };
  });
}

// ---------- 打开书籍动画：从书架拿起 → 翻开封面 ----------
function prefersReducedMotion() {
  return Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);
}
function startBookOpenAnimation(book, coverEl) {
  const overlay = $('bookOpenOverlay');
  const bookEl = $('boBook');
  const cover = $('boCover');
  if (!overlay || !bookEl || !cover || !coverEl || !coverEl.isConnected) return null;
  const rect = coverEl.getBoundingClientRect();
  if (rect.width < 30 || rect.height < 30) return null;
  const targetW = Math.round(Math.min(300, Math.max(200, Math.min(window.innerWidth * 0.38, window.innerHeight * 0.5) * 0.68)));
  const targetH = Math.round(targetW * 1.44);
  const dx = rect.left + rect.width / 2 - window.innerWidth / 2;
  const dy = rect.top + rect.height / 2 - window.innerHeight / 2;
  const scale = rect.width / targetW;
  overlay.getAnimations().forEach(a => a.cancel());
  bookEl.getAnimations().forEach(a => a.cancel());
  cover.getAnimations().forEach(a => a.cancel());
  bookEl.style.width = `${targetW}px`;
  bookEl.style.height = `${targetH}px`;
  bookEl.style.marginLeft = `${-targetW / 2}px`;
  bookEl.style.marginTop = `${-targetH / 2}px`;
  bookEl.style.transform = '';
  cover.style.transform = 'rotateY(0deg)';
  $('boCoverImg').src = book.cover || `/api/books/${book.id}/cover`;
  $('boPageTitle').textContent = book.title || '';
  $('boPageAuthor').textContent = book.author || '';
  overlay.hidden = false;
  overlay.style.opacity = '';
  void overlay.offsetWidth;
  const fadeIn = overlay.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 200, easing: 'ease-out', fill: 'both' });
  const pickup = bookEl.animate([
    { transform: `translate(${dx}px, ${dy}px) scale(${scale}) rotate(-1.6deg)` },
    { transform: 'translate(0px, -6px) scale(1.045) rotate(0deg)', offset: 0.72 },
    { transform: 'translate(0px, 0px) scale(1) rotate(0deg)' }
  ], { duration: 300, easing: 'cubic-bezier(.2,.8,.2,1)', fill: 'forwards' });
  const run = (async () => {
    await pickup.finished.catch(() => null);
    const driftX = Math.round(targetW * 0.19);
    const flip = cover.animate([
      { transform: 'rotateY(0deg)' },
      { transform: 'rotateY(-168deg)' }
    ], { duration: 400, easing: 'cubic-bezier(.3,.02,.24,1)', fill: 'forwards' });
    const drift = bookEl.animate([
      { transform: 'translate(0px, 0px) scale(1)' },
      { transform: `translate(${driftX}px, 0px) scale(1.035)` }
    ], { duration: 400, easing: 'cubic-bezier(.3,.02,.24,1)', fill: 'forwards' });
    await Promise.all([flip.finished.catch(() => null), drift.finished.catch(() => null)]);
  })();
  let closed = false;
  return {
    async finish() {
      if (closed) return;
      closed = true;
      await run;
      await new Promise(r => requestAnimationFrame(() => r()));
      const fadeOut = overlay.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 170, easing: 'ease-in', fill: 'forwards' });
      await fadeOut.finished.catch(() => null);
      overlay.hidden = true;
      fadeIn.cancel(); pickup.cancel(); fadeOut.cancel();
      overlay.getAnimations().forEach(a => a.cancel());
      bookEl.getAnimations().forEach(a => a.cancel());
      cover.getAnimations().forEach(a => a.cancel());
      bookEl.style.transform = '';
      cover.style.transform = '';
      overlay.style.opacity = '';
    }
  };
}

// ---------- 阅读器 ----------
async function openBook(id, jump = null) {
  let openAnim = null;
  try {
    const bookInfo = books.find(b => b.id === id);
    if (bookInfo && !prefersReducedMotion() && !$('shelfView').hidden) {
      const coverEl = document.querySelector(`.book-card[data-id="${id}"] .book-cover-wrap`);
      if (coverEl) {
        try { openAnim = startBookOpenAnimation(bookInfo, coverEl); } catch { openAnim = null; }
      }
    }
    activeReader = new Reader(id, {
      getSettings: () => settings,
      applySettings: () => applyReaderCss(),
      saveSettings,
      toast,
      cycleTheme,
      onExit: () => {
        activeReader = null; window.inkReader = null;
        document.documentElement.classList.remove('reader-open');
        history.replaceState(null, '', location.pathname);
        loadBooks();
      }
    });
    document.documentElement.classList.add('reader-open');
    await activeReader.open();
    window.inkReader = activeReader;
    window.__inkSyncActions?.();
    history.replaceState(null, '', `?book=${encodeURIComponent(id)}`);
    if (jump) await applyJump(activeReader, jump);
  } catch (err) {
    document.documentElement.classList.remove('reader-open');
    toast(`打开书籍失败：${err.message}`, true);
    activeReader = null;
  } finally {
    if (openAnim) { try { await openAnim.finish(); } catch { /* 动画失败不影响打开 */ } }
  }
}
async function applyJump(reader, jump) {
  if (jump.kind === 'note') {
    const h = (reader.book.highlights || []).find(x => x.id === jump.id);
    if (h) reader.jumpToSaved(h);
  } else if (jump.kind === 'page') {
    await reader.goToPage(jump.page);
  } else if (jump.kind === 'text') {
    if (reader.type === 'pdf') await reader.goToPage(jump.page || 1);
    else await reader.loadChapter(jump.chapterIndex || 0, { highlightText: jump.text || '' });
  }
}

// ---------- 统计 ----------
async function openStatsModal() {
  $('statsModal').hidden = false;
  $('statsBody').innerHTML = '<div class="stats-empty">正在统计…</div>';
  try {
    const s = await api.get('/api/stats');
    const max = Math.max(60, ...s.days.map(d => d.seconds));
    const bars = s.days.map((d, i) => {
      const pct = Math.max(d.seconds > 0 ? 3 : 0, Math.round((d.seconds / max) * 100));
      const showLabel = i % 5 === 0 || i === s.days.length - 1;
      return `<div class="stats-bar" data-tip="${d.label} · ${formatDuration(d.seconds)}">
        <div class="bar-fill ${d.date === s.today ? 'today' : ''}" style="height:${pct}%"></div>
        <div class="bar-label">${showLabel ? d.label : ''}</div>
      </div>`;
    }).join('');
    const top = s.topBooks?.length
      ? s.topBooks.map(b => `<div class="stats-list-item" data-book="${b.id}"><span>${escapeHtml(b.title)}</span><span>${formatDuration(b.seconds)}</span></div>`).join('')
      : '<div class="stats-empty">还没有阅读时长记录，读一会儿再来看看。</div>';
    const finished = s.finishedBooks?.length
      ? s.finishedBooks.map(b => `<div class="stats-list-item" data-book="${b.id}"><span>${escapeHtml(b.title)}</span><span>已读完</span></div>`).join('')
      : '<div class="stats-empty">还没有标记为已读完的书。</div>';
    $('statsBody').innerHTML = `
      <div class="stats-summary">
        <div class="stat-card"><div class="stat-num">${formatDuration(s.todaySeconds)}</div><div class="stat-label">今日阅读</div></div>
        <div class="stat-card"><div class="stat-num">${formatDuration(s.weekSeconds)}</div><div class="stat-label">近 7 天</div></div>
        <div class="stat-card"><div class="stat-num">${formatDuration(s.totalSeconds)}</div><div class="stat-label">累计阅读</div></div>
        <div class="stat-card"><div class="stat-num">${s.streak} 天</div><div class="stat-label">连续阅读</div></div>
      </div>
      <p class="data-desc">藏书 ${s.bookCount} 本 · 已读完 ${s.finishedCount} 本 · 在读 ${s.readingCount} 本</p>
      <div class="stats-title">近 30 天阅读时长</div>
      <div class="stats-chart">${bars}</div>
      <div class="stats-title">读得最久的书</div>
      <div class="stats-list">${top}</div>
      <div class="stats-title">已读完</div>
      <div class="stats-list">${finished}</div>`;
    $('statsBody').querySelectorAll('[data-book]').forEach(el => {
      el.style.cursor = 'pointer';
      el.onclick = () => { $('statsModal').hidden = true; openBook(el.dataset.book); };
    });
  } catch (err) {
    $('statsBody').innerHTML = `<div class="stats-empty">统计加载失败：${escapeHtml(err.message)}</div>`;
  }
}

// ---------- 数据与备份 ----------
function openDataModal() {
  $('webdavUrlInput').value = settings.webdavUrl || '';
  $('webdavUserInput').value = settings.webdavUser || '';
  $('webdavPassInput').value = settings.webdavPass || '';
  $('webdavAutoToggle').checked = Boolean(settings.webdavAuto);
  $('updateUrlInput').value = settings.updateUrl || '';
  $('updateResult').textContent = '';
  const desktop = Boolean(window.electronAPI);
  $('desktopSection').hidden = !desktop;
  if (desktop) {
    $('trayCloseToggle').checked = Boolean(settings.closeToTray);
    $('alwaysOnTopBtn').classList.toggle('active', isAlwaysOnTop);
    $('alwaysOnTopBtn').textContent = isAlwaysOnTop ? '已置顶（点击取消）' : '窗口置顶';
  }
  $('dataModal').hidden = false;
  refreshAutoBackups();
}
async function refreshAutoBackups() {
  const box = $('autoBackupList');
  if (!box) return;
  box.innerHTML = '<div class="data-desc">正在读取快照…</div>';
  try {
    const data = await api.get('/api/backup/auto');
    const list = data.backups || [];
    $('autoBackupHint').textContent = list.length ? `最近 ${list.length} 份` : '暂无快照';
    box.innerHTML = list.length ? list.map(b => `<div class="auto-backup-row"><span>${new Date(b.time).toLocaleString('zh-CN')}${b.count !== undefined ? ` · ${b.count} 本` : ''}</span><button type="button" class="btn btn-ghost btn-sm" data-restore-auto="${escapeAttr(b.name || b.id)}">恢复</button></div>`).join('') : '';
    box.querySelectorAll('[data-restore-auto]').forEach(btn => btn.onclick = () => {
      const key = btn.dataset.restoreAuto;
      confirmDialog({ title: '恢复自动快照', text: '将把进度、笔记、标签、设置与统计恢复到快照时间点；之后新增的记录会被覆盖，请先确认。', okLabel: '恢复快照', onOk: async () => {
        try {
          const item = list.find(b => (b.name || b.id) === key);
          await api.post('/api/backup/auto-restore', { name: item?.name, id: item?.id });
          await reloadSettingsFromServer(); await loadBooks();
          $('dataModal').hidden = true; toast('已恢复自动快照');
        } catch (err) { toast(`恢复失败：${err.message}`, true); }
      } });
    });
  } catch (err) { box.innerHTML = `<div class="data-desc">${escapeHtml(err.message)}</div>`; }
}
let webDavSyncBusy = false;
let webDavLastErrorToast = 0;
let webDavAutoTimer = null;
async function runWebDavSync({ silent = false } = {}) {
  if (webDavSyncBusy || !settings.webdavUrl || (silent && !settings.webdavAuto)) return;
  webDavSyncBusy = true;
  try {
    const r = await api.post('/api/backup/webdav-sync', { url: settings.webdavUrl, user: settings.webdavUser || '', pass: settings.webdavPass || '' });
    const stamp = new Date().toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
    if ($('webdavHint')) $('webdavHint').textContent = `上次同步 ${stamp}：匹配 ${r.matched} 本，更新 ${r.updated} 本${r.uploaded ? `，上传 ${r.uploaded} 个文件` : ''}${r.downloaded ? `，下载恢复 ${r.downloaded} 本` : ''}${r.remoteOnly ? `，${r.remoteOnly} 本待恢复` : ''}`;
    if (!silent) await loadBooks();
  } catch (err) {
    const now = Date.now();
    if (!silent || now - webDavLastErrorToast > 10 * 60 * 1000) {
      webDavLastErrorToast = now;
      toast(`自动同步失败：${err.message}`, true);
    }
  } finally { webDavSyncBusy = false; }
}
function initWebDavAuto() {
  if (webDavAutoTimer) return;
  webDavAutoTimer = setInterval(() => { void runWebDavSync({ silent: true }); }, 2 * 60 * 1000);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') void runWebDavSync({ silent: true }); });
  window.addEventListener('pagehide', () => { void runWebDavSync({ silent: true }); });
}
function webdavPayload() {
  return {
    url: $('webdavUrlInput').value.trim(),
    user: $('webdavUserInput').value.trim(),
    pass: $('webdavPassInput').value
  };
}
async function exportBackup() {
  try {
    toast('正在打包书库…');
    const res = await fetch('/api/backup/export');
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      throw new Error(data.error || `导出失败 (${res.status})`);
    }
    const blob = await res.blob();
    const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, '');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `inkreader-backup-${stamp}.zip`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    toast('书库备份已导出');
  } catch (err) { toast(`导出失败：${err.message}`, true); }
}
function importBackupFile(file) {
  if (!file) return;
  confirmDialog({
    title: '从备份恢复书库',
    text: '恢复会覆盖当前书库（书籍、笔记、进度、标签、设置与统计）。建议先导出一份当前备份。确定继续吗？',
    okLabel: '覆盖并恢复',
    onOk: async () => {
      try {
        toast('正在恢复书库…');
        const form = new FormData();
        form.append('backup', file);
        const res = await fetch('/api/backup/import', { method: 'POST', body: form });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || `恢复失败 (${res.status})`);
        await reloadSettingsFromServer();
        await loadBooks();
        $('dataModal').hidden = true;
        toast(`已恢复 ${data.books ?? ''} 本书`);
      } catch (err) { toast(`恢复失败：${err.message}`, true); }
    }
  });
}

// ---------- 导入 ----------
function showImportLog(results) {
  const box = $('importLog');
  box.hidden = false;
  box.innerHTML = results.map(r => {
    if (r.error) return `<div class="err">✕ ${escapeHtml(r.fileName)}：${escapeHtml(r.error)}</div>`;
    if (r.skipped) return `<div>＝ ${escapeHtml(r.fileName)}：已存在，跳过</div>`;
    return `<div class="ok">✓ ${escapeHtml(r.book.title)}（${escapeHtml(r.book.format)}）</div>`;
  }).join('');
}
async function handleImportResults(results) {
  showImportLog(results);
  const ok = results.filter(r => r.book && !r.skipped).length;
  toast(`导入完成：成功 ${ok} 本`);
  await loadBooks();
}
let mobileImportCloseTimer = null;
// 逐本导入 + 进度/结果/取消。桌面与手机共用：一次只把一本书放进 FormData，
// 大批量（尤其是安卓「选择文件夹」）不会把所有文件同时压进内存，中途失败也不影响其余书。
const importUi = {
  begin(total) {
    clearTimeout(mobileImportCloseTimer);
    const p = $('importProgress');
    if ($('importModal')) $('importModal').hidden = false;
    if (!p) return;
    p.hidden = false;
    p.dataset.state = 'working';
    $('importLog').hidden = true;
    $('importResultList').innerHTML = '';
    $('importDoneActions').hidden = true;
    $('importCancelBtn').hidden = false;
    $('importProgressBar').style.width = '0%';
    $('importProgressText').textContent = `准备导入 ${total} 本…`;
    const ia = $('inkImportActions'); if (ia) ia.hidden = true;
    window.__inkImportBusy = true;
  },
  step(finished, total, currentName = '') {
    const bar = $('importProgressBar'), text = $('importProgressText');
    if (bar) bar.style.width = `${total ? Math.round(finished / total * 100) : 0}%`;
    if (text) text.textContent = currentName
      ? `正在导入 ${Math.min(finished + 1, total)}/${total} · ${currentName}`
      : `已完成 ${finished}/${total}`;
  },
  result(r) {
    const box = $('importResultList');
    if (!box) return;
    const div = document.createElement('div');
    const ok = Boolean(r.book && !r.skipped);
    div.className = r.error ? 'err' : (ok ? 'ok' : '');
    const tag = r.error ? '失败' : (r.skipped ? '已存在' : '成功');
    const name = r.error || r.skipped ? (r.fileName || '') : (r.book?.title || r.fileName || '');
    div.innerHTML = `<span class="ip-name">${escapeHtml(name)}</span><span class="ip-tag">${tag}${r.error ? ` · ${escapeHtml(String(r.error).slice(0, 60))}` : ''}</span>`;
    box.appendChild(div);
    box.scrollTop = box.scrollHeight;
  },
  done(results, canceled) {
    const ok = results.filter(r => r.book && !r.skipped).length;
    const skip = results.filter(r => r.skipped).length;
    const err = results.filter(r => r.error).length;
    $('importCancelBtn').hidden = true;
    $('importDoneActions').hidden = false;
    const text = $('importProgressText');
    if (text) text.textContent = `${canceled ? '已取消' : '完成'}：成功 ${ok} 本${skip ? ` · 已存在 ${skip}` : ''}${err ? ` · 失败 ${err}` : ''}`;
    const p = $('importProgress');
    if (p) { const bar = $('importProgressBar'); if (bar) bar.style.width = '100%'; }
    window.__inkImportBusy = false;
    if (p && usesCompactLayout()) {
      // 手机：成功或主动取消后自动回到书架，用一条简短提示收尾；
      // 只有确实有失败项时才保留结果面板，方便查看原因并重试。
      if (!err || canceled) {
        p.dataset.state = canceled ? 'canceled' : 'success';
        toast(canceled ? `已取消导入${ok ? `，已导入 ${ok} 本` : ''}` : `已导入 ${ok} 本新书${skip ? `，另有 ${skip} 本已在书架` : ''}`);
        mobileImportCloseTimer = setTimeout(() => {
          if (!window.__inkImportBusy) $('importModal').hidden = true;
        }, 520);
      } else {
        p.dataset.state = 'partial';
      }
    }
  }
};

const importQueue = (() => {
  let active = false, total = 0, done = 0, results = [], aborted = false, controller = null;
  function begin(n) {
    active = true; total = n; done = 0; results = []; aborted = false;
    controller = new AbortController();
    importUi.begin(n);
  }
  // task：浏览器 File（上传）或 { localPath, name }（桌面端本机路径，逐本请求）
  async function add(task) {
    if (!active || aborted) return null;
    const name = task?.name || '未命名';
    importUi.step(done, total, name);
    let r;
    try {
      const res = task?.localPath
        ? await api.post('/api/import/local', { paths: [task.localPath] }, controller.signal)
        : await api.upload([task], controller.signal);
      r = res?.results?.[0] || { fileName: name, error: '未返回结果' };
    } catch (err) {
      r = { fileName: name, error: aborted ? '已取消' : (err?.message || '导入失败') };
    }
    if (aborted && !r.book) r = { fileName: name, error: '已取消' };
    results.push(r);
    done++;
    importUi.result(r);
    importUi.step(done, total, '');
    return r;
  }
  async function end() {
    if (!active) return results;
    active = false;
    importUi.done(results, aborted);
    const ok = results.filter(r => r.book && !r.skipped).length;
    // 进度面板已完整展示结果，不再叠一条 toast 挡住列表
    const progress = $('importProgress');
    if (!progress || progress.hidden) toast(aborted ? `已取消，成功导入 ${ok} 本` : `导入完成：成功 ${ok} 本`);
    await loadBooks();
    controller = null;
    return results;
  }
  function fail(name, message) {
    if (!active || aborted) return;
    const r = { fileName: name || '未命名', error: message || '读取失败' };
    results.push(r);
    done++;
    importUi.result(r);
    importUi.step(done, total, '');
  }
  function cancel() {
    if (!active) return;
    aborted = true;
    try { controller?.abort(); } catch { /* ignore */ }
    const text = $('importProgressText');
    if (text) text.textContent = '正在取消…';
  }
  return { begin, add, fail, end, cancel, get active() { return active; }, get canceled() { return aborted; }, get results() { return results; } };
})();
window.__inkImportQueue = importQueue;

const BOOK_FILE_RE = /\.(epub|pdf|mobi|azw|azw3|txt|md|fb2|cbz|cbr|html|htm|fb2\.zip)$/i;
const basenameOf = (p) => String(p || '').split(/[\\/]/).filter(Boolean).pop() || String(p || '');

async function importFiles(fileList, opts = {}) {
  const session = Boolean(opts.session) && importQueue.active;
  if (!session && importQueue.active) { toast('正在导入中，请稍候', true); return []; }
  const files = [...fileList].filter(f => BOOK_FILE_RE.test(f.name));
  if (!files.length) { toast('没有可识别的电子书文件', true); return []; }
  if (!session) importQueue.begin(files.length);
  for (const f of files) {
    if (!importQueue.active) break;
    await importQueue.add(f);
  }
  if (!session) await importQueue.end();
  return importQueue.results;
}
// 供移动端原生桥接（选择文件夹导入等）复用
window.__inkImportFiles = importFiles;
window.__inkToast = toast;

async function importLocalTasks(tasks) {
  if (importQueue.active) { toast('正在导入中，请稍候', true); return []; }
  const list = (tasks || []).filter(t => t && t.localPath);
  if (!list.length) { toast('没有可识别的电子书文件', true); return []; }
  importQueue.begin(list.length);
  for (const t of list) {
    if (!importQueue.active || importQueue.canceled) break;
    await importQueue.add(t);
  }
  await importQueue.end();
  return importQueue.results;
}

// 桌面端「选择文件（可多选）」：逐本发给本机接口，有进度、可取消，不再一次性等待全部完成。
async function importLocalPaths(paths) {
  const list = (paths || []).filter(p => typeof p === 'string' && p);
  if (!list.length) return [];
  if (importQueue.active) { toast('正在导入中，请稍候', true); return []; }
  const tasks = [];
  const others = [];
  for (const p of list) {
    if (BOOK_FILE_RE.test(p)) tasks.push({ localPath: p, name: basenameOf(p) });
    else others.push(p);
  }
  if (others.length) {
    // 可能是拖入的文件夹（或不支持的格式）：交给服务端展开后再逐本导入
    try {
      const plan = await api.post('/api/import/plan', { paths: others });
      for (const f of plan?.files || []) tasks.push({ localPath: f.path, name: f.name });
    } catch { /* 展开失败按无可识别文件处理 */ }
  }
  if (!tasks.length) { toast('没有可识别的电子书文件', true); return []; }
  return importLocalTasks(tasks);
}

// 选择文件夹后：先只扫描出清单（很快），再逐本导入并显示进度。
async function importFromDirectory(dir) {
  if (!dir) return [];
  if (importQueue.active) { toast('正在导入中，请稍候', true); return []; }
  toast('正在扫描文件夹…');
  let plan;
  try { plan = await api.post('/api/import/plan', { dir, recursive: true }); }
  catch (err) { toast(`扫描失败：${err.message}`, true); return []; }
  const files = plan?.files || [];
  if (!files.length) { toast('所选文件夹里没有找到可导入的电子书', true); return []; }
  try { localStorage.setItem('inkLastDir', dir); } catch { /* ignore */ }
  return importLocalTasks(files.map(f => ({ localPath: f.path, name: f.name })));
}

// ---------- 本机文件夹浏览器：点进去选，不用粘贴路径 ----------
const dirBrowser = { path: '', parent: null, seq: 0, open: false };
const DIR_FOLDER_SVG = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round" aria-hidden="true"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>';

function renderDirBrowser(data) {
  const list = $('dirBrowserList');
  const isRoot = !data.path;
  $('dirBrowserPath').textContent = isRoot ? '此电脑' : data.path;
  $('dirBrowserPath').title = isRoot ? '' : data.path;
  $('dirBrowserUp').disabled = isRoot;
  list.innerHTML = '';
  if (!data.dirs.length) {
    const empty = document.createElement('div');
    empty.className = 'db-empty';
    empty.textContent = isRoot ? '没有可访问的磁盘' : '这个文件夹里没有子文件夹，可直接点「导入此文件夹」';
    list.appendChild(empty);
  }
  for (const entry of data.dirs) {
    const row = document.createElement('button');
    row.type = 'button';
    row.className = 'db-item';
    row.dataset.path = entry.path;
    row.innerHTML = `${DIR_FOLDER_SVG}<span class="db-name">${escapeHtml(entry.name)}</span><span class="db-go">进入 ›</span>`;
    row.onclick = () => dirBrowserLoad(entry.path);
    list.appendChild(row);
  }
  const crumbs = $('dirBrowserCrumbs');
  crumbs.innerHTML = '';
  if (!isRoot && Array.isArray(data.crumbs)) {
    for (const c of data.crumbs) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'db-crumb';
      b.textContent = c.name;
      b.title = c.path;
      b.onclick = () => dirBrowserLoad(c.path);
      crumbs.appendChild(b);
    }
  }
  $('dirBrowserImport').disabled = isRoot;
}

async function dirBrowserLoad(p) {
  const seq = ++dirBrowser.seq;
  const list = $('dirBrowserList');
  list.innerHTML = '<div class="db-empty">正在读取…</div>';
  $('dirBrowserPath').textContent = p ? '正在打开…' : '此电脑';
  $('dirBrowserCrumbs').innerHTML = '';
  $('dirBrowserImport').disabled = true;
  let data;
  try {
    data = await api.get('/api/fs/dirs' + (p ? `?path=${encodeURIComponent(p)}` : ''));
  } catch (err) {
    if (seq !== dirBrowser.seq) return;
    if (p) { toast(`读取失败：${err.message}`, true); return dirBrowserLoad(''); }
    list.innerHTML = `<div class="db-empty">${escapeHtml(err.message)}</div>`;
    return;
  }
  if (seq !== dirBrowser.seq) return;
  dirBrowser.path = data.path || '';
  dirBrowser.parent = data.parent || null;
  renderDirBrowser(data);
}

function openDirBrowser(startPath = '') {
  const modal = $('dirBrowserModal');
  if (!modal) return;
  let start = startPath || '';
  if (!start) { try { start = localStorage.getItem('inkLastDir') || ''; } catch { /* ignore */ } }
  modal.hidden = false;
  dirBrowser.open = true;
  dirBrowserLoad(start);
}
function closeDirBrowser() {
  const modal = $('dirBrowserModal');
  if (modal) modal.hidden = true;
  dirBrowser.open = false;
  dirBrowser.seq++;
}

// ---------- 事件绑定 ----------
function bindEvents() {
  $('importBtn').onclick = () => {
    $('importModal').hidden = false;
    $('importLog').hidden = true;
    if (!importQueue.active) {
      $('importProgress').hidden = true;
      const ia = $('inkImportActions');
      if (ia) ia.hidden = !usesCompactLayout();
    }
  };
  $('emptyImportBtn').onclick = () => $('importBtn').click();
  $('closeImportBtn').onclick = () => { tryCloseImportModal(); };
  $('importModal').onclick = (e) => { if (e.target === $('importModal')) tryCloseImportModal(); };
  $('importCancelBtn').onclick = () => importQueue.cancel();
  $('importDoneBtn').onclick = () => { $('importModal').hidden = true; };
  $('importAgainBtn').onclick = () => {
    $('importProgress').hidden = true;
    const ia = $('inkImportActions');
    if (ia) ia.hidden = !usesCompactLayout();
  };
  $('chooseFilesBtn').onclick = () => $('fileInput').click();
  $('fileInput').onchange = (e) => { importFiles(e.target.files); e.target.value = ''; };
  $('importDropzone').onclick = (e) => {
    if (e.target.tagName === 'BUTTON') return;
    if (window.electronAPI) $('nativeFilesBtn').click();
    else $('fileInput').click();
  };
  $('dirImportBtn').onclick = () => {
    const dir = $('dirPathInput').value.trim();
    if (!dir) { toast('请输入目录路径', true); return; }
    importFromDirectory(dir);
  };
  $('dirBrowseBtn')?.addEventListener('click', () => openDirBrowser($('dirPathInput').value.trim()));
  $('dirBrowserClose').onclick = closeDirBrowser;
  $('dirBrowserCancel').onclick = closeDirBrowser;
  $('dirBrowserModal').onclick = (e) => { if (e.target === $('dirBrowserModal')) closeDirBrowser(); };
  $('dirBrowserUp').onclick = () => {
    if (!dirBrowser.path) return;
    dirBrowserLoad(dirBrowser.parent || '');
  };
  $('dirBrowserImport').onclick = () => {
    const dir = dirBrowser.path;
    if (!dir) return;
    closeDirBrowser();
    importFromDirectory(dir);
  };

  $('shelfSearch').oninput = () => { renderShelf(); scheduleGlobalSearch(); };
  $('shelfSearch').onfocus = () => { if ($('shelfSearch').value.trim()) scheduleGlobalSearch(); };
  $('shelfSearch').onkeydown = (e) => {
    if (e.key === 'Escape') { $('shelfSearch').value = ''; closeGlobalSearch(); renderShelf(); }
  };
  $('sortSelect').onchange = renderShelf;
  $('tagFilter').onchange = () => { activeTag = $('tagFilter').value; batchSelected.clear(); renderShelf(); };
  $('viewToggleBtn').onclick = () => {
    shelfView = shelfView === 'grid' ? 'list' : 'grid';
    localStorage.setItem('inkreader.shelfView', shelfView);
    renderShelf();
  };
  $('batchBtn').onclick = () => setBatchMode(!batchMode);
  $('batchCancelBtn').onclick = () => setBatchMode(false);
  $('batchSelectAllBtn').onclick = () => {
    const ids = getVisibleBooks().map(b => b.id);
    if (ids.length && ids.every(id => batchSelected.has(id))) batchSelected.clear();
    else ids.forEach(id => batchSelected.add(id));
    renderShelf();
  };
  $('batchBar').querySelectorAll('[data-status]').forEach(btn => {
    btn.onclick = () => batchSetStatus(btn.dataset.status);
  });
  $('batchDeleteBtn').onclick = () => batchDelete();
  $('brandBtn').onclick = () => { if (activeReader) activeReader.close(); };
  $('brandBtn').onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); $('brandBtn').click(); } };

  $('shelfThemeBtn').onclick = (e) => {
    e.stopPropagation();
    toggleShelfThemePanel();
  };
  $('shelfThemePanel').addEventListener('click', (e) => e.stopPropagation());
  $('themeQuickBtn').onclick = cycleTheme;

  // 统计 / 数据弹窗
  $('statsBtn').onclick = () => openStatsModal();
  $('statsCloseBtn').onclick = () => { $('statsModal').hidden = true; };
  $('statsModal').onclick = (e) => { if (e.target === $('statsModal')) $('statsModal').hidden = true; };
  $('backupBtn').onclick = () => openDataModal();
  $('dataModalCloseBtn').onclick = () => { $('dataModal').hidden = true; };
  $('dataModal').onclick = (e) => { if (e.target === $('dataModal')) $('dataModal').hidden = true; };
  $('exportBackupBtn').onclick = () => exportBackup();
  $('importBackupBtn').onclick = () => $('importBackupInput').click();
  $('importBackupInput').onchange = (e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) importBackupFile(f); };
  $('autoBackupCreateBtn').onclick = async () => {
    const btn = $('autoBackupCreateBtn'); btn.disabled = true;
    try { await api.post('/api/backup/auto-create', {}); toast('已创建书库快照'); await refreshAutoBackups(); }
    catch (err) { toast(`创建失败：${err.message}`, true); }
    finally { btn.disabled = false; }
  };
  $('webdavSaveBtn').onclick = () => {
    saveSettings(webdavPayload());
    $('webdavHint').textContent = 'WebDAV 配置已保存到本机。';
    toast('WebDAV 配置已保存');
  };
  $('webdavUploadBtn').onclick = async () => {
    const payload = webdavPayload();
    if (!payload.url) { toast('请先填写 WebDAV 地址', true); return; }
    saveSettings(payload);
    const btn = $('webdavUploadBtn');
    btn.disabled = true; btn.textContent = '上传中…';
    try {
      const r = await api.post('/api/backup/webdav-upload', payload);
      toast(`已上传备份（${formatSize(r.size)}）`);
    } catch (err) { toast(err.message, true); }
    finally { btn.disabled = false; btn.textContent = '上传备份到云端'; }
  };
  $('webdavRestoreBtn').onclick = () => {
    const payload = webdavPayload();
    if (!payload.url) { toast('请先填写 WebDAV 地址', true); return; }
    saveSettings(payload);
    confirmDialog({
      title: '从云端恢复',
      text: '将从 WebDAV 下载 inkreader-backup.zip 并覆盖当前书库，确定继续吗？',
      okLabel: '下载并恢复',
      onOk: async () => {
        const btn = $('webdavRestoreBtn');
        btn.disabled = true; btn.textContent = '恢复中…';
        try {
          const r = await api.post('/api/backup/webdav-restore', payload);
          await reloadSettingsFromServer();
          await loadBooks();
          $('dataModal').hidden = true;
          toast(`已从云端恢复 ${r.books ?? ''} 本书`);
        } catch (err) { toast(err.message, true); }
        finally { btn.disabled = false; btn.textContent = '从云端恢复'; }
      }
    });
  };
  $('webdavSyncBtn').onclick = async () => {
    const payload = webdavPayload();
    if (!payload.url) { toast('请先填写 WebDAV 地址', true); return; }
    saveSettings(payload);
    const btn = $('webdavSyncBtn'); btn.disabled = true; btn.textContent = '同步中…';
    try {
      const r = await api.post('/api/backup/webdav-sync', payload);
      await loadBooks();
      const stamp = new Date().toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
      $('webdavHint').textContent = `上次同步 ${stamp}：匹配 ${r.matched} 本，更新 ${r.updated} 本${r.uploaded ? `，上传 ${r.uploaded} 个文件` : ''}${r.downloaded ? `，下载恢复 ${r.downloaded} 本` : ''}${r.remoteOnly ? `，${r.remoteOnly} 本待恢复` : ''}`;
      toast(`同步完成：匹配 ${r.matched} 本，更新 ${r.updated} 本${r.uploaded ? `，上传 ${r.uploaded} 个文件` : ''}${r.downloaded ? `，自动恢复 ${r.downloaded} 本` : ''}${r.removed ? `，移除 ${r.removed} 本` : ''}${r.remoteOnly ? `，${r.remoteOnly} 本待恢复` : ''}`);
    } catch (err) { toast(err.message, true); }
    finally { btn.disabled = false; btn.textContent = '同步进度与笔记'; }
  };
  $('webdavAutoToggle').onchange = (e) => {
    saveSettings({ webdavAuto: e.target.checked, ...webdavPayload() });
    if (e.target.checked) {
      if (!settings.webdavUrl) { toast('请先填写并保存 WebDAV 地址', true); return; }
      void runWebDavSync({ silent: false });
    }
  };
  $('checkUpdateBtn').onclick = async () => {
    const updateUrl = $('updateUrlInput').value.trim();
    saveSettings({ updateUrl });
    $('updateResult').textContent = '正在检查…';
    try {
      // 立即落盘，避免防抖保存未完成导致后端读到旧地址
      await api.put('/api/settings', { updateUrl });
      const r = await api.get('/api/update/check');
      if (!r.configured) {
        $('updateResult').textContent = '未配置更新源地址';
      } else if (r.hasUpdate) {
        const safeUrl = /^https?:\/\//i.test(r.url || '') ? r.url : '';
        $('updateResult').innerHTML = `发现新版本 v${escapeHtml(r.latest)}（当前 v${escapeHtml(r.current)}）${safeUrl ? ` · <a href="${escapeAttr(safeUrl)}" target="_blank" rel="noopener">前往下载</a>` : ''}${r.notes ? `<br/>${escapeHtml(r.notes)}` : ''}`;
      } else {
        $('updateResult').textContent = `已是最新版本 v${r.current}`;
      }
    } catch (err) { $('updateResult').textContent = `检查失败：${err.message}`; }
  };

  // 编辑书籍
  $('editCancelBtn').onclick = closeEditModal;
  $('editCloseBtn').onclick = closeEditModal;
  $('bookEditModal').onclick = (e) => { if (e.target === $('bookEditModal')) closeEditModal(); };
  $('editSaveBtn').onclick = saveEditModal;
  $('editCoverInput').onchange = (e) => {
    const f = e.target.files?.[0];
    if (!f) return;
    editCoverFile = f;
    $('editCoverPreview').src = URL.createObjectURL(f);
  };

  // 桌面能力
  if (window.electronAPI) {
    $('trayCloseToggle').onchange = (e) => {
      saveSettings({ closeToTray: e.target.checked });
      window.electronAPI.setCloseToTray?.(e.target.checked);
    };
    $('alwaysOnTopBtn').onclick = async () => {
      isAlwaysOnTop = !isAlwaysOnTop;
      await window.electronAPI.setAlwaysOnTop?.(isAlwaysOnTop);
      $('alwaysOnTopBtn').classList.toggle('active', isAlwaysOnTop);
      $('alwaysOnTopBtn').textContent = isAlwaysOnTop ? '已置顶（点击取消）' : '窗口置顶';
    };
    $('miniModeBtn').onclick = async () => {
      $('dataModal').hidden = true;
      await window.electronAPI.setMini?.(true);
      document.body.classList.add('mini-mode');
      $('miniExitBtn').hidden = false;
      if (activeReader && !document.body.classList.contains('immersive')) activeReader.toggleImmersive();
      toast('已进入迷你阅读窗');
    };
    $('miniExitBtn').onclick = async () => {
      await window.electronAPI.setMini?.(false);
      document.body.classList.remove('mini-mode');
      $('miniExitBtn').hidden = true;
      if (activeReader && document.body.classList.contains('immersive')) activeReader.toggleImmersive();
      toast('已还原窗口');
    };
  }

  // 设置面板
  const bindSeg = (sel, key, parse = v => v) => document.querySelectorAll(`${sel} button`).forEach(btn =>
    btn.onclick = () => saveSettings({ [key]: parse(btn.dataset.val) }));
  document.querySelectorAll('#themeOptions .theme-chip').forEach(btn =>
    btn.onclick = () => saveSettings({ theme: btn.dataset.themeVal, themeAuto: 'off' }));
  bindSeg('#fontFamilyOptions', 'fontFamily');
  $('customFontPickBtn').onclick = () => $('customFontInput').click();
  document.querySelector('#fontFamilyOptions [data-val="custom"]').onclick = () => {
    if (!customFontFace) { toast('请先导入一个本机字体文件', true); $('customFontInput').click(); return; }
    saveSettings({ fontFamily: 'custom' });
  };
  $('customFontInput').onchange = async (e) => {
    const file = e.target.files?.[0]; e.target.value = '';
    if (!file) return;
    if (!/\.(ttf|otf|woff2?)$/i.test(file.name)) { toast('请选择 TTF、OTF 或 WOFF 字体文件', true); return; }
    if (file.size > 20 * 1024 * 1024) { toast('字体文件过大（上限 20MB）', true); return; }
    try {
      const buffer = await file.arrayBuffer();
      const face = new FontFace('InkReaderCustom', buffer);
      await face.load();
      if (customFontFace) document.fonts.delete(customFontFace);
      document.fonts.add(face); customFontFace = face;
      await fontStoreRequest('readwrite', os => os.put({ name: file.name, buffer }, 'custom'));
      saveSettings({ fontFamily: 'custom', customFontName: file.name });
      syncCustomFontUi(file.name);
      toast(`已启用自定义字体：${file.name}`);
    } catch (err) { toast(`字体加载失败：${err.message}`, true); }
  };
  $('customFontClearBtn').onclick = async () => {
    if (customFontFace) { try { document.fonts.delete(customFontFace); } catch { /* ignore */ } customFontFace = null; }
    try { await fontStoreRequest('readwrite', os => os.delete('custom')); } catch { /* ignore */ }
    saveSettings({ fontFamily: 'serif', customFontName: '' });
    syncCustomFontUi('');
    toast('已移除自定义字体');
  };
  $('turnModeOptions')?.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-val]');
    if (!btn) return;
    const val = btn.dataset.val;
    if (activeReader?.setTurnMode) {
      activeReader.setTurnMode(val);
    } else if (val === 'vscroll') {
      saveSettings({ viewMode: 'scroll', pdfFlow: 'continuous', comicFlow: 'continuous' });
    } else {
      saveSettings({ viewMode: 'paginated', pdfFlow: 'single', comicFlow: 'single', pageEffect: val });
    }
  });
  bindSeg('#viewModeOptions', 'viewMode');
  bindSeg('#pageModeOptions', 'pageMode');
  bindSeg('#pageEffectOptions', 'pageEffect');
  bindSeg('#themeAutoOptions', 'themeAuto');
  $('themeDaySelect').onchange = (e) => saveSettings({ themeDay: e.target.value });
  $('themeNightSelect').onchange = (e) => saveSettings({ themeNight: e.target.value });
  $('customBgInput').oninput = (e) => saveSettings({ customBg: e.target.value });
  $('clearCustomBgBtn').onclick = () => { saveSettings({ customBg: '' }); toast('已恢复主题书页底色'); };
  bindSeg('#coverSingleOptions', 'coverSingle', v => v === 'yes');
  bindSeg('#comicDirOptions', 'comicDirection');
  bindSeg('#indentOptions', 'indent', v => v === 'yes');
  $('fontSizeRange').oninput = (e) => saveSettings({ fontSize: Number(e.target.value) });
  $('lineHeightRange').oninput = (e) => saveSettings({ lineHeight: Number(e.target.value) });
  $('paraSpacingRange').oninput = (e) => saveSettings({ paragraphSpacing: Number(e.target.value) });
  $('contentWidthRange').oninput = (e) => saveSettings({ contentWidth: Number(e.target.value) });
  $('pageMarginRange').oninput = (e) => saveSettings({ pageMargin: Number(e.target.value) });
  $('brightnessRange').oninput = (e) => saveSettings({ brightness: Number(e.target.value) });
  $('autoScrollSpeedRange').oninput = (e) => saveSettings({ autoScrollSpeed: Number(e.target.value) });
  $('ttsRateRange').oninput = (e) => saveSettings({ ttsRate: Number(e.target.value) });

  // 全局 Esc / 点击外部关闭浮层
  window.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if (dirBrowser.open) { closeDirBrowser(); return; }
    if (!$('globalSearchPanel').hidden) closeGlobalSearch();
    if (bookMenuEl) closeBookMenu();
    if (!$('bookEditModal').hidden) closeEditModal();
    if (!$('confirmModal').hidden && !activeReader) $('confirmModal').hidden = true;
    if (!$('statsModal').hidden) $('statsModal').hidden = true;
    if (!$('dataModal').hidden) $('dataModal').hidden = true;
    if (!$('importModal').hidden) tryCloseImportModal();
    if (!$('shelfThemePanel').hidden) toggleShelfThemePanel(false);
  });
  document.addEventListener('mousedown', (e) => {
    if (!$('globalSearchPanel').hidden && !e.target.closest?.('#shelfSearchWrap')) closeGlobalSearch();
    if (!$('shelfThemePanel').hidden && !e.target.closest?.('#shelfThemePanel, #shelfThemeBtn')) toggleShelfThemePanel(false);
  });
  $('shelfSearchWrap').addEventListener('focusout', () => {
    setTimeout(() => { if (!document.activeElement || !document.activeElement.closest?.('#shelfSearchWrap')) closeGlobalSearch(); }, 180);
  });
  window.addEventListener('resize', closeBookMenu);

  // 全局拖放
  let dragDepth = 0;
  window.addEventListener('dragenter', (e) => {
    e.preventDefault();
    dragDepth++;
    $('globalDrop').hidden = false;
  });
  window.addEventListener('dragover', (e) => e.preventDefault());
  window.addEventListener('dragleave', (e) => {
    e.preventDefault();
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) $('globalDrop').hidden = true;
  });
  window.addEventListener('drop', (e) => {
    e.preventDefault();
    dragDepth = 0;
    $('globalDrop').hidden = true;
    const dropped = e.dataTransfer?.files;
    if (!dropped?.length) return;
    if (window.electronAPI?.getPathForFile) {
      // 桌面端拿真实路径：拖入的文件夹也能递归展开导入
      const paths = [];
      for (const f of dropped) {
        try { const p = window.electronAPI.getPathForFile(f); if (p) paths.push(p); } catch { /* ignore */ }
      }
      if (paths.length) { importLocalPaths(paths); return; }
    }
    importFiles(dropped);
  });

  // 拖放区高亮
  const dz = $('importDropzone');
  dz.addEventListener('dragover', (e) => { e.preventDefault(); dz.classList.add('dragover'); });
  dz.addEventListener('dragleave', () => dz.classList.remove('dragover'));
}

function initThemeSelects() {
  const options = THEME_ORDER.map(t => `<option value="${t}">${THEME_NAMES[t]}</option>`).join('');
  $('themeDaySelect').innerHTML = options;
  $('themeNightSelect').innerHTML = options;
}

async function init() {
  bindEvents();
  initThemeSelects();
  markSystemFonts();
  try {
    if (window.electronAPI) {
      $('nativePickRow').hidden = false;
      $('chooseFilesBtn').hidden = true;
      $('dirBrowseBtn').hidden = true; // 桌面端用上方「选择文件夹…」入口，避免重复
      $('nativeFilesBtn').onclick = async () => importLocalPaths(await window.electronAPI.pickFiles());
      $('nativeDirBtn').onclick = () => openDirBrowser();
    }
    settings = await api.get('/api/settings');
    renderShelfThemePanel();
    applyTheme();
    applyShelfTheme();
    applyReaderCss();
    initAutoThemeWatch();
    initWebDavAuto();
    if (window.electronAPI) {
      window.electronAPI.setCloseToTray?.(Boolean(settings.closeToTray));
      try {
        const st = await window.electronAPI.getWindowState?.();
        if (st) {
          isAlwaysOnTop = Boolean(st.alwaysOnTop);
          if (st.mini) { document.body.classList.add('mini-mode'); $('miniExitBtn').hidden = false; }
        }
      } catch { /* ignore */ }
    }
    await loadBooks();
    const params = new URLSearchParams(location.search);
    if (params.get('tile') === '1' && !window.electronAPI) {
      try {
        window.resizeTo(Math.round(screen.availWidth / 2), Math.max(600, screen.availHeight - 100));
        window.moveTo(Math.round(screen.availWidth / 2), 60);
      } catch { /* 浏览器可能忽略窗口位置 */ }
    }
    const bookId = params.get('book');
    if (bookId && books.some(b => b.id === bookId)) await openBook(bookId);
  } catch (err) {
    toast(`初始化失败：${err.message}`, true);
  }
}
init();
