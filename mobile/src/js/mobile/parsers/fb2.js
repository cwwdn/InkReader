// FB2（FictionBook）解析：浏览器端用 DOMParser 读 XML，把内嵌 base64 图片转为资源
import { unzipSync } from '../vendor/fflate.js';
import { decodeText, normalizeMetadata, safeFileName } from '../util.js';
import { sanitizeChapterHtml } from '../sanitize.js';
import { escapeHtml, imageExtFromBytes, mimeByName, toBlob } from './common.js';

function tagOf(node) {
  return String(node?.localName || node?.nodeName || '').toLowerCase();
}

function childrenByTag(el, name) {
  return Array.from(el?.children || []).filter(c => tagOf(c) === name);
}

function firstChildByTag(el, name) {
  return childrenByTag(el, name)[0] || null;
}

function findAllByTag(el, name) {
  return Array.from(el?.getElementsByTagName('*') || []).filter(n => tagOf(n) === name);
}

function attrHref(el) {
  if (!el) return '';
  for (const attr of Array.from(el.attributes || [])) {
    if (attr.name === 'href' || attr.name.endsWith(':href')) return attr.value;
  }
  return '';
}

function extFromMime(mime) {
  const m = String(mime || '').toLowerCase();
  if (m.includes('jpeg') || m.includes('jpg')) return '.jpg';
  if (m.includes('png')) return '.png';
  if (m.includes('gif')) return '.gif';
  if (m.includes('svg')) return '.svg';
  if (m.includes('webp')) return '.webp';
  if (m.includes('bmp')) return '.bmp';
  return '';
}

function decodeBase64(text) {
  const clean = String(text || '').replace(/\s+/g, '');
  const bin = atob(clean);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function convertNode(node, ctx) {
  if (node.nodeType === 3) return escapeHtml(node.nodeValue || '');
  if (node.nodeType !== 1) return '';
  const tag = tagOf(node);
  const inner = () => Array.from(node.childNodes).map(c => convertNode(c, ctx)).join('');

  switch (tag) {
    case 'title': return `<h2>${inner()}</h2>`;
    case 'subtitle': return `<h3>${inner()}</h3>`;
    case 'p': return `<p>${inner()}</p>`;
    case 'empty-line': return '<br/>';
    case 'emphasis': return `<em>${inner()}</em>`;
    case 'strong': return `<strong>${inner()}</strong>`;
    case 'strikethrough': return `<s>${inner()}</s>`;
    case 'sub': return `<sub>${inner()}</sub>`;
    case 'sup': return `<sup>${inner()}</sup>`;
    case 'code': return `<code>${inner()}</code>`;
    case 'cite': return `<blockquote>${inner()}</blockquote>`;
    case 'epigraph': return `<blockquote class="fb2-epigraph">${inner()}</blockquote>`;
    case 'text-author': return `<div class="fb2-author">${inner()}</div>`;
    case 'date': return `<div class="fb2-date">${inner()}</div>`;
    case 'poem': return `<div class="fb2-poem">${inner()}</div>`;
    case 'stanza': return `<div class="fb2-stanza">${inner()}</div>`;
    case 'v': return `<p>${inner()}</p>`;
    case 'table': return `<table>${inner()}</table>`;
    case 'tr': return `<tr>${inner()}</tr>`;
    case 'td': return `<td>${inner()}</td>`;
    case 'th': return `<th>${inner()}</th>`;
    case 'image': {
      const href = attrHref(node) || '';
      const id = href.startsWith('#') ? href.slice(1) : href;
      const asset = ctx.assetsMap.get(id);
      if (asset) return `<img src="${asset.url}" alt=""/>`;
      return '';
    }
    case 'a': {
      const href = attrHref(node) || '';
      if (/^(https?:|mailto:|#)/i.test(href)) {
        return `<a href="${escapeHtml(href)}">${inner()}</a>`;
      }
      return `<span>${inner()}</span>`;
    }
    case 'binary': return '';
    default: return inner();
  }
}

function sectionOwnContent(section, ctx) {
  return Array.from(section.childNodes)
    .filter(c => !(c.nodeType === 1 && tagOf(c) === 'section'))
    .map(c => convertNode(c, ctx))
    .join('');
}

export async function parseFb2(fileName, bytes, bookId) {
  let data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (/\.zip$/i.test(fileName)) {
    let entries;
    try { entries = unzipSync(data); } catch { throw new Error('FB2 压缩包解析失败'); }
    const name = Object.keys(entries).find(n => /\.fb2$/i.test(n));
    if (!name) throw new Error('FB2 压缩包中没有找到 .fb2 文件');
    data = entries[name];
  }
  const xmlText = decodeText(data).replace(/^\uFEFF/, '');
  const doc = new DOMParser().parseFromString(xmlText, 'application/xml');
  if (doc.querySelector('parsererror') || tagOf(doc.documentElement) !== 'fictionbook') {
    throw new Error('FB2 文件解析失败：不是合法的 FictionBook XML');
  }
  const root = doc.documentElement;

  // 1) 内嵌二进制资源
  const assets = [];
  const assetsMap = new Map();
  for (const bin of childrenByTag(root, 'binary')) {
    const id = bin.getAttribute('id');
    if (!id) continue;
    let raw;
    try { raw = decodeBase64(bin.textContent); } catch { continue; }
    if (!raw.length) continue;
    const declared = bin.getAttribute('content-type') || '';
    const ext = extFromMime(declared) || imageExtFromBytes(raw) || '.bin';
    const name = `fb2_${safeFileName(id).replace(/[^\w.-]/g, '_')}${ext}`;
    const mime = declared || mimeByName(name, 'image/jpeg');
    const blob = toBlob(raw, mime);
    assets.push({ name, blob });
    assetsMap.set(id, { name, url: `/api/books/${bookId}/assets/${encodeURIComponent(name)}` });
  }

  // 2) 元数据
  const desc = firstChildByTag(root, 'description');
  const titleInfo = desc ? firstChildByTag(desc, 'title-info') : null;
  const publishInfo = desc ? firstChildByTag(desc, 'publish-info') : null;
  const docInfo = desc ? firstChildByTag(desc, 'document-info') : null;
  const bookTitle = (titleInfo && firstChildByTag(titleInfo, 'book-title')?.textContent || '').trim();
  const authors = (titleInfo ? childrenByTag(titleInfo, 'author') : []).map((a) => {
    const nick = (firstChildByTag(a, 'nickname')?.textContent || '').trim();
    const names = ['first-name', 'middle-name', 'last-name']
      .map(t => (firstChildByTag(a, t)?.textContent || '').trim()).filter(Boolean).join(' ');
    return names || nick;
  }).filter(Boolean);
  const annotation = (titleInfo && firstChildByTag(titleInfo, 'annotation')?.textContent || '').replace(/\s+/g, ' ').trim();
  const genres = (titleInfo ? childrenByTag(titleInfo, 'genre') : []).map(g => g.textContent.trim()).filter(Boolean);
  const lang = (titleInfo && firstChildByTag(titleInfo, 'lang')?.textContent || '').trim();
  const date = (titleInfo && firstChildByTag(titleInfo, 'date')?.textContent || '').trim();
  const publisher = (publishInfo && firstChildByTag(publishInfo, 'publisher')?.textContent || '').trim();
  const identifier = (docInfo && firstChildByTag(docInfo, 'id')?.textContent || '').trim();
  const baseName = String(fileName || '').replace(/\.[^.]+$/, '') || '未命名书籍';
  const meta = normalizeMetadata({
    title: bookTitle || baseName,
    author: authors.join('、'),
    description: annotation,
    publisher,
    language: lang,
    published: date,
    subject: genres.join('、'),
    identifier
  }, baseName);

  // 3) 封面
  let coverFile = null;
  try {
    const coverImg = titleInfo && firstChildByTag(titleInfo, 'coverpage')
      ? findAllByTag(firstChildByTag(titleInfo, 'coverpage'), 'image')[0]
      : null;
    if (coverImg) {
      const href = attrHref(coverImg);
      const id = href.startsWith('#') ? href.slice(1) : href;
      const asset = assetsMap.get(id);
      if (asset) {
        const ext = (asset.name.match(/\.[a-z0-9]+$/i) || ['.jpg'])[0];
        const coverName = `cover${ext}`;
        const src = assets.find(a => a.name === asset.name);
        if (src) {
          assets.push({ name: coverName, blob: src.blob });
          coverFile = coverName;
        }
      }
    }
  } catch { /* 封面可选 */ }

  // 4) 章节
  const ctx = { assetsMap };
  const bodies = childrenByTag(root, 'body');
  const rawChapters = [];
  const collect = (section, level) => {
    const ownHtml = sectionOwnContent(section, ctx);
    const titleEl = firstChildByTag(section, 'title');
    const title = (titleEl?.textContent || '').replace(/\s+/g, ' ').trim();
    const nested = childrenByTag(section, 'section');
    // 去掉标题后的正文是否为空：只有标题的分卷不单独成章
    const htmlWithoutTitle = ownHtml.replace(/<h2>[\s\S]*?<\/h2>/i, '').trim();
    if (htmlWithoutTitle || !nested.length) {
      rawChapters.push({ title: title || `第 ${rawChapters.length + 1} 章`, html: ownHtml, level });
    }
    for (const sub of nested) collect(sub, level + 1);
  };
  for (const body of bodies) {
    const sections = childrenByTag(body, 'section');
    if (sections.length) {
      for (const sec of sections) collect(sec, 0);
    } else {
      const html = Array.from(body.childNodes).map(c => convertNode(c, ctx)).join('');
      if (html.trim()) rawChapters.push({ title: bookTitle || '正文', html, level: 0 });
    }
  }
  if (!rawChapters.length) rawChapters.push({ title: '正文', html: '<p></p>', level: 0 });

  const chapters = rawChapters.map((rc, i) => ({
    id: `c${i}`,
    index: i,
    spineIndex: i,
    title: rc.title || `第 ${i + 1} 章`,
    selector: '',
    level: rc.level || 0
  }));
  const contents = rawChapters.map(rc => ({
    html: sanitizeChapterHtml(rc.html, {}),
    css: ''
  }));

  return {
    type: 'reflowable',
    meta,
    chapters,
    spineCount: chapters.length,
    contents,
    assets,
    coverFile
  };
}
