import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import sanitizeHtml from 'sanitize-html';

export const newId = () => crypto.randomUUID();

export function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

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

export function formatBytes(bytes) {
  if (!bytes) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  const i = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  return `${(bytes / Math.pow(1024, i)).toFixed(i ? 1 : 0)} ${units[i]}`;
}

/**
 * 将 lingo-reader 生成的绝对资源路径重写为可通过 HTTP 访问的 URL，
 * 并过滤危险标签与属性。
 */
export function normalizeChapterHtml(html, bookId, assetsDir) {
  let out = String(html || '');
  const assetsUrl = `/api/books/${bookId}/assets/`;

  // 处理 HTML 属性中的资源路径（src / poster / href / xlink:href）
  out = out.replace(/((?:xlink:)?(?:src|poster|href)\s*=\s*)(["'])([^"']*)\2/gi, (full, attr, quote, value) => {
    const v = value.trim();
    const isHref = /href\s*=\s*$/i.test(attr);
    if (/^(https?:|data:|mailto:|#)/i.test(v)) return full;
    if (/^(epub|mobi|fb2|kf8):/i.test(v)) {
      // 书内跨文件链接（如脚注指向另一 xhtml）：原样保留，由阅读器解析跳转
      return isHref ? full : `${attr}${quote}${quote}`;
    }
    if (/^(javascript|vbscript):/i.test(v)) return `${attr}${quote}${quote}`;
    // 指向资源目录或绝对路径
    if (v.includes('assets') || path.isAbsolute(v) || /^[a-zA-Z]:[\\/]/.test(v) || v.startsWith('images/')) {
      const base = path.basename(v.replace(/\\/g, '/'));
      if (base) return `${attr}${quote}${assetsUrl}${encodeURIComponent(base)}${quote}`;
    }
    // 相对资源路径（图片等）
    if (/\.(png|jpe?g|gif|webp|svg|bmp|avif)$/i.test(v)) {
      const base = path.basename(v.replace(/\\/g, '/'));
      return `${attr}${quote}${assetsUrl}${encodeURIComponent(base)}${quote}`;
    }
    // 书内相对链接（脚注 / 章内锚点）：保留 href，阅读器统一拦截并弹出脚注或跳转
    if (isHref && v) return full;
    // 其余相对链接（脚本、样式等）忽略
    return `${attr}${quote}${quote}`;
  });

  // 处理 CSS url(...)
  out = out.replace(/url\(\s*(['"]?)([^)'"]+)\1\s*\)/gi, (full, quote, value) => {
    const v = value.trim();
    if (/^(https?:|data:|\/api\/)/i.test(v)) return full;
    const base = path.basename(v.replace(/\\/g, '/'));
    if (!base) return full;
    return `url(${assetsUrl}${encodeURIComponent(base)})`;
  });

  // 清理危险内容，保留排版常用标签与样式
  return sanitizeHtml(out, {
    allowedTags: sanitizeHtml.defaults.allowedTags.concat([
      'img', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'section', 'article', 'div',
      'span', 'p', 'br', 'hr', 'table', 'thead', 'tbody', 'tr', 'td', 'th',
      'figure', 'figcaption', 'svg', 'path', 'style', 'sup', 'sub', 'ruby', 'rt', 'rp',
      'blockquote', 'pre', 'code', 'em', 'strong', 'ul', 'ol', 'li', 'dl', 'dt', 'dd',
      'audio', 'video', 'source', 'strike', 'del', 'ins', 'small', 'big', 'center'
    ]),
    allowedAttributes: {
      '*': ['id', 'class', 'style', 'dir', 'lang', 'title', 'align', 'valign', 'colspan', 'rowspan', 'width', 'height'],
      img: ['src', 'alt', 'width', 'height', 'style', 'class'],
      a: ['href', 'name', 'id', 'target', 'rel'],
      svg: ['viewBox', 'width', 'height', 'xmlns'],
      path: ['d', 'fill', 'stroke', 'stroke-width'],
      audio: ['src', 'controls'],
      video: ['src', 'poster', 'controls', 'width', 'height'],
      source: ['src', 'type']
    },
    allowedStyles: {
      '*': {
        'text-align': [/^left$|^right$|^center$|^justify$/],
        'text-indent': [/^[\d.]+(em|px|%)$/],
        'font-size': [/^[\d.]+(em|px|%|pt|rem)$/],
        'font-weight': [/^(normal|bold|[\d]+)$/],
        'font-style': [/^(normal|italic|oblique)$/],
        'color': [/^#[0-9a-fA-F]{3,8}$|^rgb\([\d,\s]+\)$/],
        'background-color': [/^#[0-9a-fA-F]{3,8}$|^rgb\([\d,\s]+\)$/],
        'margin': [/^[\d.]+(em|px|%|pt|auto)?(\s+[\d.]+(em|px|%|pt|auto)?){0,3}$/],
        'margin-left': [/^[\d.]+(em|px|%|pt|auto)$/],
        'margin-right': [/^[\d.]+(em|px|%|pt|auto)$/],
        'margin-top': [/^[\d.]+(em|px|%|pt|auto)$/],
        'margin-bottom': [/^[\d.]+(em|px|%|pt|auto)$/],
        'padding': [/^[\d.]+(em|px|%|pt)?(\s+[\d.]+(em|px|%|pt)?){0,3}$/],
        'text-decoration': [/^(none|underline|line-through)$/],
        'border': [/^[\w\s#(),.-]+$/],
        'float': [/^(left|right|none)$/],
        'width': [/^[\d.]+(%|px|em|rem|auto)$/],
        'height': [/^[\d.]+(%|px|em|rem|auto)$/],
        'line-height': [/^[\d.]+$/]
      }
    },
    allowedSchemes: ['http', 'https', 'data', 'mailto', 'epub', 'mobi', 'fb2', 'kf8'],
    allowedSchemesByTag: { img: ['http', 'https', 'data'], a: ['http', 'https', 'data', 'mailto', 'epub', 'mobi', 'fb2', 'kf8'] },
    transformTags: {
      a: (tagName, attribs) => {
        const href = String(attribs.href || '');
        if (/^https?:/i.test(href)) {
          return { tagName: 'a', attribs: { ...attribs, target: '_blank', rel: 'noopener noreferrer' } };
        }
        return { tagName: 'a', attribs: { ...attribs, class: `${attribs.class || ''} internal-link`.trim() } };
      }
    }
  });
}

export function normalizeCss(cssText, bookId) {
  const assetsUrl = `/api/books/${bookId}/assets/`;
  return String(cssText || '').replace(/url\(\s*(['"]?)([^)'"]+)\1\s*\)/gi, (full, quote, value) => {
    if (/^(https?:|data:|\/api\/)/i.test(value.trim())) return full;
    const base = path.basename(value.trim().replace(/\\/g, '/'));
    return base ? `url(${assetsUrl}${encodeURIComponent(base)})` : full;
  });
}

export function safeFileName(name) {
  return String(name || '').replace(/[<>:"/\\|?*\x00-\x1F]/g, '_').trim();
}
