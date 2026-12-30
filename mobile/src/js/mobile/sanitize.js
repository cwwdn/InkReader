// 浏览器端章节 HTML / CSS 清洗与资源地址重写
// 与桌面版 utils.js 的 normalizeChapterHtml / normalizeCss 规则对齐（白名单一致、脚本与事件属性全部剔除），
// 但使用浏览器 DOMParser 解析 DOM，不依赖 sanitize-html。

const ALLOWED_TAGS = new Set([
  'address', 'article', 'aside', 'footer', 'header', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'hgroup',
  'main', 'nav', 'section', 'blockquote', 'dd', 'div', 'dl', 'dt', 'figcaption', 'figure', 'hr',
  'li', 'menu', 'ol', 'p', 'pre', 'ul', 'a', 'abbr', 'b', 'bdi', 'bdo', 'br', 'cite', 'code',
  'data', 'dfn', 'em', 'i', 'kbd', 'mark', 'q', 'rb', 'rp', 'rt', 'rtc', 'ruby', 's', 'samp',
  'small', 'span', 'strong', 'sub', 'sup', 'time', 'u', 'var', 'wbr',
  'img', 'table', 'thead', 'tbody', 'tfoot', 'tr', 'td', 'th', 'caption', 'colgroup', 'col',
  'svg', 'path', 'style', 'strike', 'del', 'ins', 'big', 'center', 'audio', 'video', 'source'
]);

// 这些节点连同内容一起删除；其余未知标签仅去除标签保留文字
const DROP_WITH_CONTENT = new Set([
  'script', 'iframe', 'frame', 'frameset', 'object', 'embed', 'applet', 'form', 'input', 'button',
  'select', 'textarea', 'option', 'meta', 'link', 'base', 'noscript', 'template', 'canvas',
  'head', 'title', 'xml', 'math'
]);

const ALLOWED_ATTRS = {
  '*': new Set(['id', 'class', 'style', 'dir', 'lang', 'title', 'align', 'valign', 'colspan', 'rowspan', 'width', 'height']),
  img: new Set(['src', 'alt', 'width', 'height', 'style', 'class']),
  a: new Set(['href', 'name', 'id', 'target', 'rel']),
  svg: new Set(['viewbox', 'width', 'height', 'xmlns']),
  path: new Set(['d', 'fill', 'stroke', 'stroke-width']),
  audio: new Set(['src', 'controls']),
  video: new Set(['src', 'poster', 'controls', 'width', 'height']),
  source: new Set(['src', 'type'])
};

const STYLE_RULES = {
  'text-align': /^(left|right|center|justify)$/,
  'text-indent': /^[\d.]+(em|px|%)$/,
  'font-size': /^[\d.]+(em|px|%|pt|rem)$/,
  'font-weight': /^(normal|bold|[\d]+)$/,
  'font-style': /^(normal|italic|oblique)$/,
  'color': /^#[0-9a-fA-F]{3,8}$|^rgb\([\d,\s]+\)$/,
  'background-color': /^#[0-9a-fA-F]{3,8}$|^rgb\([\d,\s]+\)$/,
  'margin': /^[\d.]+(em|px|%|pt|auto)?(\s+[\d.]+(em|px|%|pt|auto)?){0,3}$/,
  'margin-left': /^[\d.]+(em|px|%|pt|auto)$/,
  'margin-right': /^[\d.]+(em|px|%|pt|auto)$/,
  'margin-top': /^[\d.]+(em|px|%|pt|auto)$/,
  'margin-bottom': /^[\d.]+(em|px|%|pt|auto)$/,
  'padding': /^[\d.]+(em|px|%|pt)?(\s+[\d.]+(em|px|%|pt)?){0,3}$/,
  'text-decoration': /^(none|underline|line-through)$/,
  'border': /^[\w\s#(),.-]+$/,
  'float': /^(left|right|none)$/,
  'width': /^[\d.]+(%|px|em|rem|auto)$/,
  'height': /^[\d.]+(%|px|em|rem|auto)$/,
  'line-height': /^[\d.]+$/
};

function sanitizeStyle(styleText) {
  const out = [];
  for (const part of String(styleText || '').split(';')) {
    const idx = part.indexOf(':');
    if (idx <= 0) continue;
    const prop = part.slice(0, idx).trim().toLowerCase();
    const value = part.slice(idx + 1).trim();
    const re = STYLE_RULES[prop];
    if (!re) continue;
    if (value.includes('expression') || /url\s*\(/i.test(value)) continue;
    if (!re.test(value)) continue;
    out.push(`${prop}: ${value}`);
  }
  return out.join('; ');
}

/**
 * 清洗章节 HTML。
 * @param {string} html 原始 HTML（通常为 <body> 内部片段）
 * @param {object} opts
 *   transformUrl(value, {attr, tag}) → string | null
 *      返回替换后的 URL；返回 null 表示移除该属性（href 会保留为内部链接）
 */
export function sanitizeChapterHtml(html, opts = {}) {
  const transformUrl = typeof opts.transformUrl === 'function' ? opts.transformUrl : null;
  const doc = new DOMParser().parseFromString(`<!DOCTYPE html><html><body>${String(html || '')}</body></html>`, 'text/html');
  const body = doc.body;
  if (!body) return '';

  // 先处理 <style>（内容含 CSS，需按 CSS 规则清洗）
  for (const styleEl of Array.from(body.querySelectorAll('style'))) {
    const clean = sanitizeCssText(styleEl.textContent || '', opts.transformCssUrl || null);
    if (opts.dropStyleTags) styleEl.remove();
    else styleEl.textContent = clean;
  }

  const walk = (parent) => {
    for (const node of Array.from(parent.childNodes)) {
      if (node.nodeType === Node.COMMENT_NODE) { node.remove(); continue; }
      if (node.nodeType !== Node.ELEMENT_NODE) continue;
      const tag = node.tagName.toLowerCase();
      if (DROP_WITH_CONTENT.has(tag)) { node.remove(); continue; }
      if (!ALLOWED_TAGS.has(tag)) {
        // 未知但无害的标签：保留子内容
        walk(node);
        while (node.firstChild) parent.insertBefore(node.firstChild, node);
        node.remove();
        continue;
      }
      // 属性过滤
      for (const attr of Array.from(node.attributes)) {
        const name = attr.name.toLowerCase();
        const allowed = (ALLOWED_ATTRS[tag] && ALLOWED_ATTRS[tag].has(name)) || ALLOWED_ATTRS['*'].has(name);
        if (!allowed) { node.removeAttribute(attr.name); continue; }
        if (name === 'style') {
          const clean = sanitizeStyle(attr.value);
          if (clean) node.setAttribute('style', clean); else node.removeAttribute('style');
          continue;
        }
        if (name === 'src' || name === 'href' || name === 'poster') {
          const val = attr.value.trim();
          const isHref = name === 'href';
          const mapped = transformUrl ? transformUrl(val, { attr: name, tag }) : null;
          if (mapped !== null && mapped !== undefined) {
            if (mapped === '') node.removeAttribute(attr.name);
            else node.setAttribute(attr.name, mapped);
            continue;
          }
          // 已重写的站内资源地址 / 外部链接 / 锚点 / 数据地址
          if (/^(\/api\/|blob:)/i.test(val)) continue;
          if (/^(https?:|mailto:|#)/i.test(val)) {
            if (isHref && /^https?:/i.test(val)) {
              node.setAttribute('target', '_blank');
              node.setAttribute('rel', 'noopener noreferrer');
            }
            continue;
          }
          if (/^data:/i.test(val)) {
            if (tag === 'img') continue;
            node.removeAttribute(attr.name);
            continue;
          }
          if (/^(javascript|vbscript):/i.test(val)) { node.removeAttribute(attr.name); continue; }
          if (isHref) {
            // 书内相对链接：保留，阅读器统一拦截
            continue;
          }
          // 其它未解析到的相对资源地址：移除
          node.removeAttribute(attr.name);
          continue;
        }
      }
      if (tag === 'a') {
        const href = node.getAttribute('href') || '';
        if (/^https?:/i.test(href)) {
          node.setAttribute('target', '_blank');
          node.setAttribute('rel', 'noopener noreferrer');
        } else if (!/(^| )internal-link( |$)/.test(node.getAttribute('class') || '')) {
          node.setAttribute('class', `${node.getAttribute('class') || ''} internal-link`.trim());
        }
      }
      walk(node);
    }
  };
  walk(body);
  return body.innerHTML;
}

/** 清洗 CSS 文本：去 @import / expression 等，并重写 url() */
export function sanitizeCssText(cssText, transformUrl) {
  let out = String(cssText || '');
  out = out.replace(/@import\s+[^;]+;?/gi, '');
  out = out.replace(/expression\s*\(/gi, '(');
  out = out.replace(/behavior\s*:[^;]+;?/gi, '');
  out = out.replace(/url\(\s*(['"]?)([^)'"]+)\1\s*\)/gi, (full, quote, value) => {
    const v = value.trim();
    if (/^(https?:|data:|blob:)/i.test(v)) return full;
    if (!transformUrl) return full;
    const mapped = transformUrl(v);
    if (!mapped) return full;
    return `url("${mapped}")`;
  });
  return out;
}

export function normalizeCss(cssText, bookId, resolveName) {
  const assetsUrl = `/api/books/${bookId}/assets/`;
  return sanitizeCssText(cssText, (v) => {
    const name = resolveName ? resolveName(v) : null;
    const base = name || basenameOf(v);
    return base ? `${assetsUrl}${encodeURIComponent(base)}` : null;
  });
}

function basenameOf(p) {
  const s = String(p || '').replace(/\\/g, '/').split(/[?#]/)[0];
  const i = s.lastIndexOf('/');
  return i >= 0 ? s.slice(i + 1) : s;
}

/**
 * 通用资源 URL 映射（TXT/HTML 或没有路径上下文的场景）：按文件名扁平化到 assets 目录
 */
export function flattenAssetTransform(bookId) {
  const assetsUrl = `/api/books/${bookId}/assets/`;
  return (value) => {
    const v = String(value || '').trim();
    if (!v) return '';
    if (/^(https?:|data:|mailto:|#)/i.test(v)) return null;
    if (/^(javascript|vbscript):/i.test(v)) return '';
    const base = basenameOf(v);
    if (!base) return '';
    if (/\.(png|jpe?g|gif|webp|svg|bmp|avif|mp3|mp4|m4a|ogg|wav|woff2?|ttf|otf|css)$/i.test(base)) {
      return `${assetsUrl}${encodeURIComponent(base)}`;
    }
    return null;
  };
}
