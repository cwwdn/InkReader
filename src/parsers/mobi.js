import { initMobiFile, initKf8File } from '@lingo-reader/mobi-parser';
import { adaptLingoParser } from './base.js';

export async function parseMobi(filePath, ctx) {
  // .azw3 为 KF8 格式，必须使用 KF8 解析器以获得分章与目录
  const isKf8 = /\.azw3$/i.test(filePath);
  let parser = isKf8
    ? await initKf8File(filePath, ctx.assetsDir)
    : await initMobiFile(filePath, ctx.assetsDir);

  // 部分 .azw 文件实际是 KF8 容器，自动降级重试
  if (!isKf8 && (parser.getSpine()?.length || 0) <= 1) {
    try {
      const kf8 = await initKf8File(filePath, ctx.assetsDir);
      if ((kf8.getSpine()?.length || 0) > 1) {
        parser.destroy?.();
        parser = kf8;
      } else {
        kf8.destroy?.();
      }
    } catch { /* 保持 MOBI 解析结果 */ }
  }

  return adaptLingoParser({ parser, ...ctx });
}
