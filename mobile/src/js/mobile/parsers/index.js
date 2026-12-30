// 安卓版解析器分发
import { parseEpub } from './epub.js';
import { parseMobi } from './mobi.js';
import { parseTxt } from './txt.js';
import { parseHtml } from './html.js';
import { parseFb2 } from './fb2.js';
import { parsePdf } from './pdf.js';
import { parseComic } from './cbz.js';

export const SUPPORTED_EXTENSIONS = [
  '.epub', '.pdf', '.mobi', '.azw', '.azw3',
  '.txt', '.md', '.fb2', '.fb2.zip',
  '.cbz', '.cbr', '.html', '.htm'
];

export function isSupported(fileName) {
  const lower = String(fileName || '').toLowerCase();
  if (lower.endsWith('.fb2.zip')) return true;
  return ['.epub', '.pdf', '.mobi', '.azw', '.azw3', '.txt', '.md', '.fb2', '.cbz', '.cbr', '.html', '.htm']
    .some(ext => lower.endsWith(ext));
}

export async function parseBook(bookId, fileName, bytes) {
  const lower = String(fileName || '').toLowerCase();
  if (lower.endsWith('.epub')) return parseEpub(fileName, bytes, bookId);
  if (lower.endsWith('.mobi') || lower.endsWith('.azw') || lower.endsWith('.azw3')) return parseMobi(fileName, bytes, bookId);
  if (lower.endsWith('.fb2.zip') || lower.endsWith('.fb2')) return parseFb2(fileName, bytes, bookId);
  if (lower.endsWith('.pdf')) return parsePdf(fileName, bytes, bookId);
  if (lower.endsWith('.cbz') || lower.endsWith('.cbr')) return parseComic(fileName, bytes, bookId);
  if (lower.endsWith('.txt') || lower.endsWith('.md')) return parseTxt(fileName, bytes, bookId);
  if (lower.endsWith('.html') || lower.endsWith('.htm')) return parseHtml(fileName, bytes, bookId);
  throw new Error(`不支持的格式：${fileName}`);
}
