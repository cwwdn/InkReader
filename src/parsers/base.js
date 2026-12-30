import fs from 'node:fs';
import path from 'node:path';
import { normalizeChapterHtml, normalizeCss } from '../utils.js';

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
  if (typeof value === 'object') {
    return String(value['#text'] || value.text || Object.values(value)[0] || '').trim();
  }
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
    description: description.slice(0, 4000),
    publisher: pickName(meta.publisher),
    language: String(meta.language || '').trim(),
    published: pickDate(meta.published || meta.date),
    subject,
    identifier
  };
}

function extractTitleFromHtml(html) {
  const m = String(html || '').match(/<h[1-3][^>]*>([\s\S]*?)<\/h[1-3]>/i)
    || String(html || '').match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  return m ? m[1].replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim() : '';
}

function isImageFile(file) {
  try {
    const fd = fs.openSync(file, 'r');
    const buf = Buffer.alloc(16);
    fs.readSync(fd, buf, 0, 16, 0);
    fs.closeSync(fd);
    if (buf.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return '.png';
    if (buf[0] === 0xFF && buf[1] === 0xD8 && buf[2] === 0xFF) return '.jpg';
    if (buf.subarray(0, 6).toString('ascii').startsWith('GIF8')) return '.gif';
    if (buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP') return '.webp';
    if (buf.subarray(0, 4).toString('ascii') === '%PDF') return null;
    const head = buf.subarray(0, 120).toString('utf8').trimStart();
    if (head.startsWith('<svg') || head.startsWith('<?xml') && head.includes('<svg')) return '.svg';
  } catch { /* ignore */ }
  return null;
}

/**
 * 将 lingo-reader 系列解析器（epub / mobi / kf8 / fb2）适配为统一接口
 */
export async function adaptLingoParser({ parser, bookId, assetsDir, fallbackTitle }) {
  const spine = parser.getSpine() || [];
  const toc = parser.getToc() || [];
  const spineIndexById = new Map(spine.map((item, i) => [item.id, i]));

  const chapters = [];
  const seen = new Set();

  const addChapter = (label, href, level = 0) => {
    let spineIndex = -1;
    let selector = '';
    if (href) {
      try {
        const resolved = parser.resolveHref(href);
        if (resolved && spineIndexById.has(resolved.id)) {
          spineIndex = spineIndexById.get(resolved.id);
          selector = resolved.selector || '';
        }
      } catch { /* ignore bad href */ }
    }
    if (spineIndex < 0) return false;
    const key = `${spineIndex}|${selector}`;
    if (seen.has(key)) return false;
    seen.add(key);
    chapters.push({
      id: `c${chapters.length}`,
      index: chapters.length,
      spineIndex,
      title: String(label || '').trim(),
      selector,
      level,
      href: spine[spineIndex]?.href || ''
    });
    return true;
  };

  const walk = (items, level = 0) => {
    for (const item of items || []) {
      addChapter(item.label || item.title, item.href, level);
      if (item.children?.length) walk(item.children, level + 1);
    }
  };
  walk(toc);

  // 补齐目录中缺失的 spine 章节。纯图片漫画 MOBI 往往没有目录项，必须直接按 spine 建章，
  // 不能调用依赖 href 解析的 addChapter('', '')，否则一本书会变成 0 章而无法打开。
  spine.forEach((item, i) => {
    if (!chapters.some(c => c.spineIndex === i)) {
      chapters.push({
        id: `c${chapters.length}`, index: chapters.length, spineIndex: i,
        title: '', selector: '', level: 0, href: item?.href || ''
      });
    }
  });
  chapters.sort((a, b) => a.spineIndex - b.spineIndex || 0);
  chapters.forEach((c, i) => { c.index = i; c.id = `c${i}`; });

  const loadChapter = async (spineIndex) => {
    const item = spine[spineIndex];
    if (!item) return { html: '', css: '' };
    const result = await parser.loadChapter(item.id);
    const rawHtml = result?.html || '';
    const cssParts = result?.css || [];
    let cssText = '';
    for (const part of cssParts) {
      try {
        if (part?.href && fs.existsSync(part.href)) {
          cssText += fs.readFileSync(part.href, 'utf8') + '\n';
        }
      } catch { /* ignore css read errors */ }
    }
    return {
      html: normalizeChapterHtml(rawHtml, bookId, assetsDir),
      css: normalizeCss(cssText, bookId)
    };
  };

  // 对空标题的章节（例如 FB2 的 toc 无 label），从正文提取标题
  for (const ch of chapters) {
    if (!ch.title) {
      const { html } = await loadChapter(ch.spineIndex);
      ch.title = extractTitleFromHtml(html) || `第 ${ch.spineIndex + 1} 章`;
    }
  }

  const resolveCover = () => {
    const candidates = [];
    try {
      const cover = parser.getCoverImage?.();
      if (typeof cover === 'string' && cover) candidates.push(cover);
    } catch { /* ignore */ }
    // 从 manifest 中推断封面资源名（lingo-reader 将 "/" 替换为 "_" 保存）
    try {
      const manifest = parser.getManifest?.() || {};
      const meta = parser.getMetadata?.() || {};
      const coverId = meta.metas?.cover;
      for (const [id, item] of Object.entries(manifest)) {
        if (item.mediaType?.startsWith('image/') && (id === coverId || /cover/i.test(item.href))) {
          candidates.push(path.resolve(assetsDir, item.href.replace(/\//g, '_')));
        }
      }
    } catch { /* ignore */ }
    if (fs.existsSync(assetsDir)) {
      for (const name of fs.readdirSync(assetsDir)) {
        if (/cover/i.test(name)) candidates.push(path.join(assetsDir, name));
      }
    }
    for (const candidate of candidates) {
      const ext = isImageFile(candidate);
      if (!ext) continue;
      const target = path.join(assetsDir, `cover${ext}`);
      if (path.resolve(candidate) !== path.resolve(target)) fs.copyFileSync(candidate, target);
      return `cover${ext}`;
    }
    return null;
  };

  return {
    type: 'reflowable',
    meta: normalizeMetadata(parser.getMetadata?.(), fallbackTitle),
    chapters,
    spineCount: spine.length,
    loadSpineChapter: loadChapter,
    resolveCover,
    coverFile: null,
    destroy: () => {} // 不清理资源目录，章节图片需长期保留
  };
}
