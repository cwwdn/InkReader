import { initEpubFile } from '@lingo-reader/epub-parser';
import { adaptLingoParser } from './base.js';

export async function parseEpub(filePath, ctx) {
  const parser = await initEpubFile(filePath, ctx.assetsDir);
  return adaptLingoParser({ parser, ...ctx });
}
