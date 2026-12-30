// 安卓版浏览器端通用工具（从桌面版 server.js / src/utils.js / src/parsers/base.js 移植纯逻辑部分）

export const newId = () => {
  try {
    if (globalThis.crypto?.randomUUID) return crypto.randomUUID();
  } catch { /* ignore */ }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
};

export function stripTags(html) {
  return String(html || '')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

export function safeFileName(name) {
  return String(name || '').replace(/[<>:"/\\|?*\x00-\x1F]/g, '_').trim();
}

export function extname(name) {
  const base = basename(name);
  const i = base.lastIndexOf('.');
  return i > 0 ? base.slice(i).toLowerCase() : '';
}

export function basename(p) {
  const s = String(p || '').replace(/\\/g, '/');
  const i = s.lastIndexOf('/');
  return i >= 0 ? s.slice(i + 1) : s;
}

export function posixDirname(p) {
  const s = String(p || '').replace(/\\/g, '/');
  const i = s.lastIndexOf('/');
  return i > 0 ? s.slice(0, i) : '';
}

export function posixNormalize(p) {
  const out = [];
  for (const part of String(p || '').replace(/\\/g, '/').split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') { out.pop(); continue; }
    out.push(part);
  }
  return out.join('/');
}

/** 以 baseDir 为基准解析相对路径（URL 中的 #hash / ?query 会被保留） */
export function resolveHrefPath(baseDir, href) {
  const raw = String(href || '');
  const hashIdx = raw.search(/[?#]/);
  const pathPart = hashIdx >= 0 ? raw.slice(0, hashIdx) : raw;
  const suffix = hashIdx >= 0 ? raw.slice(hashIdx) : '';
  let decoded = pathPart;
  try { decoded = decodeURIComponent(pathPart); } catch { /* 保留原样 */ }
  const joined = decoded.startsWith('/') ? decoded.slice(1) : `${baseDir ? baseDir + '/' : ''}${decoded}`;
  return { path: posixNormalize(joined), suffix };
}

/** 文本解码：BOM → 严格 UTF-8 → GB18030 → UTF-8 兜底 */
export function decodeText(input) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (bytes[0] === 0xEF && bytes[1] === 0xBB && bytes[2] === 0xBF) {
    return new TextDecoder('utf-8').decode(bytes.subarray(3));
  }
  if (bytes[0] === 0xFF && bytes[1] === 0xFE) return new TextDecoder('utf-16le').decode(bytes.subarray(2));
  if (bytes[0] === 0xFE && bytes[1] === 0xFF) return new TextDecoder('utf-16be').decode(bytes.subarray(2));
  try {
    const utf8 = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    if (!utf8.includes('\uFFFD')) return utf8;
  } catch { /* 不是合法 UTF-8，尝试 GB18030 */ }
  try {
    return new TextDecoder('gb18030').decode(bytes);
  } catch {
    return new TextDecoder('utf-8').decode(bytes);
  }
}

/* ---------------- 元数据归一化（与桌面版 base.js 保持一致） ---------------- */
function pickName(entry) {
  if (!entry) return '';
  if (typeof entry === 'string') return entry.trim();
  if (Array.isArray(entry)) return entry.map(pickName).filter(Boolean).join('、');
  if (typeof entry === 'object') {
    if (entry.name && typeof entry.name === 'string') return entry.name.trim();
    if (entry.contributor && typeof entry.contributor === 'string') return entry.contributor.trim();
    if (entry.firstName || entry.lastName) {
      return [entry.firstName, entry.middleName, entry.lastName].filter(Boolean).join(' ').trim();
    }
    return String(entry.text || entry['#text'] || entry.id || '').trim();
  }
  return '';
}

function pickDate(value) {
  if (!value) return '';
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return pickDate(value[0]);
  if (typeof value === 'object') return String(value['#text'] || value.text || Object.values(value)[0] || '').trim();
  return '';
}

function pickIdentifier(value) {
  if (!value) return '';
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return pickIdentifier(value[0]);
  if (typeof value === 'object') return String(value.id || value['#text'] || value.text || '').trim();
  return '';
}

export function normalizeMetadata(meta = {}, fallbackTitle = '') {
  const author = pickName(meta.author || meta.creator || meta.authors || meta.creators);
  const description = pickName(meta.description || meta.summary || meta.annotation);
  const subject = pickName(meta.subject || meta.subjects || meta.tags || meta.genre);
  const identifier = pickIdentifier(meta.identifier) || pickIdentifier(meta.packageIdentifier);
  return {
    title: String(meta.title || fallbackTitle || '未命名书籍').trim(),
    author: author || '未知作者',
    description: String(description).slice(0, 4000),
    publisher: pickName(meta.publisher),
    language: String(meta.language || '').trim(),
    published: pickDate(meta.published || meta.date),
    subject,
    identifier
  };
}

/* ---------------- 书名兜底封面 SVG（与桌面版一致） ---------------- */
export function escapeXml(s) {
  return String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&apos;');
}

export function makeFallbackCover(book) {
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

/* ---------------- 标注 / 笔记规范化（与桌面版 server.js 保持一致） ---------------- */
export const HL_COLORS = ['yellow', 'green', 'pink', 'blue', 'purple', 'orange'];
export const HL_STYLES = ['highlight', 'underline', 'wavy', 'strike'];

export function normalizeTags(raw) {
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

export function normalizeQuote(raw) {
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
export function normalizeHighlightAnchor(raw) {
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

export function makeHighlightItem(raw) {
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

/** 请求错误（带 HTTP 状态码） */
export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

/* ---------------- 二进制 / Base64 转换（供原生插件桥接使用） ---------------- */
export function bytesToBase64(input) {
  const u8 = input instanceof Uint8Array ? input : new Uint8Array(input);
  let bin = '';
  const chunk = 0x8000;
  for (let i = 0; i < u8.length; i += chunk) {
    bin += String.fromCharCode.apply(null, u8.subarray(i, i + chunk));
  }
  return btoa(bin);
}

export function base64ToBytes(str) {
  const bin = atob(String(str || ''));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
