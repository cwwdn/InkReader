// 移动端体验增强：
// 1) 触屏选区：WebView 里长按选词 / 拖动选区手柄只会触发 selectionchange，补发 onSelection 让划线工具条弹出；
// 2) 原生能力桥接（仅安卓）：系统 TTS 朗读、导出文件保存到“下载/墨阅”、打印 / 另存为 PDF、
//    外部链接用系统浏览器打开、系统文件夹选择（SAF）批量导入、同窗口打开“新窗口”链接。
import { bytesToBase64 } from './util.js';
import { getNative, isNativePlatform, toLocalUrl, nativeSaveBytesToDownloads } from './native.js';
import { installNativeTts } from './tts.js';

/* ---------------- 1) 触屏选区 ---------------- */
function isTouchDevice() {
  try {
    return (window.matchMedia && window.matchMedia('(hover: none), (pointer: coarse)').matches)
      || /Android/i.test(navigator.userAgent || '');
  } catch { return false; }
}

if (isTouchDevice()) {
  let timer = null;
  const trigger = () => {
    const r = window.inkReader;
    if (!r || typeof r.onSelection !== 'function' || r.type !== 'reflowable') return;
    try {
      r.onSelection({ target: document });
    } catch (err) { /* ignore */ }
  };
  const schedule = (ms) => {
    clearTimeout(timer);
    timer = setTimeout(trigger, ms);
  };
  document.addEventListener('selectionchange', () => schedule(220));
  document.addEventListener('touchend', () => schedule(160), { passive: true });
}

/* ---------------- 2) 原生能力桥接 ---------------- */
function toast(msg, isError = false) {
  try {
    if (typeof window.__inkToast === 'function') { window.__inkToast(msg, isError); return; }
  } catch { /* ignore */ }
  console.log('[ink]', msg);
}

async function blobUrlToBytes(blobUrl) {
  const blob = await fetch(blobUrl).then((r) => r.blob());
  return { blob, bytes: new Uint8Array(await blob.arrayBuffer()) };
}

function setupNative() {
  const native = getNative();
  if (!native) return;

  document.documentElement.classList.add('ink-native');
  installNativeTts();

  /* 1) 打印 / 导出 PDF：替换桌面版 iframe 打印（WebView 不支持 iframe 打印） */
  window.__inkNativePrint = (html, jobName = '墨阅笔记') => {
    try {
      native.printHtml({ html: String(html || ''), jobName }).catch((err) => {
        toast(`打印失败：${err?.message || err}`, true);
      });
    } catch (err) {
      toast(`打印失败：${err?.message || err}`, true);
    }
  };

  /* 2) 拦截 blob: 下载（书库备份 ZIP、笔记 Markdown / Word），保存到系统“下载/墨阅”
     注意：前端导出用的是“离屏 <a download> + a.click()”，不会冒泡到 document，因此同时改写原型上的 click。 */
  const saveBlobDownload = (anchor) => {
    const href = anchor.getAttribute('href') || anchor.href || '';
    if (!/^blob:/i.test(href)) return false;
    const name = anchor.getAttribute('download') || anchor.download || 'inkreader.bin';
    toast(`正在保存 ${name} …`);
    (async () => {
      try {
        const { blob, bytes } = await blobUrlToBytes(href);
        const res = await nativeSaveBytesToDownloads(name, blob.type || 'application/octet-stream', bytes);
        toast(`已保存到 ${res?.path || '下载目录'}`);
      } catch (err) {
        toast(`保存失败：${err?.message || err}`, true);
      }
    })();
    return true;
  };
  document.addEventListener('click', (e) => {
    const anchor = e.target && e.target.closest ? e.target.closest('a[download]') : null;
    if (!anchor) return;
    if (saveBlobDownload(anchor)) {
      e.preventDefault();
      e.stopPropagation();
    }
  }, true);
  try {
    const origAnchorClick = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = function inkAnchorClick() {
      if (this.hasAttribute && this.hasAttribute('download') && saveBlobDownload(this)) return;
      return origAnchorClick.apply(this, arguments);
    };
  } catch { /* ignore */ }

  /* 3) 外部链接用系统浏览器打开；同源“新窗口”链接改为当前窗口打开 */
  document.addEventListener('click', (e) => {
    const anchor = e.target && e.target.closest ? e.target.closest('a[href]') : null;
    if (!anchor) return;
    const href = anchor.getAttribute('href') || '';
    if (!/^https?:\/\//i.test(href)) return;
    let url;
    try { url = new URL(href, location.href); } catch { return; }
    if (url.origin === location.origin) return;
    e.preventDefault();
    e.stopPropagation();
    native.openExternal({ url: url.href }).catch((err) => toast(`无法打开链接：${err?.message || err}`, true));
  }, true);

  try {
    const origOpen = window.open.bind(window);
    window.open = function inkOpen(url, target, features) {
      try {
        const u = new URL(String(url || ''), location.href);
        if (u.origin === location.origin) {
          // 安卓单窗口：在同一个 WebView 中打开（不影响原页面状态，直接跳转）
          location.href = u.href;
          return window;
        }
        native.openExternal({ url: u.href }).catch(() => {});
        return null;
      } catch {
        return origOpen(url, target, features);
      }
    };
  } catch { /* ignore */ }

  /* 4) 导入弹窗：把“本机目录”路径输入替换为系统文件夹选择器（SAF） */
  const setupFolderImport = () => {
    const btn = document.getElementById('dirImportBtn');
    if (!btn) return;
    const input = document.getElementById('dirPathInput');
    if (input) {
      input.hidden = true;
      input.style.display = 'none';
    }
    const label = document.querySelector('.dir-import label');
    if (label) label.textContent = '或从手机文件夹批量导入（支持子目录）';
    btn.textContent = '选择文件夹…';
    btn.onclick = async () => {
      if (btn.disabled) return;
      const oldText = btn.textContent;
      btn.disabled = true;
      btn.textContent = '选择中…';
      try {
        const res = await native.pickFolder({});
        if (!res || res.canceled) return;
        const list = Array.isArray(res.files) ? res.files : [];
        if (!list.length) {
          toast('所选文件夹中没有找到支持的电子书', true);
          return;
        }
        const queue = window.__inkImportQueue;
        if (!queue || typeof window.__inkImportFiles !== 'function') {
          toast('导入模块尚未就绪，请重试', true);
          return;
        }
        if (queue.active) { toast('正在导入中，请稍候', true); return; }
        // 流式逐本：一次只读一个文件、只上传一本，避免把整个文件夹压进内存
        queue.begin(list.length);
        const okExt = /\.(epub|pdf|mobi|azw|azw3|txt|md|fb2|zip|cbz|cbr|html|htm)$/i;
        for (const f of list) {
          if (queue.canceled) break;
          if (!okExt.test(f.name || '')) { queue.fail(f.name, '不支持的格式'); continue; }
          try {
            const resp = await fetch(toLocalUrl(f.uri));
            if (!resp.ok) { queue.fail(f.name, `读取失败 (${resp.status})`); continue; }
            const blob = await resp.blob();
            await window.__inkImportFiles([new File([blob], f.name, { type: blob.type || '' })], { session: true });
          } catch (err) {
            console.warn('[folder] 读取失败', f.name, err);
            queue.fail(f.name, err?.message || '读取失败');
          }
        }
        await queue.end();
      } catch (err) {
        toast(`选择文件夹失败：${err?.message || err}`, true);
      } finally {
        btn.disabled = false;
        btn.textContent = oldText;
      }
    };
  };

  if (document.readyState === 'complete' || document.readyState === 'interactive') {
    setTimeout(setupFolderImport, 0);
  } else {
    window.addEventListener('DOMContentLoaded', () => setTimeout(setupFolderImport, 0), { once: true });
  }
}

if (isNativePlatform()) {
  setupNative();
}

export { bytesToBase64 };
