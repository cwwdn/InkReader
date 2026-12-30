// PDF 解析（浏览器端使用 PDF.js 构建，提取元数据 / 书签目录 / 前 400 页文本索引）
import * as pdfjsLib from '/vendor/pdfjs/pdf.mjs';
import { normalizeMetadata } from '../util.js';

pdfjsLib.GlobalWorkerOptions.workerSrc = '/vendor/pdfjs/pdf.worker.min.mjs';

export async function parsePdf(fileName, bytes) {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let doc;
  try {
    doc = await pdfjsLib.getDocument({
      data: u8,
      useSystemFonts: true,
      standardFontDataUrl: '/vendor/pdfjs-fonts/',
      cMapUrl: '/vendor/pdfjs-cmaps/',
      cMapPacked: true,
      wasmUrl: '/vendor/pdfjs-wasm/',
      isEvalSupported: false
    }).promise;
  } catch (err) {
    if (err && err.name === 'PasswordException') throw new Error('该 PDF 已加密，安卓版暂不支持带密码的 PDF');
    throw new Error(`PDF 解析失败：${err?.message || '文件可能已损坏'}`);
  }

  let info = {};
  try { info = (await doc.getMetadata())?.info || {}; } catch { /* ignore */ }
  const baseName = String(fileName || '').replace(/\.[^.]+$/, '') || '未命名文档';
  const meta = normalizeMetadata({
    title: info.Title,
    author: info.Author,
    description: info.Subject,
    publisher: info.Creator,
    language: info.Language,
    published: info.CreationDate
  }, baseName);

  // 解析 PDF 书签目录
  const chapters = [];
  try {
    const outline = await doc.getOutline();
    const walk = async (items, level = 0) => {
      for (const item of items || []) {
        let pageIndex = 0;
        try {
          const dest = typeof item.dest === 'string' ? await doc.getDestination(item.dest) : item.dest;
          if (Array.isArray(dest) && dest[0]) pageIndex = await doc.getPageIndex(dest[0]);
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

  // 文本索引（限制前 400 页，避免手机导入过慢）
  const pageTexts = [];
  const numPages = doc.numPages;
  const maxSearchPages = Math.min(numPages, 400);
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
  try { await doc.destroy?.(); } catch { /* ignore */ }

  return {
    type: 'pdf',
    meta,
    chapters,
    spineCount: numPages,
    pageCount: numPages,
    pageTexts,
    assets: [],
    coverFile: null
  };
}
