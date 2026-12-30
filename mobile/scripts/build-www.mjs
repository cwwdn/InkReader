// 构建安卓版 www：复制桌面版前端 + 移动端覆盖层 + 浏览器可用的第三方库
// 用法：node scripts/build-www.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build as esbuild } from 'esbuild';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const MOBILE_DIR = path.resolve(HERE, '..');
const ROOT = path.resolve(MOBILE_DIR, '..');
const WWW = path.join(MOBILE_DIR, 'www');

function rmrf(p) { fs.rmSync(p, { recursive: true, force: true }); }
function ensure(p) { fs.mkdirSync(p, { recursive: true }); }
function copyFile(src, dest) {
  ensure(path.dirname(dest));
  fs.copyFileSync(src, dest);
}
function copyDir(src, dest) {
  ensure(dest);
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const from = path.join(src, entry.name);
    const to = path.join(dest, entry.name);
    if (entry.isDirectory()) copyDir(from, to);
    else if (entry.isFile()) fs.copyFileSync(from, to);
  }
}

// 1) 清空 www，复制桌面版前端
rmrf(WWW);
ensure(WWW);
copyDir(path.join(ROOT, 'public'), WWW);

// 2) 覆盖层：移动端脚本 / 样式 / Service Worker
copyDir(path.join(MOBILE_DIR, 'src'), WWW);

// 3) 第三方库（浏览器可直接加载的 ESM / UMD 版本）
const NM = path.join(ROOT, 'node_modules');

// PDF.js 浏览器构建 + 资源
// 使用 legacy 构建：Android WebView 版本较旧，缺少新版 pdf.js 依赖的 URL.parse 等 API。
const pdfBuild = path.join(NM, 'pdfjs-dist', 'legacy', 'build');
for (const name of ['pdf.mjs', 'pdf.worker.min.mjs']) {
  copyFile(path.join(pdfBuild, name), path.join(WWW, 'vendor', 'pdfjs', name));
}
copyDir(path.join(NM, 'pdfjs-dist', 'cmaps'), path.join(WWW, 'vendor', 'pdfjs-cmaps'));
copyDir(path.join(NM, 'pdfjs-dist', 'standard_fonts'), path.join(WWW, 'vendor', 'pdfjs-fonts'));
if (fs.existsSync(path.join(NM, 'pdfjs-dist', 'wasm'))) {
  copyDir(path.join(NM, 'pdfjs-dist', 'wasm'), path.join(WWW, 'vendor', 'pdfjs-wasm'));
}

// fflate 浏览器 ESM（zip 解压）
copyFile(path.join(NM, 'fflate', 'esm', 'browser.js'), path.join(WWW, 'js', 'mobile', 'vendor', 'fflate.js'));

// markdown-it 浏览器 UMD（markdown 转 HTML）
copyFile(path.join(NM, 'markdown-it', 'dist', 'markdown-it.min.js'), path.join(WWW, 'vendor', 'markdown-it.min.js'));

// Capacitor Core 浏览器 ESM（原生 HTTP / 平台检测；无打包器直接以模块加载）
copyFile(path.join(MOBILE_DIR, 'node_modules', '@capacitor', 'core', 'dist', 'index.js'), path.join(WWW, 'vendor', 'capacitor-core.js'));

// 词典模块（纯 fetch + 自定义 HTML 解析，可直接在浏览器运行）
copyFile(path.join(ROOT, 'src', 'dict.js'), path.join(WWW, 'js', 'mobile', 'dict.js'));

// MOBI / AZW3 解析器与 CBR(unrar) 解析器：用 esbuild 打包成浏览器 ESM
await esbuild({
  entryPoints: [path.join(NM, '@lingo-reader', 'mobi-parser', 'dist', 'index.browser.mjs')],
  bundle: true, format: 'esm', platform: 'browser', minify: true, logLevel: 'warning',
  outfile: path.join(WWW, 'vendor', 'mobi-parser.js')
});
await esbuild({
  entryPoints: [path.join(NM, 'node-unrar-js', 'esm', 'index.esm.js')],
  bundle: true, format: 'esm', platform: 'browser', minify: true, logLevel: 'warning',
  outfile: path.join(WWW, 'vendor', 'unrar.js')
});
copyFile(path.join(NM, 'node-unrar-js', 'dist', 'js', 'unrar.wasm'), path.join(WWW, 'vendor', 'unrar.wasm'));

// 4) 注入移动端样式与引导脚本到 index.html
const indexFile = path.join(WWW, 'index.html');
let html = fs.readFileSync(indexFile, 'utf8');
// 适配异形屏 / 沉浸式状态栏
html = html.replace('content="width=device-width, initial-scale=1.0"', 'content="width=device-width, initial-scale=1.0, viewport-fit=cover"');

function injectOnce(marker, snippet, before) {
  if (html.includes(marker)) return;
  if (!html.includes(before)) throw new Error(`index.html 注入点未找到：${before}`);
  html = html.replace(before, `${snippet}\n  ${before}`);
}

injectOnce('href="/css/mobile.css"', '  <link rel="stylesheet" href="/css/mobile.css" />', '</head>');
injectOnce('/vendor/markdown-it.min.js', '  <script src="/vendor/markdown-it.min.js"></script>\n  <script type="module" src="/js/mobile/boot.js"></script>', '<script type="module" src="/js/app.js"></script>');
fs.writeFileSync(indexFile, html, 'utf8');

// 5) 统计体积
function dirSize(dir) {
  let total = 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) total += dirSize(full);
    else total += fs.statSync(full).size;
  }
  return total;
}
console.log(`[build-www] 已生成 ${path.relative(ROOT, WWW)}（${(dirSize(WWW) / 1024 / 1024).toFixed(1)} MB）`);
