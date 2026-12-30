import path from 'node:path';
import { parseEpub } from './epub.js';
import { parseMobi } from './mobi.js';
import { parseFb2 } from './fb2.js';
import { parseText } from './txt.js';
import { parseHtml } from './html.js';
import { parsePdf } from './pdf.js';
import { parseComic } from './comic.js';

export const SUPPORTED_EXTENSIONS = [
  '.epub', '.pdf', '.mobi', '.azw', '.azw3',
  '.txt', '.md', '.fb2', '.fb2.zip',
  '.cbz', '.cbr', '.html', '.htm'
];

export function isSupported(fileName) {
  const lower = String(fileName || '').toLowerCase();
  return SUPPORTED_EXTENSIONS.some(ext => lower.endsWith(ext));
}

export async function parseBook(filePath, ctx) {
  const lower = filePath.toLowerCase();
  if (lower.endsWith('.epub')) return parseEpub(filePath, ctx);
  if (lower.endsWith('.mobi') || lower.endsWith('.azw') || lower.endsWith('.azw3')) return parseMobi(filePath, ctx);
  if (lower.endsWith('.fb2') || lower.endsWith('.fb2.zip')) return parseFb2(filePath, ctx);
  if (lower.endsWith('.pdf')) return parsePdf(filePath, ctx);
  if (lower.endsWith('.cbz') || lower.endsWith('.cbr')) return parseComic(filePath, ctx);
  if (lower.endsWith('.txt') || lower.endsWith('.md')) return parseText(filePath, ctx);
  if (lower.endsWith('.html') || lower.endsWith('.htm')) return parseHtml(filePath, ctx);
  throw new Error(`不支持的格式: ${path.extname(filePath)}`);
}
