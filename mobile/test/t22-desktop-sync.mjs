// 桌面 Node 服务端集成测试：使用两个独立 dataDir + 内存 WebDAV，
// 验证原文件按哈希上传、缺失设备自动下载导入、删除墓碑与重新导入恢复。
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const { startServer } = await import('file:///' + path.join(ROOT, 'server.js').replaceAll('\\', '/'));
const wait = ms => new Promise(r => setTimeout(r, ms));
const store = new Map();
const dav = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  if (req.method === 'GET') {
    const hit = store.get(url.pathname);
    if (!hit) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'Content-Type': hit.type, 'Content-Length': hit.buf.length }); return res.end(hit.buf);
  }
  if (req.method === 'PUT') {
    const chunks = []; for await (const c of req) chunks.push(c);
    store.set(url.pathname, { buf: Buffer.concat(chunks), type: req.headers['content-type'] || 'application/octet-stream' });
    res.writeHead(201); return res.end();
  }
  res.writeHead(405); res.end();
});
await new Promise(r => dav.listen(0, '127.0.0.1', r));
const davUrl = `http://127.0.0.1:${dav.address().port}/dav`;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ink-sync-'));
const dirA = path.join(tmp, 'a'), dirB = path.join(tmp, 'b');
const src = path.join(tmp, `desktop-sync-${Date.now()}.txt`);
fs.writeFileSync(src, Array.from({ length: 40 }, (_, i) => `桌面端同步回归 ${i + 1}，内容哈希应保持一致。`).join('\n\n'));
const syncUrl = davUrl + '/inkreader-sync.json';
const bookName = path.basename(src);
const checks = [];
const assert = (ok, name, detail) => { checks.push({ name, ok: Boolean(ok) }); if (!ok) throw new Error(`FAIL: ${name} ${JSON.stringify(detail)}`); };
async function api(port, route, method = 'GET', body) {
  const r = await fetch(`http://127.0.0.1:${port}${route}`, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, data: await r.json() };
}
const start = async dir => { const { server, port } = await startServer({ port: 0, dataDir: dir }); return { server, port }; };
const stop = s => new Promise(r => s.server.close(r));
const sync = port => api(port, '/api/backup/webdav-sync', 'POST', { url: davUrl });
const books = async port => (await api(port, '/api/books')).data.books;
let a = await start(dirA);
let imp = await api(a.port, '/api/import/local', 'POST', { paths: [src] });
const idA = imp.data.results[0].book.id;
await api(a.port, `/api/books/${idA}/progress`, 'POST', { progress: 0.42, position: { chapterIndex: 0, spineIndex: 0, scrollRatio: 0.4, page: 3 }, seconds: 20 });
await api(a.port, `/api/books/${idA}/highlights`, 'POST', { chapterIndex: 0, spineIndex: 0, text: '桌面端同步回归', note: '来自桌面A', color: 'yellow', style: 'highlight' });
let r = (await sync(a.port)).data;
assert(r.ok && r.uploaded === 1 && r.matched === 0, '桌面A上传元数据与内容哈希原文件', r);
assert([...store.keys()].some(k => /\/inkreader-files\/[0-9a-f]{64}\.txt$/.test(k)), '远端存在按哈希命名的原文件', [...store.keys()]);
await stop(a);
let b = await start(dirB);
imp = await api(b.port, '/api/import/local', 'POST', { paths: [src] });
const idB = imp.data.results[0].book.id;
r = (await sync(b.port)).data;
let bb = (await api(b.port, `/api/books/${idB}`)).data;
assert(r.ok && r.matched === 1 && Math.abs(bb.progress - 0.42) < 0.001 && bb.highlights.some(h => h.note === '来自桌面A'), '桌面B收到进度与笔记', { r, progress: bb.progress });
const del = await api(b.port, `/api/books/${idB}`, 'DELETE'); r = (await sync(b.port)).data; assert(r.ok && del.data?.ok && (await books(b.port)).length === 0, '桌面B删除并上传墓碑', { del, r, left: await books(b.port) });
await stop(b);
a = await start(dirA); r = (await sync(a.port)).data;
assert(r.ok && r.removed >= 1 && (await books(a.port)).length === 0, '桌面A同步删除墓碑并移除本地书', r);
imp = await api(a.port, '/api/import/local', 'POST', { paths: [src] });
assert(imp.data.results[0]?.book?.id, '桌面A重新导入同内容', imp.data);
r = (await sync(a.port)).data; assert(r.ok && r.uploaded === 1, '桌面A重新导入后清除墓碑并重新上传文件', r);
await stop(a);
b = await start(dirB); r = (await sync(b.port)).data; const after = await books(b.port);
assert(r.ok && r.downloaded === 1 && after.some(x => x.fileName === bookName), '桌面B自动下载原文件、导入并恢复书籍', { r, after });
await stop(b); await new Promise(r => dav.close(r)); fs.rmSync(tmp, { recursive: true, force: true });
console.log(JSON.stringify({ ok: true, checks }, null, 1));
