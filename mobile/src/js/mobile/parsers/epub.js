// EPUB 解析（浏览器端实现：fflate 解压 ZIP + DOMParser 读取 OPF/NCX/Nav + 清洗章节 HTML）
import { unzipSync } from '../vendor/fflate.js';
import { decodeText, normalizeMetadata, posixDirname, resolveHrefPath } from '../util.js';
import { sanitizeChapterHtml, sanitizeCssText } from '../sanitize.js';
import { mimeByName, extName, toBlob, extractTitleFromHtml, IMAGE_RE, imageExtFromBytes } from './common.js';

function buildZipMap(bytes) {
  let entries;
  try {
    entries = unzipSync(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes));
  } catch (err) {
    throw new Error('EPUB 解析失败：文件不是有效的 ZIP/EPUB，或已加密/损坏');
  }
  const map = new Map();
  for (const key of Object.keys(entries)) {
    const norm = key.replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, '');
    map.set(norm, entries[key]);
  }
  return map;
}

function findEntry(zipMap, p) {
  if (!p) return null;
  const norm = String(p).replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, '');
  if (zipMap.has(norm)) return { path: norm, data: zipMap.get(norm) };
  const lower = norm.toLowerCase();
  for (const [key, data] of zipMap.entries()) {
    if (key.toLowerCase() === lower) return { path: key, data };
  }
  return null;
}

function parseXml(bytes, label) {
  const text = decodeText(bytes);
  const doc = new DOMParser().parseFromString(text, 'application/xml');
  if (doc.querySelector('parsererror')) throw new Error(`${label} 解析失败：XML 格式不正确`);
  return doc;
}

function elsByLocal(root, name) {
  try { return Array.from(root.getElementsByTagNameNS('*', name)); } catch { /* fallback */ }
  return Array.from(root.getElementsByTagName(name));
}

function firstByLocal(root, name) {
  return elsByLocal(root, name)[0] || null;
}

export async function parseEpub(fileName, bytes, bookId) {
  const zipMap = buildZipMap(bytes);
  const baseName = String(fileName || '').replace(/\.[^.]+$/, '') || '未命名书籍';

  // 1) container.xml → OPF 路径
  const containerEntry = findEntry(zipMap, 'META-INF/container.xml');
  let opfPath = '';
  if (containerEntry) {
    try {
      const doc = parseXml(containerEntry.data, 'container.xml');
      const rootfile = elsByLocal(doc, 'rootfile')[0] || doc.querySelector('rootfile');
      opfPath = rootfile?.getAttribute('full-path') || '';
    } catch { /* 继续按后缀查找 OPF */ }
  }
  if (!opfPath) {
    for (const key of zipMap.keys()) {
      if (/\.opf$/i.test(key)) { opfPath = key; break; }
    }
  }
  const opfEntry = findEntry(zipMap, opfPath);
  if (!opfEntry) throw new Error('EPUB 解析失败：找不到 OPF 包文件');
  opfPath = opfEntry.path;
  const opfDir = posixDirname(opfPath);
  const opfDoc = parseXml(opfEntry.data, 'OPF');

  // 2) 元数据
  const metadataEl = firstByLocal(opfDoc, 'metadata') || opfDoc.documentElement;
  const textOf = (name) => String(firstByLocal(metadataEl, name)?.textContent || '').trim();
  const creators = elsByLocal(metadataEl, 'creator').map(e => e.textContent.trim()).filter(Boolean);
  const subjects = elsByLocal(metadataEl, 'subject').map(e => e.textContent.trim()).filter(Boolean);
  let identifier = '';
  try {
    const uid = opfDoc.documentElement.getAttribute('unique-identifier');
    if (uid) {
      const idEl = elsByLocal(metadataEl, 'identifier').find(e => e.getAttribute('id') === uid);
      identifier = idEl ? idEl.textContent.trim() : '';
    }
    if (!identifier) identifier = textOf('identifier');
  } catch { /* ignore */ }
  let coverMetaId = '';
  for (const meta of elsByLocal(metadataEl, 'meta')) {
    if ((meta.getAttribute('name') || '').toLowerCase() === 'cover') coverMetaId = meta.getAttribute('content') || '';
  }
  const meta = normalizeMetadata({
    title: textOf('title'),
    author: creators.join('、'),
    description: textOf('description'),
    publisher: textOf('publisher'),
    language: textOf('language'),
    published: textOf('date'),
    subject: subjects.join('、'),
    identifier
  }, baseName);

  // 3) manifest / spine
  const manifest = new Map();
  for (const item of elsByLocal(opfDoc, 'item')) {
    const id = item.getAttribute('id');
    const hrefRaw = item.getAttribute('href') || '';
    if (!id || !hrefRaw) continue;
    const { path: resolved } = resolveHrefPath(opfDir, hrefRaw);
    manifest.set(id, {
      id,
      hrefRaw,
      path: resolved,
      mediaType: item.getAttribute('media-type') || '',
      properties: item.getAttribute('properties') || ''
    });
  }
  const spineEl = firstByLocal(opfDoc, 'spine');
  const tocId = spineEl?.getAttribute('toc') || '';
  const spineItems = [];
  for (const ref of elsByLocal(opfDoc, 'itemref')) {
    const idref = ref.getAttribute('idref');
    const item = manifest.get(idref);
    if (!item) continue;
    spineItems.push({ idref, item, path: item.path, linear: ref.getAttribute('linear') !== 'no' });
  }
  if (!spineItems.length) throw new Error('EPUB 解析失败：书籍没有可阅读的正文（spine 为空）');

  const spineIndexByPath = new Map();
  spineItems.forEach((it, i) => {
    const key = it.path.toLowerCase();
    if (!spineIndexByPath.has(key)) spineIndexByPath.set(key, i);
  });

  // 4) 目录（优先 EPUB3 nav，其次 NCX）
  const tocEntries = [];
  const navItem = Array.from(manifest.values()).find(it => /\bnav\b/.test(it.properties));
  if (navItem) {
    try {
      const navEntry = findEntry(zipMap, navItem.path);
      if (navEntry) {
        const navDoc = new DOMParser().parseFromString(decodeText(navEntry.data), 'text/html');
        const tocNav = navDoc.querySelector('nav[epub\\:type="toc"], nav[*|type="toc"]')
          || Array.from(navDoc.querySelectorAll('nav')).find(n => /toc/i.test(n.getAttribute('epub:type') || n.getAttribute('role') || ''))
          || navDoc.querySelector('nav');
        if (tocNav) {
          const navDir = posixDirname(navItem.path);
          for (const a of Array.from(tocNav.querySelectorAll('a[href]'))) {
            const href = a.getAttribute('href') || '';
            const label = (a.textContent || '').replace(/\s+/g, ' ').trim();
            const { path: target, suffix } = resolveHrefPath(navDir, href);
            let level = 0;
            let p = a.parentElement;
            while (p && p !== tocNav.parentElement) {
              if (p.tagName === 'OL' || p.tagName === 'UL') level++;
              p = p.parentElement;
            }
            tocEntries.push({ label, targetPath: target, selector: suffix.startsWith('#') ? suffix : '', level: Math.max(0, level - 1) });
          }
        }
      }
    } catch { /* 目录解析失败时回退 NCX 或按 spine 生成 */ }
  }
  if (!tocEntries.length) {
    const ncxItem = (tocId && manifest.get(tocId))
      || Array.from(manifest.values()).find(it => /dtbncx/i.test(it.mediaType) || /\.ncx$/i.test(it.path));
    if (ncxItem) {
      try {
        const ncxEntry = findEntry(zipMap, ncxItem.path);
        if (ncxEntry) {
          const ncxDoc = parseXml(ncxEntry.data, 'NCX');
          const ncxDir = posixDirname(ncxItem.path);
          const walkPoints = (container, level) => {
            for (const np of Array.from(container.children || []).filter(c => c.localName === 'navPoint')) {
              const label = (firstByLocal(np, 'text')?.textContent || '').replace(/\s+/g, ' ').trim();
              const contentEl = firstByLocal(np, 'content');
              const src = contentEl?.getAttribute('src') || '';
              if (src) {
                const { path: target, suffix } = resolveHrefPath(ncxDir, src);
                tocEntries.push({ label, targetPath: target, selector: suffix.startsWith('#') ? suffix : '', level });
              }
              walkPoints(np, level + 1);
            }
          };
          walkPoints(ncxDoc.documentElement, 0);
        }
      } catch { /* ignore */ }
    }
  }

  const chapters = [];
  const seen = new Set();
  const addChapter = (label, targetPath, selector, level = 0) => {
    const idx = spineIndexByPath.get(String(targetPath || '').toLowerCase());
    if (idx === undefined) return false;
    const key = `${idx}|${selector}`;
    if (seen.has(key)) return false;
    seen.add(key);
    chapters.push({
      id: `c${chapters.length}`,
      index: chapters.length,
      spineIndex: idx,
      title: String(label || '').trim(),
      selector,
      level,
      href: spineItems[idx].item.hrefRaw || ''
    });
    return true;
  };
  for (const entry of tocEntries) addChapter(entry.label, entry.targetPath, entry.selector, entry.level);
  spineItems.forEach((it, i) => {
    if (!chapters.some(c => c.spineIndex === i)) addChapter('', it.path, '', 0);
  });
  if (!chapters.length) spineItems.forEach((it, i) => addChapter('', it.path, '', 0));

  // 5) 资源保存 + 章节生成
  const assets = [];
  const assetByPath = new Map();
  const assetUrl = (name) => `/api/books/${bookId}/assets/${encodeURIComponent(name)}`;
  const addAsset = (zipPath, data, mediaType) => {
    const key = zipPath.toLowerCase();
    if (assetByPath.has(key)) return assetByPath.get(key);
    const name = zipPath.replace(/[\\/]+/g, '_');
    const blob = toBlob(data, mediaType || mimeByName(zipPath));
    const record = { name, blob };
    assets.push(record);
    assetByPath.set(key, record);
    return record;
  };

  const cssCache = new Map();
  const processCss = (cssPath, rawText) => {
    const key = cssPath.toLowerCase();
    if (cssCache.has(key)) return cssCache.get(key);
    const cssDir = posixDirname(cssPath);
    const processed = sanitizeCssText(rawText, (v) => {
      const val = String(v || '').trim();
      if (!val || /^(https?:|data:|blob:)/i.test(val)) return null;
      const { path: target, suffix } = resolveHrefPath(cssDir, val);
      const entry = findEntry(zipMap, target);
      if (!entry) return null;
      const asset = addAsset(entry.path, entry.data, null);
      return assetUrl(asset.name) + suffix;
    });
    cssCache.set(key, processed);
    return processed;
  };

  const contents = [];
  for (let si = 0; si < spineItems.length; si++) {
    const path = spineItems[si].path;
    const entry = findEntry(zipMap, path);
    if (!entry) { contents.push({ html: '', css: '' }); continue; }
    const htmlText = decodeText(entry.data);
    let doc;
    try { doc = new DOMParser().parseFromString(htmlText, 'text/html'); }
    catch { contents.push({ html: '', css: '' }); continue; }
    const docDir = posixDirname(path);
    const cssParts = [];

    // 外链样式
    for (const link of Array.from(doc.querySelectorAll('link[href]'))) {
      const rel = (link.getAttribute('rel') || '').toLowerCase();
      if (!rel.split(/\s+/).includes('stylesheet')) continue;
      const href = link.getAttribute('href') || '';
      const { path: cssPath } = resolveHrefPath(docDir, href);
      const cssEntry = findEntry(zipMap, cssPath);
      if (!cssEntry) continue;
      cssParts.push(processCss(cssEntry.path, decodeText(cssEntry.data)));
    }
    // 内联 <style>
    for (const st of Array.from(doc.querySelectorAll('style'))) {
      const text = st.textContent || '';
      if (text.trim()) cssParts.push(sanitizeCssText(text, (v) => {
        const val = String(v || '').trim();
        if (!val || /^(https?:|data:|blob:)/i.test(val)) return null;
        const { path: target, suffix } = resolveHrefPath(docDir, val);
        const res = findEntry(zipMap, target);
        if (!res) return null;
        const asset = addAsset(res.path, res.data, null);
        return assetUrl(asset.name) + suffix;
      }));
    }

    const bodyHtml = doc.body ? doc.body.innerHTML : htmlText;
    const transformUrl = (value, meta) => {
      const v = String(value || '').trim();
      if (!v) return '';
      if (/^(https?:|data:|mailto:|#|blob:|\/api\/)/i.test(v)) return null;
      if (/^(javascript|vbscript):/i.test(v)) return '';
      const { path: target, suffix } = resolveHrefPath(docDir, v);
      const res = findEntry(zipMap, target);
      if (!res) return null;
      if (meta.attr === 'href' && meta.tag === 'a' && /\.(x?html?|xml)$/i.test(res.path)) return null;
      if (meta.attr === 'src' && meta.tag !== 'img' && meta.tag !== 'audio' && meta.tag !== 'video' && meta.tag !== 'source') {
        // 脚本等其它 src 不需要
        return '';
      }
      const item = Array.from(manifest.values()).find(it => it.path.toLowerCase() === res.path.toLowerCase());
      const asset = addAsset(res.path, res.data, item?.mediaType || null);
      return assetUrl(asset.name) + suffix;
    };
    const html = sanitizeChapterHtml(bodyHtml, { transformUrl });
    contents.push({ html, css: cssParts.filter(Boolean).join('\n') });
  }

  // 6) 空标题章节从正文提取
  for (const ch of chapters) {
    if (!ch.title) {
      const html = contents[ch.spineIndex]?.html || '';
      const extracted = extractTitleFromHtml(html);
      if (extracted) ch.title = extracted;
      else if (ch.spineIndex === 0 && /<img\b/i.test(html) && html.replace(/<[^>]+>/g, '').trim().length < 5) ch.title = '封面';
      else ch.title = `第 ${ch.spineIndex + 1} 章`;
    }
  }

  // 7) 封面
  let coverFile = null;
  try {
    const candidates = [];
    const coverImageItem = Array.from(manifest.values()).find(it => /\bcover-image\b/.test(it.properties));
    if (coverImageItem) candidates.push(coverImageItem.path);
    if (coverMetaId && manifest.get(coverMetaId)) candidates.push(manifest.get(coverMetaId).path);
    for (const it of manifest.values()) {
      if (/^image\//i.test(it.mediaType) && /cover/i.test(it.id + ' ' + it.hrefRaw)) candidates.push(it.path);
    }
    for (const key of zipMap.keys()) {
      if (IMAGE_RE.test(key) && /cover/i.test(key)) candidates.push(key);
    }
    for (const cand of candidates) {
      const entry = findEntry(zipMap, cand);
      if (!entry) continue;
      let ext = extName(entry.path) || imageExtFromBytes(entry.data) || '';
      if (!IMAGE_RE.test(ext)) {
        ext = imageExtFromBytes(entry.data) || '';
      }
      if (!ext) continue;
      const name = `cover${ext.toLowerCase()}`;
      assets.push({ name, blob: toBlob(entry.data, mimeByName(name, 'image/jpeg')) });
      coverFile = name;
      break;
    }
  } catch { /* 封面可选 */ }

  return {
    type: 'reflowable',
    meta,
    chapters,
    spineCount: spineItems.length,
    contents,
    assets,
    coverFile
  };
}
