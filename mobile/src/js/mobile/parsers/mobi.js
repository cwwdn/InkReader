// MOBI / AZW / AZW3(KF8) 解析（浏览器端，基于 @lingo-reader/mobi-parser 的 browser 构建）
// 解析器会把内嵌图片/CSS 生成为 blob: 临时地址，这里在导入阶段立即转存为 assets 并改写为 /api 地址，
// 避免页面重载后 blob 地址失效（与桌面版 adaptLingoParser + assetsDir 落盘行为等价）。
import { initMobiFile, initKf8File } from '/vendor/mobi-parser.js';
import { normalizeMetadata } from '../util.js';
import { sanitizeChapterHtml, sanitizeCssText } from '../sanitize.js';
import { IMAGE_RE, extractTitleFromHtml, imageExtFromBytes, mimeByName, toBlob } from './common.js';

const BLOB_RE = /blob:[^\s"'()<>]+/g;

const MIME_EXT = {
  'image/jpeg': '.jpg', 'image/jpg': '.jpg', 'image/png': '.png', 'image/gif': '.gif',
  'image/svg+xml': '.svg', 'image/bmp': '.bmp', 'image/webp': '.webp', 'image/avif': '.avif',
  'font/ttf': '.ttf', 'font/otf': '.otf', 'font/woff': '.woff', 'font/woff2': '.woff2',
  'application/font-sfnt': '.ttf', 'application/x-font-ttf': '.ttf', 'application/x-font-otf': '.otf',
  'audio/mpeg': '.mp3', 'audio/mp3': '.mp3', 'audio/mp4': '.m4a', 'audio/ogg': '.ogg', 'audio/wav': '.wav',
  'video/mp4': '.mp4', 'video/webm': '.webm', 'text/css': '.css', 'text/javascript': '.js',
  'application/javascript': '.js'
};

function extForBlob(blob, bytes) {
  const t = String(blob?.type || '').toLowerCase().split(';')[0].trim();
  if (MIME_EXT[t]) return MIME_EXT[t];
  const sniffed = imageExtFromBytes(bytes);
  if (sniffed) return sniffed;
  return '.bin';
}

export async function parseMobi(fileName, bytes, bookId) {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const isKf8 = /\.azw3$/i.test(fileName);
  let parser;
  try {
    parser = isKf8 ? await initKf8File(u8, '') : await initMobiFile(u8, '');
    // 部分 .azw / .mobi 实际是 KF8 容器，与桌面版一致自动降级重试
    if (!isKf8 && (parser.getSpine()?.length || 0) <= 1) {
      try {
        const kf8 = await initKf8File(u8, '');
        if ((kf8.getSpine()?.length || 0) > 1) {
          parser.destroy?.();
          parser = kf8;
        } else {
          kf8.destroy?.();
        }
      } catch { /* 保持原解析结果 */ }
    }
  } catch (err) {
    const msg = String(err?.message || err || '');
    if (/compression/i.test(msg)) throw new Error('该 MOBI 使用了不支持的压缩方式，请转换为 EPUB 后导入');
    throw new Error(`MOBI 解析失败：${msg || '文件可能已损坏'}`);
  }

  const spine = parser.getSpine() || [];
  const toc = parser.getToc() || [];
  const spineIndexById = new Map(spine.map((item, i) => [String(item?.id), i]));

  /* ---------- 1) 资源暂存：blob: → assets 存储 ---------- */
  const assets = [];
  const blobAssetMap = new Map();
  let assetSeq = 0;

  async function assetForBlob(blobUrl) {
    if (blobAssetMap.has(blobUrl)) return blobAssetMap.get(blobUrl);
    let blob;
    try {
      const resp = await fetch(blobUrl);
      blob = await resp.blob();
    } catch { return null; }
    if (!blob || !blob.size) return null;
    const buf = new Uint8Array(await blob.arrayBuffer());
    const ext = extForBlob(blob, buf);
    const name = `mobi-${++assetSeq}${ext}`;
    assets.push({ name, blob: toBlob(buf, blob.type || mimeByName(name)) });
    const url = `/api/books/${bookId}/assets/${encodeURIComponent(name)}`;
    blobAssetMap.set(blobUrl, url);
    return url;
  }

  async function rewriteBlobUrls(text) {
    const src = String(text || '');
    const urls = [...new Set(src.match(BLOB_RE) || [])];
    if (!urls.length) return src;
    let out = src;
    for (const u of urls) {
      // 去掉可能黏在地址末尾的标点（CSS / HTML 属性之外的字符）
      const clean = u.replace(/[;,]+$/, '');
      let mapped = await assetForBlob(clean);
      if (mapped) out = out.split(clean).join(mapped);
    }
    return out;
  }

  /* ---------- 2) 目录 → 章节（对齐桌面版 adaptLingoParser） ---------- */
  const chapters = [];
  const seen = new Set();
  const addChapter = (label, href, level = 0) => {
    let spineIndex = -1;
    let selector = '';
    if (href) {
      try {
        const resolved = parser.resolveHref?.(href);
        if (resolved && spineIndexById.has(String(resolved.id))) {
          spineIndex = spineIndexById.get(String(resolved.id));
          selector = resolved.selector || '';
        }
      } catch { /* ignore bad href */ }
    }
    if (spineIndex < 0) return false;
    const key = `${spineIndex}|${selector}`;
    if (seen.has(key)) return false;
    seen.add(key);
    const idx = chapters.length;
    chapters.push({
      id: `c${idx}`,
      index: idx,
      spineIndex,
      title: String(label || '').trim(),
      selector,
      level,
      href: spine[spineIndex]?.href || ''
    });
    return true;
  };
  const walk = (items, level = 0) => {
    for (const item of items || []) {
      addChapter(item?.label || item?.title, item?.href, level);
      if (item?.children?.length) walk(item.children, level + 1);
    }
  };
  walk(toc);
  // 未被目录覆盖的 spine 补为独立章节
  spine.forEach((_, i) => {
    if (!chapters.some(c => c.spineIndex === i)) {
      const idx = chapters.length;
      chapters.push({
        id: `c${idx}`, index: idx, spineIndex: i, title: '', selector: '', level: 0,
        href: spine[i]?.href || ''
      });
    }
  });
  chapters.sort((a, b) => a.spineIndex - b.spineIndex || 0);
  chapters.forEach((c, i) => { c.index = i; c.id = `c${i}`; });

  /* ---------- 3) 逐章读取、改写资源、清洗 ---------- */
  const transformUrl = (value, meta) => {
    const v = String(value || '').trim();
    if (!v) return '';
    if (/^(\/api\/|blob:|https?:|data:|mailto:|#)/i.test(v)) return null;
    if (/^(javascript|vbscript):/i.test(v)) return '';
    if (meta.attr === 'href') return null; // 书内链接保留
    return '';
  };

  const loadSpine = async (spineIndex) => {
    const item = spine[spineIndex];
    if (!item) return { html: '', css: '' };
    let res;
    try {
      res = await parser.loadChapter(String(item.id));
    } catch (err) {
      console.warn('[mobi] 章节读取失败', spineIndex, err);
      res = null;
    }
    let rawHtml = typeof res === 'string' ? res : (res?.html || '');
    rawHtml = await rewriteBlobUrls(rawHtml);
    let cssText = '';
    for (const part of (Array.isArray(res?.css) ? res.css : [])) {
      const href = typeof part === 'string' ? part : (part?.href || '');
      if (/^blob:/i.test(href)) {
        try { cssText += (await (await fetch(href)).text()) + '\n'; } catch { /* ignore */ }
      } else if (typeof part?.text === 'string') {
        cssText += part.text + '\n';
      }
    }
    cssText = await rewriteBlobUrls(cssText);
    cssText = sanitizeCssText(cssText, null);
    const html = sanitizeChapterHtml(rawHtml, { transformUrl });
    return { html, css: cssText };
  };

  const contents = [];
  for (let i = 0; i < spine.length; i++) {
    contents.push(await loadSpine(i));
  }
  if (!contents.some(c => c.html && c.html.trim())) {
    throw new Error('MOBI 解析失败：未能读取到正文内容');
  }

  // 空标题章节：正文提取标题；首个 spine 纯图片视为封面；否则「第 N 章」
  for (const ch of chapters) {
    if (ch.title) continue;
    const html = contents[ch.spineIndex]?.html || '';
    const extracted = extractTitleFromHtml(html);
    if (extracted) ch.title = extracted;
    else if (ch.spineIndex === 0 && /<img\b/i.test(html) && html.replace(/<[^>]+>/g, '').trim().length < 5) ch.title = '封面';
    else ch.title = `第 ${ch.spineIndex + 1} 章`;
  }

  /* ---------- 4) 封面 ---------- */
  let coverFile = null;
  try {
    const coverUrl = parser.getCoverImage?.();
    if (typeof coverUrl === 'string' && coverUrl) {
      const blob = await (await fetch(coverUrl)).blob();
      if (blob && blob.size) {
        const buf = new Uint8Array(await blob.arrayBuffer());
        let ext = extForBlob(blob, buf);
        if (!IMAGE_RE.test(ext)) ext = imageExtFromBytes(buf) || '';
        if (ext && IMAGE_RE.test(ext)) {
          const name = `cover${ext.toLowerCase()}`;
          assets.push({ name, blob: toBlob(buf, mimeByName(name)) });
          coverFile = name;
        }
      }
    }
  } catch { /* 封面可选 */ }

  // 图片等资源已转存为 Blob，释放解析器创建的临时 blob 地址
  try { parser.destroy?.(); } catch { /* ignore */ }

  const baseName = String(fileName || '').replace(/\.[^.]+$/, '') || '未命名书籍';
  let meta = {};
  try { meta = normalizeMetadata(parser.getMetadata?.() || {}, baseName); } catch { meta = normalizeMetadata({}, baseName); }
  if (meta.title === '未命名书籍' || !meta.title) meta.title = baseName;

  // 章节资源清洗后可能出现重复章节（同一 spine 多 selector），内容数组按 spineIndex 索引
  return {
    type: 'reflowable',
    meta,
    chapters,
    spineCount: spine.length,
    contents,
    assets,
    coverFile
  };
}
