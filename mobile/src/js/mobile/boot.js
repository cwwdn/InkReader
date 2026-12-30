// 安卓版启动引导：在 app.js 之前接管 fetch（本地 /api/* 全部走 IndexedDB 后端），
// 并注册 Service Worker 负责 <img>/<audio>/worker 等子资源请求。
import { Capacitor, CapacitorHttp } from '/vendor/capacitor-core.js';
import { handleRequest, initBackend } from './backend.js';
import './enhance.js';
import './ui.js';

const nativeFetch = window.fetch.bind(window);
const backendReady = (async () => {
  try {
    await initBackend();
  } catch (err) {
    console.error('[mobile] 初始化本地书库失败', err);
  }
})();
window.__inkBackendReady = backendReady;

function headersToObject(headers) {
  const out = {};
  try {
    new Headers(headers || {}).forEach((value, key) => { out[key] = value; });
  } catch { /* ignore */ }
  return out;
}

// 原生环境（Capacitor）下跨域请求走原生 HTTP，避开 WebView CORS，供查词等第三方接口使用
async function nativeExternalFetch(method, url, init) {
  const headers = headersToObject(init.headers);
  let data;
  const body = init.body;
  if (body !== undefined && body !== null && method !== 'GET' && method !== 'HEAD') {
    if (typeof body === 'string') data = body;
    else if (typeof body.arrayBuffer === 'function') data = body;
    else data = String(body);
  }
  const res = await CapacitorHttp.request({
    method,
    url,
    headers,
    data,
    responseType: 'text'
  });
  const resHeaders = new Headers();
  for (const [k, v] of Object.entries(res.headers || {})) {
    try { resHeaders.set(k, String(Array.isArray(v) ? v.join(', ') : v)); } catch { /* ignore */ }
  }
  const text = typeof res.data === 'string' ? res.data : (res.data == null ? '' : JSON.stringify(res.data));
  try {
    return new Response(text, { status: res.status || 200, statusText: '', headers: resHeaders });
  } catch {
    return new Response(text, { status: 200, headers: resHeaders });
  }
}

window.fetch = async function patchedFetch(input, init) {
  const isRequest = typeof Request !== 'undefined' && input instanceof Request;
  const rawUrl = isRequest ? input.url : String(input);
  const options = init || {};
  const method = String(options.method || (isRequest ? input.method : 'GET')).toUpperCase();
  let url;
  try { url = new URL(rawUrl, location.href); } catch { return nativeFetch(input, init); }

  if (url.origin === location.origin && url.pathname.startsWith('/api/')) {
    await backendReady;
    let body = options.body;
    if (body === undefined && isRequest && method !== 'GET' && method !== 'HEAD') {
      try { body = await input.clone().arrayBuffer(); } catch { body = undefined; }
    }
    return handleRequest(method, url.pathname + url.search, body);
  }

  if (url.origin !== location.origin && Capacitor.isNativePlatform()) {
    return nativeExternalFetch(method, url.href, options);
  }
  return nativeFetch(input, init);
};

if ('serviceWorker' in navigator) {
  window.__inkSWReady = navigator.serviceWorker
    .register('/sw.js', { scope: '/' })
    .then(() => navigator.serviceWorker.ready)
    .catch((err) => {
      console.warn('[mobile] Service Worker 注册失败：', err);
      return null;
    });
} else {
  window.__inkSWReady = Promise.resolve(null);
}

try {
  if (navigator.storage?.persist) navigator.storage.persist().catch(() => {});
} catch { /* ignore */ }
