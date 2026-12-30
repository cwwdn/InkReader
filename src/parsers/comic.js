import fs from 'node:fs';
import path from 'node:path';
import AdmZip from 'adm-zip';
import { createExtractorFromData } from 'node-unrar-js';
import { ensureDir } from '../utils.js';
import { normalizeMetadata } from './base.js';

const IMAGE_RE = /\.(jpe?g|png|gif|webp|bmp|avif)$/i;

function sortNatural(a, b) {
  return a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });
}

function writePage(assetsDir, index, ext, bytes) {
  const name = `page-${String(index + 1).padStart(4, '0')}${ext.toLowerCase()}`;
  fs.writeFileSync(path.join(assetsDir, name), Buffer.from(bytes));
  return name;
}

export async function parseComic(filePath, ctx) {
  const isRar = /\.cbr$/i.test(filePath);
  const entries = [];

  if (isRar) {
    const data = new Uint8Array(fs.readFileSync(filePath));
    const extractor = await createExtractorFromData({ data });
    const list = extractor.getFileList();
    const names = (list.fileHeaders || [])
      .map(h => h.name)
      .filter(n => !n.startsWith('__MACOSX') && !path.basename(n).startsWith('.') && IMAGE_RE.test(n))
      .sort(sortNatural);
    for (const name of names) {
      try {
        const extracted = extractor.extract({ files: [name] });
        const file = [...extracted.files][0];
        if (file?.extraction?.bytes) entries.push({ name, bytes: file.extraction.bytes });
      } catch { /* 跳过损坏页 */ }
    }
  } else {
    const zip = new AdmZip(filePath);
    const items = zip.getEntries()
      .filter(e => !e.isDirectory && !e.entryName.startsWith('__MACOSX') && !path.basename(e.entryName).startsWith('.') && IMAGE_RE.test(e.entryName))
      .sort((a, b) => sortNatural(a.entryName, b.entryName));
    for (const item of items) {
      try { entries.push({ name: item.entryName, bytes: item.getData() }); }
      catch { /* 跳过损坏页 */ }
    }
  }

  if (!entries.length) throw new Error('压缩文件中没有找到图片页面');

  const comicDir = path.join(ctx.assetsDir, 'comic');
  ensureDir(comicDir);
  const pages = entries.map((entry, i) => {
    const ext = path.extname(entry.name) || '.jpg';
    return writePage(comicDir, i, ext, entry.bytes);
  });

  const baseName = path.basename(ctx.originalName || filePath, path.extname(ctx.originalName || filePath));
  return {
    type: 'comic',
    meta: normalizeMetadata({ title: baseName }, baseName),
    chapters: [{ id: 'c0', index: 0, spineIndex: 0, title: '全本', selector: '', level: 0 }],
    spineCount: pages.length,
    pageCount: pages.length,
    pages: pages.map((name, i) => ({
      index: i,
      url: `/api/books/${ctx.bookId}/assets/comic/${encodeURIComponent(name)}`,
      title: `${path.basename(entries[i].name)}`
    })),
    loadSpineChapter: async () => ({ html: '', css: '' }),
    coverFile: `comic/${pages[0]}`,
    destroy: () => {}
  };
}
