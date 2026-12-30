// 漫画解析：CBZ（ZIP）与 CBR（RAR，浏览器端使用 node-unrar-js 的 WASM 构建）
import { unzipSync } from '../vendor/fflate.js';
import { normalizeMetadata } from '../util.js';
import { IMAGE_RE, sortNatural, extName, mimeByName, toBlob } from './common.js';

function baseOf(p) {
  const s = String(p || '').replace(/\\/g, '/');
  const i = s.lastIndexOf('/');
  return i >= 0 ? s.slice(i + 1) : s;
}

function isPageEntry(name) {
  return !name.startsWith('__MACOSX') && !baseOf(name).startsWith('.') && IMAGE_RE.test(name);
}

function unrarError(err, fallback = '文件可能已损坏或并非标准 RAR/CBR') {
  const reason = String(err?.reason || err?.message || err || '');
  if (/PASSWORD|ERAR_EREFERENCE/i.test(reason)) {
    return new Error('该 CBR 压缩包已加密，暂不支持带密码的漫画包');
  }
  if (/ERAR_BAD_DATA|ERAR_BAD_ARCHIVE|ERAR_UNKNOWN_FORMAT/i.test(reason)) return new Error(`CBR 解析失败：${fallback}`);
  return new Error(`CBR 解析失败：${err?.message || fallback}`);
}

async function extractCbrEntries(bytes) {
  let createExtractorFromData;
  try {
    ({ createExtractorFromData } = await import('/vendor/unrar.js'));
  } catch {
    throw new Error('CBR 解析组件加载失败');
  }
  let wasmBinary;
  try {
    const wasmResp = await fetch('/vendor/unrar.wasm');
    if (!wasmResp.ok) throw new Error('missing wasm');
    wasmBinary = await wasmResp.arrayBuffer();
  } catch {
    throw new Error('CBR 解析组件缺失（unrar.wasm）');
  }
  const data = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  let extractor;
  try {
    extractor = await createExtractorFromData({ wasmBinary, data });
  } catch (err) {
    throw unrarError(err);
  }
  let names;
  try {
    const list = extractor.getFileList();
    names = [...(list.fileHeaders || [])].map(h => h.name).filter(n => typeof n === 'string' && isPageEntry(n)).sort(sortNatural);
  } catch (err) {
    throw unrarError(err);
  }
  if (!names.length) return [];
  const map = new Map();
  try {
    const extracted = extractor.extract({ files: names });
    for (const file of extracted.files) {
      const name = file?.fileHeader?.name;
      // 浏览器 ESM 构建中 extraction 直接是 Uint8Array（部分版本为 { bytes }）
      const raw = file?.extraction;
      const buf = raw?.bytes || raw;
      if (name && buf && buf.length) map.set(name, buf instanceof Uint8Array ? buf : new Uint8Array(buf));
    }
  } catch (err) {
    throw unrarError(err);
  }
  return names.map(name => ({ name, bytes: map.get(name) })).filter(e => e.bytes && e.bytes.length);
}

function extractZipEntries(bytes) {
  let entries;
  try {
    entries = unzipSync(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes));
  } catch {
    throw new Error('压缩包解析失败：可能文件已损坏或并非标准 ZIP/CBZ');
  }
  const names = Object.keys(entries).filter(n => isPageEntry(n) && entries[n]?.length > 0).sort(sortNatural);
  return names.map(name => ({ name, bytes: entries[name] }));
}

export async function parseComic(fileName, bytes, bookId) {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const isRar = /\.cbr$/i.test(fileName || '');
  let entries = [];
  if (isRar) {
    entries = await extractCbrEntries(u8);
    // 有些 .cbr 实际是 ZIP 改后缀，RAR 解不开时按 ZIP 再试一次
    if (!entries.length) {
      try { entries = extractZipEntries(u8); } catch { /* 保持空结果 */ }
    }
  } else {
    entries = extractZipEntries(u8);
  }
  if (!entries.length) throw new Error('压缩文件中没有找到图片页面');

  const assets = [];
  const pages = [];
  let firstPageName = '';
  entries.forEach((entry, i) => {
    const ext = extName(entry.name) || '.jpg';
    const pageName = `page-${String(i + 1).padStart(4, '0')}${ext.toLowerCase()}`;
    const assetName = `comic/${pageName}`;
    if (!firstPageName) firstPageName = pageName;
    assets.push({ name: assetName, blob: toBlob(entry.bytes, mimeByName(pageName, 'image/jpeg')) });
    pages.push({
      index: i,
      url: `/api/books/${bookId}/assets/comic/${encodeURIComponent(pageName)}`,
      title: baseOf(entry.name)
    });
  });

  const baseName = String(fileName || '').replace(/\.[^.]+$/, '') || '未命名漫画';
  return {
    type: 'comic',
    meta: normalizeMetadata({ title: baseName }, baseName),
    chapters: [{ id: 'c0', index: 0, spineIndex: 0, title: '全本', selector: '', level: 0 }],
    spineCount: pages.length,
    pageCount: pages.length,
    pages,
    assets,
    coverFile: `comic/${firstPageName}`
  };
}

// 兼容旧调用名
export const parseCbz = parseComic;
