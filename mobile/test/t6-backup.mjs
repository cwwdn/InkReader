// 冒烟 6：备份导出/恢复（与桌面版 ZIP 结构互通）、WebDAV 上传/恢复、更新检查、导入错误处理、非原生环境桥接钩子
import { connectPage, setupPage } from './cdp.mjs';

const cdp = await connectPage(9445);
await setupPage(cdp, { url: 'http://127.0.0.1:3322/', width: 390, height: 844 });
await cdp.waitFor('window.__inkBackendReady');
await cdp.evaluate('window.__inkBackendReady');
await cdp.waitFor("document.querySelector('#bookGrid')");

const result = await cdp.evaluate(`(async () => {
  const out = {};
  const jsonOf = async (r) => {
    const text = await r.text();
    try { return JSON.parse(text); } catch { return text; }
  };
  const putSettings = (patch) => fetch('/api/settings', {
    method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(patch)
  }).then(r => r.json());

  /* 1) 准备书库：EPUB / TXT / PDF / CBZ，并加一条笔记、改字号 */
  const names = ['旧书店的下午.epub', '山间来信_UTF8.txt', 'The Quiet Library.pdf', '海岸线_漫画样书.cbz'];
  for (const name of names) {
    const blob = await fetch('/__sample?name=' + encodeURIComponent(name)).then(r => r.blob());
    const fd = new FormData();
    fd.append('files', new File([blob], name));
    await fetch('/api/books/import', { method: 'POST', body: fd }).then(r => r.json());
  }
  let list = (await fetch('/api/books').then(r => r.json())).books;
  const epub = list.find(b => /epub/i.test(b.format || ''));
  const cbz = list.find(b => /cbz/i.test(b.format || ''));
  const pdf = list.find(b => /pdf/i.test(b.format || ''));
  out.prep = { total: list.length, epub: !!epub, cbz: !!cbz, pdf: !!pdf, formats: list.map(b => b.format) };
  if (!epub || !cbz || !pdf) return out;

  const addHl = await fetch('/api/books/' + epub.id + '/highlights', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ chapterIndex: 1, spineIndex: 1, text: '木门推开时发出一声轻响', color: 'green', style: 'wavy', note: '备份测试笔记', tags: '备份,标签', starred: true })
  });
  out.addHighlight = addHl.status;
  await putSettings({ fontSize: 19 });
  window.__t6 = { ids: { epub: epub.id, cbz: cbz.id, pdf: pdf.id }, total: list.length };

  /* 2) 导出备份 ZIP，检查结构与桌面版一致 */
  const exp = await fetch('/api/backup/export');
  const buf = new Uint8Array(await exp.arrayBuffer());
  const cd = exp.headers.get('content-disposition') || '';
  const ct = exp.headers.get('content-type') || '';
  const { unzipSync, strFromU8 } = await import('/js/mobile/vendor/fflate.js');
  let entries = {};
  try { entries = unzipSync(buf); } catch (err) { out.unzipError = String(err && err.message || err); }
  const keys = Object.keys(entries);
  let db = null;
  try { db = JSON.parse(strFromU8(entries['db.json'])); } catch {}
  const id = epub.id;
  out.export = {
    status: exp.status,
    contentType: ct,
    disposition: cd,
    size: buf.length,
    keyCount: keys.length,
    hasDb: !!db,
    dbBooks: db && Array.isArray(db.books) ? db.books.length : -1,
    dbSettingsFont: db && db.settings ? db.settings.fontSize : null,
    hasSource: keys.some(k => k === 'books/' + id + '/source.epub'),
    hasContent: !!entries['books/' + id + '/content.json'],
    hasCbzAsset: keys.some(k => k.startsWith('books/' + window.__t6.ids.cbz + '/assets/')),
    hasSearch: keys.some(k => k.startsWith('books/' + window.__t6.ids.pdf + '/search.json'))
  };
  window.__t6Backup = buf;

  /* 3) 破坏当前书库（删除全部书籍、改设置），再用备份恢复 */
  for (const b of list) await fetch('/api/books/' + b.id, { method: 'DELETE' });
  await putSettings({ fontSize: 30 });
  const beforeRestore = (await fetch('/api/books').then(r => r.json())).books.length;

  const fd2 = new FormData();
  fd2.append('backup', new File([window.__t6Backup], 'inkreader-backup.zip', { type: 'application/zip' }));
  const res = await fetch('/api/backup/import', { method: 'POST', body: fd2 });
  const resBody = await jsonOf(res);
  list = (await fetch('/api/books').then(r => r.json())).books;
  const detail = await fetch('/api/books/' + id).then(r => r.json());
  const hl = (detail.highlights || []).find(h => h.note === '备份测试笔记');
  const chapter = await fetch('/api/books/' + id + '/chapter/1').then(r => r.json());
  const coverResp = await fetch(cbz.cover || ('/api/books/' + cbz.id + '/cover'));
  const coverBlob = await coverResp.blob();
  const settings = await fetch('/api/settings').then(r => r.json());
  out.importRestore = {
    beforeRestore,
    status: res.status,
    body: resBody,
    booksAfter: list.length,
    highlightRestored: hl ? { note: hl.note, tags: hl.tags, starred: hl.starred, color: hl.color, style: hl.style } : null,
    chapterHtmlLen: (chapter.html || '').length,
    coverStatus: coverResp.status,
    coverBytes: coverBlob.size,
    fontSize: settings.fontSize
  };

  /* 4) 恢复错误处理 */
  const fdJunk = new FormData();
  fdJunk.append('backup', new File([new Uint8Array([1, 2, 3, 4])], 'bad.zip'));
  const rJunk = await fetch('/api/backup/import', { method: 'POST', body: fdJunk });
  const jJunk = await jsonOf(rJunk);
  const rEmpty = await fetch('/api/backup/import', { method: 'POST', body: new FormData() });
  const jEmpty = await jsonOf(rEmpty);
  out.badImport = {
    junkStatus: rJunk.status, junkError: jJunk.error,
    emptyStatus: rEmpty.status, emptyError: jEmpty.error,
    booksStill: (await fetch('/api/books').then(r => r.json())).books.length
  };

  /* 5) WebDAV：非法地址 / 上传 / 删除后云端恢复 / 带账号密码（错误与正确）/ 连接失败
     说明：本机测试环境的 HTTP 过滤会把明文 ZIP 响应替换成 204，这里对 __dav 域名用内存桩接管运输层，
     验证后端逻辑（URL 拼接、Basic Auth 头、状态码处理、ZIP 解压与书库恢复），其它请求仍走真实 fetch。 */
  const origFetch = window.fetch;
  const davStore = {};
  let lastDavAuth = '';
  window.fetch = async (input, init) => {
    const rawUrl = typeof input === 'string' ? input : (input && input.url) || '';
    if (rawUrl.startsWith('http://127.0.0.1:3322/__dav')) {
      const opt = init || {};
      const method = String(opt.method || 'GET').toUpperCase();
      const h = opt.headers || {};
      const auth = h.Authorization || h.authorization || '';
      if (rawUrl.includes('/__dav-auth/')) {
        lastDavAuth = auth;
        if (auth !== 'Basic dXNlcjpwYXNz') return new Response('unauthorized', { status: 401 });
      }
      const key = rawUrl.split('?')[0];
      if (method === 'PUT') {
        const body = opt.body;
        const bytes = body instanceof Uint8Array ? body : new Uint8Array(await new Response(body).arrayBuffer());
        davStore[key] = bytes;
        return new Response(null, { status: 201 });
      }
      if (method === 'GET') {
        const b = davStore[key];
        if (!b) return new Response('not found', { status: 404 });
        return new Response(b, { status: 200, headers: { 'Content-Type': 'application/zip' } });
      }
    }
    return origFetch(input, init);
  };
  const dav = async (path, payload) => {
    const r = await fetch('/api/backup/' + path, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload || {})
    });
    return { status: r.status, body: await jsonOf(r) };
  };
  out.dav = {};
  out.dav.badUrl = await dav('webdav-upload', { url: 'ftp://example.com/dav' });
  out.dav.upload = await dav('webdav-upload', { url: 'http://127.0.0.1:3322/__dav' });
  out.dav.uploadSize = davStore['http://127.0.0.1:3322/__dav/inkreader-backup.zip']
    ? davStore['http://127.0.0.1:3322/__dav/inkreader-backup.zip'].length : 0;
  // 删除一本再从云端恢复
  await fetch('/api/books/' + cbz.id, { method: 'DELETE' });
  const afterDel = (await fetch('/api/books').then(r => r.json())).books.length;
  out.dav.restore = await dav('webdav-restore', { url: 'http://127.0.0.1:3322/__dav' });
  out.dav.restoreDetail = {
    afterDel,
    booksAfter: (await fetch('/api/books').then(r => r.json())).books.length,
    cbzBack: !!(await fetch('/api/books').then(r => r.json())).books.find(b => b.id === cbz.id)
  };
  out.dav.authBad = await dav('webdav-upload', { url: 'http://127.0.0.1:3322/__dav-auth', user: 'user', pass: 'wrong' });
  out.dav.authGood = await dav('webdav-upload', { url: 'http://127.0.0.1:3322/__dav-auth', user: 'user', pass: 'pass' });
  out.dav.authRestore = await dav('webdav-restore', { url: 'http://127.0.0.1:3322/__dav-auth', user: 'user', pass: 'pass' });
  out.dav.authHeader = lastDavAuth;
  const t0 = Date.now();
  out.dav.connRefused = await dav('webdav-upload', { url: 'http://127.0.0.1:9/dav' });
  out.dav.connRefusedMs = Date.now() - t0;
  out.dav.connRefusedRestore = await dav('webdav-restore', { url: 'http://127.0.0.1:9/dav' });
  window.fetch = origFetch;

  /* 6) 更新检查 */
  out.update = {};
  const chk = async () => {
    const r = await fetch('/api/update/check');
    return { status: r.status, body: await jsonOf(r) };
  };
  out.update.unconfigured = await chk();
  await putSettings({ updateUrl: 'http://127.0.0.1:3322/__update/9.9.9' });
  out.update.newer = await chk();
  await putSettings({ updateUrl: 'http://127.0.0.1:3322/__update/1.0.0' });
  out.update.same = await chk();
  await putSettings({ updateUrl: 'http://127.0.0.1:3322/__missing-update.json' });
  out.update.http404 = await chk();
  await putSettings({ updateUrl: '', fontSize: 20 });

  /* 7) 导入错误处理：损坏的 MOBI 与不支持的格式 */
  const imp = async (name, bytes) => {
    const fd = new FormData();
    fd.append('files', new File([bytes], name));
    const r = await fetch('/api/books/import', { method: 'POST', body: fd });
    const j = await jsonOf(r);
    return { status: r.status, result: j.results && j.results[0] };
  };
  out.importErrors = {
    mobiBad: await imp('坏书.mobi', new Uint8Array([1, 2, 3, 4])),
    cbrBad: await imp('坏漫画.cbr', new Uint8Array([1, 2, 3, 4])),
    exe: await imp('程序.exe', new Uint8Array([1, 2, 3, 4])),
    health: await fetch('/api/health').then(r => r.json())
  };

  /* 8) 非原生环境不应启用原生桥接 */
  out.hooks = {
    inkImportFiles: typeof window.__inkImportFiles,
    inkToast: typeof window.__inkToast,
    inkNativePrint: typeof window.__inkNativePrint,
    nativeClass: document.documentElement.classList.contains('ink-native'),
    dirBtnText: document.querySelector('#dirImportBtn') ? document.querySelector('#dirImportBtn').textContent : null,
    dirInputHidden: document.querySelector('#dirPathInput') ? document.querySelector('#dirPathInput').hidden : null,
    speechIsNative: !(window.speechSynthesis && window.speechSynthesis._voices)
  };
  out.finalBooks = (await fetch('/api/books').then(r => r.json())).books.length;
  return out;
})()`);

const { export: exp, importRestore, badImport, dav, update, importErrors, hooks, prep } = result;
console.log('prep:', JSON.stringify(prep));
console.log('export:', JSON.stringify(exp));
console.log('importRestore:', JSON.stringify(importRestore));
console.log('badImport:', JSON.stringify(badImport));
console.log('dav:', JSON.stringify(dav, null, 1));
console.log('update:', JSON.stringify(update));
console.log('importErrors:', JSON.stringify(importErrors));
console.log('hooks:', JSON.stringify(hooks));
console.log('finalBooks:', result.finalBooks);
console.log('errors:', cdp.errors);
cdp.close();
