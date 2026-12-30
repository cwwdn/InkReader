import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import { normalizeMetadata } from './base.js';

const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const STANDARD_FONT_DIR = pathToFileURL(path.join(PROJECT_ROOT, 'node_modules', 'pdfjs-dist', 'standard_fonts') + path.sep).href;

export async function parsePdf(filePath, ctx) {
  const data = new Uint8Array(fs.readFileSync(filePath));
  const doc = await pdfjs.getDocument({
    data,
    useSystemFonts: true,
    standardFontDataUrl: STANDARD_FONT_DIR,
    isEvalSupported: false
  }).promise;

  const info = (await doc.getMetadata())?.info || {};
  const meta = normalizeMetadata({
    title: info.Title,
    author: info.Author,
    description: info.Subject,
    publisher: info.Creator,
    language: info.Language,
    published: info.CreationDate
  }, path.basename(ctx.originalName || filePath, path.extname(ctx.originalName || filePath)));

  // 解析 PDF 书签目录
  const chapters = [];
  try {
    const outline = await doc.getOutline();
    const walk = async (items, level = 0) => {
      for (const item of items || []) {
        let pageIndex = 0;
        try {
          const dest = typeof item.dest === 'string' ? await doc.getDestination(item.dest) : item.dest;
          if (Array.isArray(dest) && dest[0]) {
            pageIndex = await doc.getPageIndex(dest[0]);
          }
        } catch { /* ignore invalid destination */ }
        chapters.push({
          id: `c${chapters.length}`,
          index: chapters.length,
          spineIndex: Math.max(0, pageIndex),
          title: String(item.title || `第 ${pageIndex + 1} 页`).trim(),
          selector: '',
          level
        });
        if (item.items?.length) await walk(item.items, level + 1);
      }
    };
    if (outline?.length) await walk(outline);
  } catch { /* outline optional */ }

  if (!chapters.length) {
    chapters.push({ id: 'c0', index: 0, spineIndex: 0, title: '正文', selector: '', level: 0 });
  }

  // 提取文本索引供全文搜索（限制前 400 页，避免导入过慢）
  const pageTexts = [];
  const maxSearchPages = Math.min(doc.numPages, 400);
  for (let p = 1; p <= maxSearchPages; p++) {
    try {
      const page = await doc.getPage(p);
      const content = await page.getTextContent();
      pageTexts.push(content.items.map(x => x.str || '').join(' ').replace(/\s+/g, ' ').trim());
      page.cleanup();
    } catch {
      pageTexts.push('');
    }
  }

  const numPages = doc.numPages;
  try { await doc.destroy?.(); } catch { /* pdfjs 6.x 无需显式销毁 */ }

  return {
    type: 'pdf',
    meta,
    chapters,
    spineCount: numPages,
    pageCount: numPages,
    pageTexts,
    loadSpineChapter: async () => ({ html: '', css: '' }),
    coverFile: null,
    destroy: () => {}
  };
}
