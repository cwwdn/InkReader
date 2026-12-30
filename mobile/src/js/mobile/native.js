// 原生能力访问封装：浏览器预览时返回 null，安卓 WebView 中通过已注册的 InkNative 插件调用原生能力
import { Capacitor, registerPlugin } from '/vendor/capacitor-core.js';
import { bytesToBase64, base64ToBytes } from './util.js';

export function isNativePlatform() {
  try { return Capacitor.isNativePlatform(); } catch { return false; }
}

let plugin = null;
export function getNative() {
  if (!isNativePlatform()) return null;
  if (!plugin) {
    try { plugin = registerPlugin('InkNative'); } catch { plugin = null; }
  }
  return plugin;
}

/** 将本地文件路径 / content:// URI 转换为 WebView 可访问的同源地址（Capacitor 内置映射） */
export function toLocalUrl(pathOrUri) {
  try { return Capacitor.convertFileSrc(pathOrUri); } catch { return pathOrUri; }
}

/* ---------------- 大文件分块传输（避免单次跨桥数据过大） ---------------- */
const CHUNK_RAW = 512 * 1024;

export async function nativeWriteTemp(name, bytes) {
  const native = getNative();
  if (!native) throw new Error('原生能力不可用');
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (!u8.length) {
    await native.writeFileChunk({ name, base64: '', first: true });
    return;
  }
  let first = true;
  for (let off = 0; off < u8.length; off += CHUNK_RAW) {
    const part = u8.subarray(off, Math.min(u8.length, off + CHUNK_RAW));
    await native.writeFileChunk({ name, base64: bytesToBase64(part), first });
    first = false;
  }
}

export async function nativeReadTemp(name) {
  const native = getNative();
  if (!native) throw new Error('原生能力不可用');
  const first = await native.readFileChunk({ name, offset: 0, length: CHUNK_RAW });
  const total = Number(first?.total) || 0;
  const parts = [base64ToBytes(first?.base64 || '')];
  let off = parts[0].length;
  while (off < total) {
    const r = await native.readFileChunk({ name, offset: off, length: CHUNK_RAW });
    const part = base64ToBytes(r?.base64 || '');
    if (!part.length) break;
    parts.push(part);
    off += part.length;
  }
  const out = new Uint8Array(off);
  let pos = 0;
  for (const p of parts) { out.set(p, pos); pos += p.length; }
  return out;
}

export async function nativeDeleteTemp(name) {
  const native = getNative();
  if (!native) return;
  try { await native.deleteTempFile({ name }); } catch { /* ignore */ }
}

/** 把内存中的字节保存到系统“下载/墨阅”目录，返回可读路径 */
export async function nativeSaveBytesToDownloads(name, mime, bytes) {
  const native = getNative();
  if (!native) throw new Error('原生能力不可用');
  const tempName = `save-${Date.now()}.tmp`;
  try {
    await nativeWriteTemp(tempName, bytes);
    return await native.saveTempFile({ name: tempName, targetName: name, mime: mime || 'application/octet-stream' });
  } finally {
    await nativeDeleteTemp(tempName);
  }
}

/** 正文选区期间关闭 Android WebView 自带的浮动复制/翻译菜单，保留自绘工具条。 */
export async function setSelectionMenuSuppressed(suppressed) {
  const native = getNative();
  try { await native?.setSelectionMenuSuppressed?.({ suppressed: !!suppressed }); } catch { /* 旧版原生壳保持兼容 */ }
}

/** 调用内置中文离线模型识别当前页面图像，返回完整文本与逐行坐标。 */
export async function nativeRecognizeText(imageBase64) {
  const native = getNative();
  if (!native?.recognizeText) throw new Error('当前安装包未接入离线 OCR');
  return native.recognizeText({ imageBase64 });
}
