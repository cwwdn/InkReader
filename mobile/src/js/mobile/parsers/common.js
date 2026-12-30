// 浏览器端解析器共用的类型 / 工具函数

export const IMAGE_RE = /\.(jpe?g|png|gif|webp|bmp|avif)$/i;

const MIME = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp',
  svg: 'image/svg+xml', bmp: 'image/bmp', avif: 'image/avif',
  css: 'text/css', xhtml: 'application/xhtml+xml', html: 'text/html', htm: 'text/html',
  xml: 'application/xml', opf: 'application/oebps-package+xml', ncx: 'application/x-dtbncx+xml',
  js: 'text/javascript', mjs: 'text/javascript', json: 'application/json', txt: 'text/plain',
  mp3: 'audio/mpeg', m4a: 'audio/mp4', mp4: 'video/mp4', ogg: 'audio/ogg', wav: 'audio/wav',
  woff: 'font/woff', woff2: 'font/woff2', ttf: 'font/ttf', otf: 'font/otf', ttc: 'font/collection'
};

export function mimeByName(name, fallback = 'application/octet-stream') {
  const i = String(name || '').lastIndexOf('.');
  if (i < 0) return fallback;
  return MIME[String(name).slice(i + 1).toLowerCase()] || fallback;
}

export function extName(name) {
  const i = String(name || '').lastIndexOf('.');
  return i >= 0 ? String(name).slice(i).toLowerCase() : '';
}

export function sortNatural(a, b) {
  return String(a).localeCompare(String(b), undefined, { numeric: true, sensitivity: 'base' });
}

export function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function extractTitleFromHtml(html) {
  const m = String(html || '').match(/<h[1-3][^>]*>([\s\S]*?)<\/h[1-3]>/i)
    || String(html || '').match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  return m ? m[1].replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim().slice(0, 80) : '';
}

/** 从文件头判断图片扩展名（用于没有后缀信息的二进制资源） */
export function imageExtFromBytes(input) {
  const b = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (b.length < 12) return null;
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4E && b[3] === 0x47) return '.png';
  if (b[0] === 0xFF && b[1] === 0xD8 && b[2] === 0xFF) return '.jpg';
  if (b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46) return '.gif';
  const ascii4 = String.fromCharCode(b[0], b[1], b[2], b[3]);
  const ascii8 = ascii4 + String.fromCharCode(b[4], b[5], b[6], b[7]);
  if (ascii4 === 'RIFF' && String.fromCharCode(b[8], b[9], b[10], b[11]) === 'WEBP') return '.webp';
  if (ascii8.slice(4, 8) === 'ftyp') return '.avif';
  if (b[0] === 0x42 && b[1] === 0x4D) return '.bmp';
  const head = new TextDecoder('utf-8', { fatal: false }).decode(b.subarray(0, 160)).trimStart();
  if (/^<svg[\s>]/i.test(head) || (/^<\?xml/i.test(head) && head.includes('<svg'))) return '.svg';
  return null;
}

/** 把解析结果转换为 Blob */
export function toBlob(data, mime) {
  const part = data instanceof Blob ? data : (data instanceof Uint8Array ? [data] : [new Uint8Array(data)]);
  return new Blob(part, { type: mime || 'application/octet-stream' });
}
