// 冒烟测试用静态服务：预览 www + 提供 /__samples/<文件名>（来自仓库 samples/）
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createStaticServer } from '../scripts/serve-www.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SAMPLES = [path.resolve(HERE, 'fixtures'), path.resolve(HERE, '..', '..', 'samples')];
const port = Number(process.argv[2] || process.env.TEST_PORT || 3322);
const davStore = new Map();

const server = createStaticServer({
  extra: async (req, res, url) => {
    // 测试用内存 WebDAV：/__dav/* 匿名可读写；/__dav-auth/* 要求 Basic user:pass
    if (url.pathname.startsWith('/__dav/') || url.pathname.startsWith('/__dav-auth/')) {
      const auth = req.headers.authorization || '';
      if (url.pathname.startsWith('/__dav-auth/') && auth !== 'Basic ' + Buffer.from('user:pass').toString('base64')) {
        res.writeHead(401, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('unauthorized');
        return true;
      }
      const key = url.pathname;
      if (req.method === 'PUT') {
        const chunks = [];
        for await (const c of req) chunks.push(c);
        davStore.set(key, Buffer.concat(chunks));
        res.writeHead(201);
        res.end();
        return true;
      }
      if (req.method === 'GET') {
        const buf = davStore.get(key);
        if (!buf) { res.writeHead(404); res.end('not found'); return true; }
        res.writeHead(200, { 'Content-Type': 'application/zip', 'Content-Length': buf.length, 'Cache-Control': 'no-store', 'Pragma': 'no-cache' });
        res.end(buf);
        return true;
      }
      res.writeHead(405);
      res.end();
      return true;
    }
    // 测试用更新清单：/__update/<version>
    if (url.pathname.startsWith('/__update/')) {
      const version = decodeURIComponent(url.pathname.slice('/__update/'.length));
      const body = JSON.stringify({ version, url: 'https://example.com/inkreader-' + version + '.apk', notes: '测试更新说明' });
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(body) });
      res.end(body);
      return true;
    }
    if (!url.pathname.startsWith('/__samples/') && url.pathname !== '/__sample') return false;
    const name = url.pathname === '/__sample' ? path.basename(url.searchParams.get('name') || '') : path.basename(decodeURIComponent(url.pathname.slice('/__samples/'.length)));
    const file = SAMPLES.map(d => path.join(d, name)).find(f => fs.existsSync(f));
    if (!file) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('sample not found');
      return true;
    }
    res.writeHead(200, {
      'Content-Type': 'application/octet-stream',
      'Content-Length': fs.statSync(file).size,
      'Cache-Control': 'no-store'
    });
    fs.createReadStream(file).pipe(res);
    return true;
  }
});

server.listen(port, '127.0.0.1', () => {
  console.log(`[test-server] http://127.0.0.1:${port}/ samples=${SAMPLES.join(', ')}`);
});
