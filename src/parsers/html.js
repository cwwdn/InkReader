import fs from 'node:fs';
import path from 'node:path';
import { normalizeChapterHtml } from '../utils.js';
import { normalizeMetadata } from './base.js';

export async function parseHtml(filePath, ctx) {
  const raw = fs.readFileSync(filePath, 'utf8');
  const titleMatch = raw.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const authorMatch = raw.match(/<meta[^>]+name=["']author["'][^>]+content=["']([^"']*)["']/i);
  const bodyMatch = raw.match(/<body[^>]*>([\s\S]*?)<\/body>/i);
  const html = normalizeChapterHtml(bodyMatch ? bodyMatch[1] : raw, ctx.bookId, ctx.assetsDir);
  const baseName = path.basename(ctx.originalName || filePath, path.extname(ctx.originalName || filePath));
  return {
    type: 'reflowable',
    meta: normalizeMetadata({
      title: titleMatch ? titleMatch[1].trim() : baseName,
      author: authorMatch ? authorMatch[1].trim() : ''
    }, baseName),
    chapters: [{ id: 'c0', index: 0, spineIndex: 0, title: titleMatch?.[1]?.trim() || baseName, selector: '', level: 0 }],
    spineCount: 1,
    loadSpineChapter: async () => ({ html, css: '' }),
    coverFile: null,
    destroy: () => {}
  };
}
