// 墨阅安卓版 Service Worker：只为「无法被页面 fetch 拦截」的子资源提供本地读取
// （封面/章节图片/漫画页 <img>、PDF 原文件、词典发音 <audio>），数据来自同一 IndexedDB。
const DB_NAME = 'inkreader';
const DB_VERSION = 1;

function openDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      for (const name of ['kv', 'books', 'contents', 'searches', 'assets', 'files']) {
        if (!db.objectStoreNames.contains(name)) db.createObjectStore(name);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function idbGet(store, key) {
  try {
    const db = await openDb();
    return await new Promise((resolve, reject) => {
      const req = db.transaction(store, 'readonly').objectStore(store).get(key);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  } catch { return undefined; }
}

const MIME = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp',
  svg: 'image/svg+xml', bmp: 'image/bmp', avif: 'image/avif', pdf: 'application/pdf',
  css: 'text/css', mp3: 'audio/mpeg', m4a: 'audio/mp4', mp4: 'video/mp4', ogg: 'audio/ogg', wav: 'audio/wav',
  woff: 'font/woff', woff2: 'font/woff2', ttf: 'font/ttf', otf: 'font/otf',
  epub: 'application/epub+zip', txt: 'text/plain', html: 'text/html', htm: 'text/html'
};
function mimeByName(name) {
  const i = String(name || '').lastIndexOf('.');
  return i >= 0 ? (MIME[String(name).slice(i + 1).toLowerCase()] || 'application/octet-stream') : 'application/octet-stream';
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

function escapeXml(s) {
  return String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&apos;');
}
function fallbackCover(book) {
  const palettes = {
    EPUB: ['#3b6ea5', '#1b3a5c'], PDF: ['#b85042', '#6e2620'], MOBI: ['#4a7c59', '#20402c'],
    AZW: ['#4a7c59', '#20402c'], AZW3: ['#4a7c59', '#20402c'], TXT: ['#7a6a53', '#3d3428'],
    MD: ['#7a6a53', '#3d3428'], FB2: ['#6b5b95', '#342a52'], CBZ: ['#c07a3e', '#6d3f18'], CBR: ['#c07a3e', '#6d3f18']
  };
  const [c1, c2] = palettes[book.format] || ['#5b7c99', '#2c4359'];
  const title = String(book.title || '未命名书籍');
  const lines = [];
  for (let i = 0; i < title.length && lines.length < 4; i += 10) lines.push(title.slice(i, i + 10));
  const titleSvg = lines.map((line, i) =>
    `<text x="60" y="${250 + i * 42}" font-size="27" font-family="serif" fill="#ffffff" font-weight="600">${escapeXml(line)}</text>`
  ).join('');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="400" height="600" viewBox="0 0 400 600">
  <defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${c1}"/><stop offset="1" stop-color="${c2}"/></linearGradient></defs>
  <rect width="400" height="600" fill="url(#g)"/>
  <rect x="18" y="18" width="364" height="564" fill="none" stroke="#ffffff" stroke-opacity="0.22" stroke-width="1.5"/>
  <line x1="60" y1="210" x2="130" y2="210" stroke="#ffffff" stroke-opacity="0.7" stroke-width="3"/>
  ${titleSvg}
  <text x="60" y="492" font-size="16" font-family="sans-serif" fill="#ffffff" fill-opacity="0.82">${escapeXml((book.author || '').slice(0, 24))}</text>
  <text x="60" y="540" font-size="13" font-family="sans-serif" fill="#ffffff" fill-opacity="0.55" letter-spacing="2">${escapeXml(book.format || 'BOOK')}</text>
</svg>`;
  return new Response(svg, { status: 200, headers: { 'Content-Type': 'image/svg+xml; charset=utf-8', 'Cache-Control': 'no-store' } });
}

function decodeSeg(s) {
  try { return decodeURIComponent(s); } catch { return s; }
}

async function handleApiGet(url) {
  const seg = url.pathname.split('/').filter(Boolean).map(decodeSeg);
  // ['api','books',id,'cover' | 'file' | 'assets' ...]
  if (seg[0] !== 'api') return new Response('Not Found', { status: 404 });
  if (seg[1] === 'dict' && seg[2] === 'audio') {
    const u = url.searchParams.get('u') || '';
    if (!/^https:\/\//.test(u)) return new Response('Bad Request', { status: 400 });
    try {
      const host = new URL(u).hostname;
      if (!(host === 'img.zdic.net' || host === 'dict.youdao.com')) return new Response('Forbidden', { status: 403 });
    } catch { return new Response('Bad Request', { status: 400 }); }
    try {
      // 跨域媒体不需要 CORS，opaque 响应对 <audio> 可用
      return await fetch(u, { mode: 'no-cors' });
    } catch {
      return Response.redirect(u, 302);
    }
  }
  if (seg[1] !== 'books' || !seg[2]) return new Response('Not Found', { status: 404 });
  const id = seg[2];
  const book = await idbGet('books', id);
  if (!book) return new Response('Not Found', { status: 404 });

  if (seg[3] === 'cover' && seg.length === 4) {
    if (book.coverFile) {
      const asset = await idbGet('assets', `${id}/${book.coverFile}`);
      if (asset) return blobResponse(asset, asset.type || mimeByName(book.coverFile));
    }
    return fallbackCover(book);
  }
  if (seg[3] === 'file' && seg.length === 4) {
    const file = await idbGet('files', id);
    if (!file) return new Response('Not Found', { status: 404 });
    return blobResponse(file, file.type || mimeByName(book.fileName || ''));
  }
  if (seg[3] === 'assets') {
    let key = null;
    let mime = '';
    if (seg[4] === 'comic' && seg[5]) {
      key = `${id}/comic/${seg[5]}`;
      mime = mimeByName(seg[5]);
    } else if (seg[4] && seg.length === 5) {
      key = `${id}/${seg[4]}`;
      mime = mimeByName(seg[4]);
    }
    if (!key) return new Response('Not Found', { status: 404 });
    const asset = await idbGet('assets', key);
    if (!asset) return new Response('Not Found', { status: 404 });
    return blobResponse(asset, asset.type || mime);
  }
  return new Response('Not Found', { status: 404 });
}

self.addEventListener('install', () => {
  self.skipWaiting();
});
self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});
self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (!url.pathname.startsWith('/api/')) return;
  event.respondWith(handleApiGet(url));
});
