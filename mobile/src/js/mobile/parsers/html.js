// 单个 HTML 文件解析（从桌面版 src/parsers/html.js 移植）
import { decodeText, normalizeMetadata } from '../util.js';
import { sanitizeChapterHtml, flattenAssetTransform } from '../sanitize.js';

export async function parseHtml(fileName, bytes, bookId) {
  const raw = decodeText(bytes);
  const doc = new DOMParser().parseFromString(raw, 'text/html');
  const title = (doc.querySelector('title')?.textContent || '').replace(/\s+/g, ' ').trim();
  const author = doc.querySelector('meta[name="author" i]')?.getAttribute('content')?.trim() || '';
  const bodyHtml = doc.body ? doc.body.innerHTML : raw;
  const html = sanitizeChapterHtml(bodyHtml, { transformUrl: flattenAssetTransform(bookId) });
  const baseName = String(fileName || '').replace(/\.[^.]+$/, '') || '未命名书籍';
  return {
    type: 'reflowable',
    meta: normalizeMetadata({ title: title || baseName, author }, baseName),
    chapters: [{ id: 'c0', index: 0, spineIndex: 0, title: title || baseName, selector: '', level: 0 }],
    spineCount: 1,
    contents: [{ html, css: '' }],
    assets: [],
    coverFile: null
  };
}
