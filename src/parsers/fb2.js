import fs from 'node:fs';
import path from 'node:path';
import AdmZip from 'adm-zip';
import { initFb2File } from '@lingo-reader/fb2-parser';
import { adaptLingoParser } from './base.js';

export async function parseFb2(filePath, ctx) {
  let target = filePath;
  if (filePath.toLowerCase().endsWith('.zip')) {
    const zip = new AdmZip(filePath);
    const entry = zip.getEntries().find(e => /\.fb2$/i.test(e.entryName));
    if (!entry) throw new Error('FB2 压缩包中没有找到 .fb2 文件');
    target = path.join(ctx.assetsDir, '_extracted.fb2');
    fs.writeFileSync(target, entry.getData());
  }
  const parser = await initFb2File(target, ctx.assetsDir);
  return adaptLingoParser({ parser, ...ctx });
}
