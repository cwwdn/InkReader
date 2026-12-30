// 划词词典：聚合 汉典（zdic.net）与 有道词典（dict.youdao.com）的公开页面与接口
// - 汉语：读音（拼音 / 注音 / 反切古音 / 发音）、现代释义（现代汉语规范词典、汉典基本解释、国语辞典）、
//         古义与书证（汉典详细解释）、说文解字、康熙字典、音韵方言、汉英/多语翻译、组词/成语/近义词、百科
// - 英语：英式/美式音标与发音、英汉释义、英英释义（WordNet）、词源、同义词、派生词、双语例句
// 结果做了字段归一化，前端只负责渲染。

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36';

/* ============================ 极简 HTML 解析 ============================ */

const VOID_TAGS = new Set(['br', 'hr', 'img', 'input', 'meta', 'link', 'source', 'area', 'base', 'col', 'embed', 'param', 'track', 'wbr']);
const NAMED_ENTITIES = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ensp: ' ', emsp: ' ', thinsp: ' ',
  middot: '·', hellip: '…', mdash: '—', ndash: '–', ldquo: '“', rdquo: '”', lsquo: '‘', rsquo: '’',
  copy: '©', reg: '®', times: '×', divide: '÷', deg: '°', le: '≤', ge: '≥', laquo: '«', raquo: '»', bull: '•'
};

function decodeEntities(s) {
  if (!s || s.indexOf('&') < 0) return s || '';
  return s.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z][a-zA-Z0-9]*);/g, (m, g) => {
    if (g[0] === '#') {
      const code = g[1] === 'x' || g[1] === 'X' ? parseInt(g.slice(2), 16) : parseInt(g.slice(1), 10);
      try { return String.fromCodePoint(code); } catch { return m; }
    }
    return NAMED_ENTITIES[g] ?? m;
  });
}

function parseAttrs(raw) {
  const attrs = {};
  const re = /([^\s=/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g;
  let m;
  while ((m = re.exec(raw))) {
    const name = m[1].toLowerCase();
    if (!name || name === '/') continue;
    attrs[name] = decodeEntities(m[2] ?? m[3] ?? m[4] ?? '');
  }
  return attrs;
}

function findTagEnd(html, lt) {
  let i = lt + 1, quote = '';
  while (i < html.length) {
    const c = html[i];
    if (quote) { if (c === quote) quote = ''; }
    else if (c === '"' || c === "'") quote = c;
    else if (c === '>') return i;
    i++;
  }
  return html.length - 1;
}

function parseHtml(html) {
  const root = { tag: '#root', attrs: {}, children: [] };
  const stack = [root];
  const top = () => stack[stack.length - 1];
  const pushText = (t) => { if (t) top().children.push({ tag: '#text', text: decodeEntities(t) }); };
  const lower = html.toLowerCase();
  let i = 0;
  const n = html.length;
  while (i < n) {
    const lt = html.indexOf('<', i);
    if (lt < 0) { pushText(html.slice(i)); break; }
    if (lt > i) pushText(html.slice(i, lt));
    if (html.startsWith('<!--', lt)) { const e = html.indexOf('-->', lt + 4); i = e < 0 ? n : e + 3; continue; }
    if (html.startsWith('<!', lt) || html.startsWith('<?', lt)) { const e = html.indexOf('>', lt); i = e < 0 ? n : e + 1; continue; }
    const gt = findTagEnd(html, lt);
    const raw = html.slice(lt + 1, gt);
    if (raw[0] === '/') {
      const tag = raw.slice(1).trim().toLowerCase();
      for (let k = stack.length - 1; k > 0; k--) {
        if (stack[k].tag === tag) { stack.length = k; break; }
      }
      i = gt + 1; continue;
    }
    const m = raw.match(/^([a-zA-Z][\w:-]*)/);
    if (!m) { i = gt + 1; continue; }
    const tag = m[1].toLowerCase();
    const selfClose = /\/\s*$/.test(raw);
    const el = { tag, attrs: parseAttrs(raw.slice(m[1].length).replace(/\/\s*$/, '')), children: [] };
    top().children.push(el);
    if (tag === 'script' || tag === 'style') {
      const close = lower.indexOf('</' + tag, gt + 1);
      const end = close < 0 ? n : html.indexOf('>', close) + 1;
      i = end; continue;
    }
    if (!selfClose && !VOID_TAGS.has(tag)) stack.push(el);
    i = gt + 1;
  }
  return root;
}

function hasClass(el, name) {
  const c = el && el.attrs && el.attrs.class;
  return !!c && (' ' + c + ' ').includes(' ' + name + ' ');
}

function findFirst(node, pred) {
  if (node.tag !== '#root' && node.tag !== '#text' && pred(node)) return node;
  for (const ch of node.children || []) {
    const r = findFirst(ch, pred);
    if (r) return r;
  }
  return null;
}

function findAll(node, pred, out = []) {
  if (node.tag !== '#root' && node.tag !== '#text' && pred(node)) out.push(node);
  for (const ch of node.children || []) findAll(ch, pred, out);
  return out;
}

function findByClass(node, cls) { return findFirst(node, (el) => hasClass(el, cls)); }
function findAllByClass(node, cls) { return findAll(node, (el) => hasClass(el, cls)); }
function findById(node, id) { return findFirst(node, (el) => el.attrs && el.attrs.id === id); }

function textOf(node) {
  if (!node) return '';
  if (node.tag === '#text') return node.text || '';
  if (node.tag === 'script' || node.tag === 'style') return '';
  let out = '';
  for (const ch of node.children || []) out += textOf(ch);
  return out;
}

function cleanText(node) {
  return textOf(node).replace(/\s+/g, ' ').trim();
}

/** 取节点内文本，但跳过满足 skip 的子节点（如词性徽标、英文标签） */
function textExcept(node, skip) {
  if (!node) return '';
  if (node.tag === '#text') return node.text || '';
  if (node.tag !== '#root' && skip(node)) return '';
  let out = '';
  for (const ch of node.children || []) out += textExcept(ch, skip);
  return out;
}

/* ============================ 抓取与缓存 ============================ */

async function fetchRaw(url, { timeout = 8000, headers = {}, as = 'text' } = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeout);
  try {
    const r = await fetch(url, {
      signal: ctrl.signal,
      headers: { 'User-Agent': UA, 'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8', ...headers }
    });
    if (!r.ok) return null;
    return as === 'json' ? await r.json() : await r.text();
  } finally {
    clearTimeout(timer);
  }
}

const cache = new Map();
const CACHE_MAX = 300;
const CACHE_TTL = 12 * 3600 * 1000;

/* ============================ 查询词归一化 ============================ */

const CJK_CLASS = '\\u3400-\\u4dbf\\u4e00-\\u9fff\\uf900-\\ufaff\\u3007';
const CJK_RUN_RE = new RegExp(`[${CJK_CLASS}]+`, 'g');
const CJK_TEST_RE = new RegExp(`[${CJK_CLASS}]`);

function pickZhWord(text) {
  try {
    const seg = new Intl.Segmenter('zh', { granularity: 'word' });
    let best = '';
    for (const part of seg.segment(text)) {
      if (!part.isWordLike) continue;
      const w = part.segment || '';
      if (w.length > best.length && w.length <= 6) best = w;
    }
    if (best) return best;
  } catch { /* 老内核没有 Segmenter */ }
  return text.slice(0, 2);
}

export function normalizeQuery(raw) {
  const cleaned = String(raw || '')
    .replace(/[\u200b-\u200f\u202a-\u202e\ufeff]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return { q: '', lang: 'zh', note: '' };
  const runs = cleaned.match(CJK_RUN_RE);
  if (runs && runs.length) {
    let zh = runs.join('');
    let note = '';
    if (zh.length > 8) {
      const picked = pickZhWord(zh);
      if (picked && picked !== zh) { note = `已从所选文字中提取词条「${picked}」`; zh = picked; }
      else zh = zh.slice(0, 8);
    }
    return { q: zh.slice(0, 12), lang: 'zh', note };
  }
  if (/[A-Za-z]/.test(cleaned)) {
    const m = cleaned.match(/[A-Za-z][A-Za-z'’\-]*(?:\s+[A-Za-z][A-Za-z'’\-]*){0,2}/);
    let q = (m ? m[0] : cleaned).replace(/[’]/g, "'").trim();
    if (q.length > 40) q = q.split(/\s+/)[0];
    return { q, lang: 'en', note: '' };
  }
  return { q: cleaned.slice(0, 12), lang: CJK_TEST_RE.test(cleaned) ? 'zh' : 'zh', note: '' };
}

/* ============================ 汉典解析 ============================ */

function normalizeAudioUrl(u) {
  if (!u) return '';
  let s = String(u).trim();
  if (s.startsWith('//')) s = 'https:' + s;
  if (!/^https?:\/\//.test(s)) return '';
  return s;
}

function audioUrls(el) {
  const btn = findFirst(el, (n) => hasClass(n, 'audio-btn') && n.attrs && n.attrs['data-audio']);
  if (!btn) return [];
  const raw = btn.attrs['data-audio'] || '';
  return raw.split(',').map((x) => normalizeAudioUrl(x.trim())).filter(Boolean);
}

function firstAudio(el) {
  const list = audioUrls(el);
  return list.length === 1 ? list[0] : '';
}

function metaReading(el) {
  if (!el) return { pinyin: '', zhuyin: '', audio: '', audioList: [] };
  return { pinyin: cleanText(el).replace(/\s+/g, ' '), audio: firstAudio(el), audioList: audioUrls(el) };
}

function parseZdicHead(root) {
  const card = findFirst(root, (el) => hasClass(el, 'char-card'));
  const meta = {};
  const readings = [];
  if (!card) return { meta, readings };
  // 单字：meta-row 成对出现（badge → value）
  for (const row of findAllByClass(card, 'meta-row')) {
    const parts = (row.children || []).filter((c) => c.tag !== '#text');
    for (let i = 0; i < parts.length; i++) {
      if (!hasClass(parts[i], 'meta-badge')) continue;
      const label = cleanText(parts[i]).replace(/\s+/g, '');
      if (!label) continue;
      if (label === '拼音') {
        const vals = findAllByClass(parts[i + 1] || row, 'meta-pinyin');
        for (const v of vals) {
          const r = metaReading(v);
          if (r.pinyin) readings.push({ pinyin: r.pinyin, zhuyin: '', audio: r.audio, audioList: r.audioList });
        }
        continue;
      }
      if (label === '注音') {
        const zy = cleanText(parts[i + 1] || row);
        if (readings.length && !readings[readings.length - 1].zhuyin) readings[readings.length - 1].zhuyin = zy;
        continue;
      }
      if (parts[i + 1]) meta[label] = cleanText(parts[i + 1]).replace(/\s+/g, ' ');
      i++; // 跳过已消费的 value
    }
  }
  // 词语：word-pronun-row（拼音 / 注音，各自可能多行）
  for (const row of findAll(card, (el) => hasClass(el, 'word-pronun-row'))) {
    const label = cleanText(findByClass(row, 'word-pronun-label') || row);
    if (/拼音/.test(label)) {
      for (const v of findAllByClass(row, 'meta-pinyin')) {
        const r = metaReading(v);
        if (r.pinyin) readings.push({ pinyin: r.pinyin, zhuyin: '', audio: r.audio, audioList: r.audioList });
      }
    } else if (/注音/.test(label)) {
      const zys = findAllByClass(row, 'meta-zhuyin').map((n) => cleanText(n)).filter(Boolean);
      zys.forEach((zy, idx) => {
        if (readings[idx] && !readings[idx].zhuyin) readings[idx].zhuyin = zy;
        else if (!readings.some((r) => r.zhuyin === zy)) readings.push({ pinyin: '', zhuyin: zy, audio: firstAudio(findAllByClass(row, 'meta-zhuyin')[idx]), audioList: [] });
      });
    }
  }
  return { meta, readings: readings.filter((r) => r.pinyin || r.zhuyin) };
}

function parseJbjsSec(sec) {
  if (!sec) return [];
  return findAll(sec, (el) => hasClass(el, 'jbjs-reading')).map((r) => {
    const items = findAllByClass(r, 'jbjs-item').map((it) => ({
      def: cleanText(findByClass(it, 'jbjs-item__def')),
      eg: cleanText(findByClass(it, 'jbjs-item__eg'))
    })).filter((x) => x.def || x.eg);
    return {
      pinyin: cleanText(findByClass(r, 'jbjs-reading__py')),
      zhuyin: cleanText(findByClass(r, 'jbjs-reading__zy')),
      audio: firstAudio(r),
      audioList: audioUrls(r),
      items
    };
  }).filter((r) => r.items.length);
}

function parseXxjsItem(it) {
  const defEl = findByClass(it, 'xxjs-item__def') || it;
  const pos = cleanText(findByClass(defEl, 'xxjs-pos-badge') || findByClass(it, 'xxjs-pos-badge'));
  const en = cleanText(findByClass(defEl, 'encs')).replace(/^\[|\]$/g, '');
  const def = textExcept(defEl, (n) => hasClass(n, 'encs') || hasClass(n, 'xxjs-pos-badge') || n.tag === 'button')
    .replace(/\s+/g, ' ').trim();
  const cites = findAllByClass(it, 'xxjs-citation__item').map((ci) => ({
    text: cleanText(findByClass(ci, 'xxjs-citation__text')),
    source: cleanText(findByClass(ci, 'xxjs-citation__source')),
    note: cleanText(findByClass(ci, 'xxjs-citation__note'))
  })).filter((c) => c.text || c.note);
  const egs = findAllByClass(it, 'xxjs-also__text').map((n) => cleanText(n)).filter(Boolean);
  const en2 = cleanText(findByClass(it, 'xxjs-english__text'));
  return { pos, def, en: en || en2, cites, egs };
}

function parseXxjsSec(sec) {
  if (!sec) return [];
  const group = findByClass(sec, 'sense-group--xxjs') || sec;
  const readings = [];
  let cur = null;
  const ensure = () => {
    if (!cur) { cur = { pinyin: '', zhuyin: '', audio: '', audioList: [], groups: [] }; readings.push(cur); }
    return cur;
  };
  const pushPosSection = (posEl) => {
    const r = ensure();
    const pos = cleanText(findByClass(posEl, 'xxjs-pos-badge'));
    const list = findByClass(posEl, 'xxjs-list') || posEl;
    const items = (list.children || [])
      .filter((c) => hasClass(c, 'xxjs-item'))
      .map(parseXxjsItem)
      .filter((x) => x.def || x.cites.length || x.egs.length);
    if (items.length) r.groups.push({ pos, items });
  };
  for (const child of group.children || []) {
    if (child.tag === '#text') continue;
    if (hasClass(child, 'xxjs-reading')) {
      // 单字：一个 xxjs-reading 含多个词性小节（小节间有 xxjs-pos-sep / xxjs-pos__subhead）
      const py = cleanText(findByClass(child, 'xxjs-reading__py'));
      const zy = cleanText(findByClass(child, 'xxjs-reading__zy'));
      cur = { pinyin: py, zhuyin: zy, audio: firstAudio(child), audioList: audioUrls(child), groups: [] };
      readings.push(cur);
      for (const sub of child.children || []) {
        if (sub.tag === '#text') continue;
        if (hasClass(sub, 'xxjs-pos-section')) pushPosSection(sub);
        else if (hasClass(sub, 'xxjs-pos__subhead')) {
          const py2 = cleanText(findByClass(sub, 'xxjs-pos__py'));
          if (py2 && cur && !cur.pinyin) cur.pinyin = py2;
        }
      }
    } else if (hasClass(child, 'xxjs-reading-head')) {
      // 词语：xxjs-reading-head + xxjs-list 交替
      const py = cleanText(findByClass(child, 'xxjs-reading__py'));
      const zy = cleanText(findByClass(child, 'xxjs-reading__zy'));
      cur = { pinyin: py, zhuyin: zy, audio: firstAudio(child), audioList: audioUrls(child), groups: [] };
      readings.push(cur);
    } else if (hasClass(child, 'xxjs-list')) {
      const r = ensure();
      const items = (child.children || [])
        .filter((c) => hasClass(c, 'xxjs-item'))
        .map(parseXxjsItem)
        .filter((x) => x.def || x.cites.length || x.egs.length);
      if (items.length) r.groups.push({ pos: '', items });
    }
  }
  if (!readings.length) return [];
  // 同一读音的多个小节（不同词性/义项）合并到一起
  const merged = [];
  for (const r of readings) {
    const prev = merged[merged.length - 1];
    if (prev && prev.pinyin && prev.pinyin === r.pinyin && prev.zhuyin === r.zhuyin) {
      prev.groups.push(...r.groups);
    } else {
      merged.push(r);
    }
  }
  return merged.filter((r) => r.groups.length);
}

function parseGyjsSec(sec) {
  if (!sec) return [];
  return findAll(sec, (el) => hasClass(el, 'gy-reading')).map((r) => {
    const items = [];
    const posBlocks = findAllByClass(r, 'gy-pos');
    if (posBlocks.length) {
      // 单字页：按词性分组（如 介 / 名 / 动）
      for (const gp of posBlocks) {
        const pos = cleanText(findByClass(gp, 'gy-pos__badge'));
        for (const s of findAllByClass(gp, 'gy-sense')) {
          const def = cleanText(findByClass(s, 'gy-sense__def'));
          const cites = findAllByClass(s, 'gy-sense__cit-item').map((n) => cleanText(n)).filter(Boolean);
          if (def || cites.length) items.push({ pos, def, cites });
        }
      }
    } else {
      for (const s of findAllByClass(r, 'gy-sense')) {
        const def = cleanText(findByClass(s, 'gy-sense__def'));
        const cites = findAllByClass(s, 'gy-sense__cit-item').map((n) => cleanText(n)).filter(Boolean);
        if (def || cites.length) items.push({ pos: '', def, cites });
      }
    }
    return {
      pinyin: cleanText(findByClass(r, 'gy-reading__py')),
      zhuyin: cleanText(findByClass(r, 'gy-reading__zy')),
      audio: firstAudio(r),
      audioList: audioUrls(r),
      items
    };
  }).filter((r) => r.items.length);
}

function parseShuowen(sec) {
  if (!sec) return [];
  return findAll(sec, (el) => hasClass(el, 'dict-ancient')).map((b) => {
    const title = cleanText(findByClass(b, 'dict-sub-title'));
    const text = textExcept(b, (n) => hasClass(n, 'dict-sub-title')).replace(/\s+/g, ' ').trim();
    return { title, text };
  }).filter((b) => b.text);
}

function parseKangxi(sec) {
  if (!sec) return null;
  const blocks = findAll(sec, (el) => hasClass(el, 'dict-ancient'));
  if (!blocks.length) return null;
  let ref = '';
  const paras = [];
  for (const b of blocks) {
    const r = cleanText(findByClass(b, 'dict-ancient__ref'));
    if (r && !ref) ref = r;
    for (const p of findAll(b, (n) => n.tag === 'p' && !hasClass(n, 'dict-ancient__ref'))) {
      const t = cleanText(p);
      if (t) paras.push(t);
    }
  }
  if (!ref && !paras.length) return null;
  return { ref, paras };
}

function parseYinyun(sec) {
  if (!sec) return [];
  const rows = findAll(sec, (el) => hasClass(el, 'phon-defs__row')).map((r) => ({
    label: cleanText(findByClass(r, 'phon-defs__label')),
    value: cleanText(findByClass(r, 'phon-defs__value'))
  })).filter((r) => r.label && r.value);
  const seen = new Set();
  return rows.filter((r) => { const k = r.label + '|' + r.value; if (seen.has(k)) return false; seen.add(k); return true; });
}

function parseZdicWords(sec, max) {
  if (!sec) return [];
  const seen = new Set();
  const out = [];
  for (const a of findAll(sec, (el) => el.tag === 'a' && hasClass(el, 'zc'))) {
    const w = cleanText(a) || (a.attrs && a.attrs.title) || '';
    if (!w || seen.has(w)) continue;
    seen.add(w); out.push(w);
    if (out.length >= max) break;
  }
  return out;
}

function parseZdicSyn(sec) {
  if (!sec) return [];
  const groups = [];
  for (const row of findAll(sec, (el) => hasClass(el, 'synonym-row') || hasClass(el, 'synonym-section'))) {
    const label = cleanText(findByClass(row, 'synonym-label'));
    const words = findAllByClass(row, 'synonym-tag').map((a) => cleanText(a)).filter(Boolean);
    if (label && words.length) groups.push({ label, words: words.slice(0, 14) });
  }
  if (!groups.length) {
    const words = findAllByClass(sec, 'synonym-tag').map((a) => cleanText(a)).filter(Boolean);
    if (words.length) groups.push({ label: '近义词', words: words.slice(0, 14) });
  }
  const seen = new Set();
  return groups.filter((g) => { const k = g.label + g.words.join(','); if (seen.has(k)) return false; seen.add(k); return true; });
}

function parseZdicTrans(sec) {
  if (!sec) return [];
  return findAll(sec, (el) => hasClass(el, 'word-trans__row')).map((r) => ({
    lang: cleanText(findByClass(r, 'word-trans__lang')),
    text: cleanText(findByClass(r, 'word-trans__text')).replace(/[\u200b-\u200f\u202a-\u202e\ufeff]/g, '').trim()
  })).filter((r) => r.lang && r.text);
}

function parseZdic(html, q) {
  if (!html) return null;
  const root = parseHtml(html);
  const head = parseZdicHead(root);
  const sec = (id) => findById(root, id) || null;
  const hasAnySec = ['jbjs', 'xxjs', 'gyjs', 'swjz', 'kxzd', 'zuci', 'chengyu', 'syn', 'trans'].some((id) => !!sec(id));
  if (!hasAnySec && !head.readings.length) return null;
  const z = {
    head,
    jbjs: parseJbjsSec(sec('jbjs')),
    xxjs: parseXxjsSec(sec('xxjs')),
    gyjs: parseGyjsSec(sec('gyjs')),
    shuowen: parseShuowen(sec('swjz')),
    kangxi: parseKangxi(sec('kxzd')),
    yinyun: parseYinyun(sec('yyfy')),
    words: parseZdicWords(sec('zuci'), 18),
    chengyu: parseZdicWords(sec('chengyu'), 12),
    syn: parseZdicSyn(sec('syn')),
    trans: parseZdicTrans(sec('trans')),
    isChar: [...String(q)].length === 1
  };
  if (z.jbjs.length && !z.head.readings.length) {
    z.head.readings = z.jbjs.map((r) => ({ pinyin: r.pinyin, zhuyin: r.zhuyin, audio: r.audio, audioList: r.audioList || [] }));
  }
  if (!z.head.readings.length && z.xxjs.length) {
    const seen = new Set();
    z.head.readings = z.xxjs.filter((r) => { if (!r.pinyin || seen.has(r.pinyin)) return false; seen.add(r.pinyin); return true; })
      .map((r) => ({ pinyin: r.pinyin, zhuyin: r.zhuyin, audio: r.audio, audioList: r.audioList || [] }));
  }
  return z;
}

/* ============================ 有道解析 ============================ */

function plain(s) {
  return String(s ?? '')
    .replace(/<self>/g, '').replace(/<\/self>/g, '')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
    .replace(/\s+/g, ' ').trim();
}

/** 有道字段里的 i 可能是字符串、字符串数组，或 { '#text': ... } */
function iText(i) {
  if (i == null) return '';
  if (typeof i === 'string') return i;
  if (Array.isArray(i)) return i.map(iText).filter(Boolean).join('；');
  if (typeof i === 'object') return iText(i['#text'] ?? i.i ?? i.value ?? '');
  return String(i);
}

function defJoin(def) {
  if (Array.isArray(def)) return def.map((d) => plain(d)).filter(Boolean).join('');
  return plain(def);
}

function parseYoudaoZh(j) {
  const out = { norm: [], normSource: '', gloss: [], baike: '', phone: '' };
  if (!j) return out;
  const dl = j.newhh && j.newhh.dataList;
  if (Array.isArray(dl)) {
    for (const d of dl) {
      const senses = (d.sense || []).map((s) => ({
        pos: s.cat || d.cat || '',
        def: defJoin(s.def),
        examples: (s.examples || []).map(plain).filter(Boolean),
        subs: (s.subsense || []).map((ss) => ({
          pos: ss.cat || '',
          def: defJoin(ss.def),
          examples: (ss.examples || []).map(plain).filter(Boolean)
        })).filter((ss) => ss.def || ss.examples.length)
      })).filter((s) => s.def || s.examples.length || s.subs.length);
      if (senses.length) {
        out.norm.push({
          pinyin: d.pinyin || '',
          style: d.style || '',
          note: plain(d.note || ''),
          seealso: plain(d.seealso || ''),
          senses
        });
      }
    }
    out.normSource = (j.newhh.source && j.newhh.source.name) || '《现代汉语规范词典》';
  }
  const wg = j.wuguanghua && j.wuguanghua.dataList;
  if (Array.isArray(wg)) {
    for (const d of wg) {
      const items = [];
      for (const t of d.trs || []) {
        const tr = t.tr || {};
        const cn = plain(tr.cn || ''), en = plain(tr.en || '');
        if (!cn && !en) continue;
        items.push({
          cn, en,
          sents: (t.sents || []).slice(0, 4).map((s) => ({ en: plain(s.en || ''), cn: plain(s.cn || '') })).filter((s) => s.en || s.cn)
        });
      }
      if (items.length) out.gloss.push({ phone: plain(d.phone || ''), items });
    }
  }
  const bs = j.baike && j.baike.summarys;
  if (Array.isArray(bs)) {
    out.baike = bs.map((b) => plain(b && b.summary)).filter(Boolean).join(' ');
  }
  const sw = j.simple && j.simple.word;
  if (Array.isArray(sw) && sw[0] && sw[0].phone) out.phone = String(sw[0].phone);
  return out;
}

function parseYoudaoEn(j) {
  const out = {
    word: '', ukphone: '', usphone: '', ec: [], ee: [], syno: [], etym: [], rel: [], examples: [],
    phone: ''
  };
  if (!j) return out;
  const simple = j.simple && Array.isArray(j.simple.word) ? j.simple.word[0] : null;
  if (simple) {
    out.ukphone = simple.ukphone || '';
    out.usphone = simple.usphone || '';
    out.phone = simple.phone || '';
    out.word = simple['return-phrase'] || '';
  }
  const ecWord = j.ec && j.ec.word && j.ec.word[0];
  if (ecWord) {
    if (!out.ukphone) out.ukphone = ecWord.ukphone || '';
    if (!out.usphone) out.usphone = ecWord.usphone || '';
    if (!out.word && ecWord['return-phrase']) {
      out.word = typeof ecWord['return-phrase'] === 'string' ? ecWord['return-phrase'] : iText(ecWord['return-phrase'].l && ecWord['return-phrase'].l.i);
    }
    for (const trs of ecWord.trs || []) {
      for (const tr of trs.tr || []) {
        const arr = tr && tr.l && Array.isArray(tr.l.i) ? tr.l.i : [tr && tr.l && tr.l.i];
        for (const it of arr) {
          const line = plain(iText(it));
          if (!line) continue;
          const m = line.match(/^([a-z]+\.)\s*(.+)$/i);
          out.ec.push(m ? { pos: m[1], def: m[2] } : { pos: '', def: line });
        }
      }
    }
  }
  const eeWord = j.ee && (Array.isArray(j.ee.word) ? j.ee.word[0] : j.ee.word);
  if (eeWord) {
    for (const trs of eeWord.trs || []) {
      const pos = trs.pos || '';
      for (const tr of trs.tr || []) {
        const def = plain(iText(tr && tr.l && tr.l.i));
        if (!def) continue;
        const exam = tr && tr.exam && tr.exam.i && tr.exam.i.f && tr.exam.i.f.l;
        const examples = Array.isArray(exam) ? exam.map((x) => plain(iText(x && x.i))).filter(Boolean)
          : (exam ? [plain(iText(exam.i))].filter(Boolean) : []);
        const similar = (tr['similar-words'] || []).map((x) => (x && (x.similar || x.word)) || '').filter(Boolean);
        out.ee.push({ pos, def, examples, similar });
      }
    }
  }
  const synos = (j.syno && j.syno.synos) || [];
  for (const s of synos) {
    const syn = s && s.syno;
    if (!syn) continue;
    const toWords = (list) => (list || []).map((x) => plain(x && (x.w || x.word || ''))).filter(Boolean);
    const words = toWords(syn.ws);
    const syns = toWords(syn.syns);
    const ants = toWords(syn.ants);
    if (words.length || syns.length || ants.length) {
      out.syno.push({ pos: syn.pos || '', words, syns, ants, tran: plain(syn.tran || '') });
    }
  }
  const etyms = j.etym && j.etym.etyms;
  const etymsZh = etyms && etyms.zh;
  if (Array.isArray(etymsZh)) {
    for (const e of etymsZh) {
      const v = plain((e && (e.value || e.desc)) || '');
      if (v && !out.etym.includes(v)) out.etym.push(v);
    }
  }
  for (const r of (j.rel_word && j.rel_word.rels) || []) {
    const rel = r && r.rel;
    if (!rel) continue;
    const words = (rel.words || []).map((w) => ({ w: plain(w.word || ''), tran: plain(w.tran || '') })).filter((w) => w.w);
    if (words.length) out.rel.push({ pos: rel.pos || '', words: words.slice(0, 10) });
  }
  const pairs = (j.blng_sents_part && j.blng_sents_part['sentence-pair']) || [];
  out.examples = pairs.slice(0, 5).map((p) => ({
    en: plain(p.sentence || p['sentence-eng'] || ''),
    zh: plain(p['sentence-translation'] || '')
  })).filter((p) => p.en);
  return out;
}

function parseDictionaryApi(list) {
  const out = { word: '', ukphone: '', usphone: '', ec: [], ee: [], phonetic: '', audio: '' };
  if (!Array.isArray(list) || !list.length) return out;
  const item = list[0];
  out.word = item.word || '';
  out.phonetic = item.phonetic || (item.phonetics || []).map((p) => p.text).find(Boolean) || '';
  const audio = (item.phonetics || []).map((p) => p.audio).find(Boolean);
  if (audio) out.audio = audio;
  for (const m of item.meanings || []) {
    const pos = m.partOfSpeech ? `${m.partOfSpeech}.` : '';
    for (const d of (m.definitions || []).slice(0, 6)) {
      if (!d || !d.definition) continue;
      out.ee.push({
        pos,
        def: d.definition,
        examples: d.example ? [d.example] : [],
        similar: (d.synonyms || []).slice(0, 5)
      });
    }
  }
  return out;
}

/* ============================ 对外：汉语查询 ============================ */

function zdicAudioProxyUrl(u) {
  if (!u) return '';
  return `/api/dict/audio?u=${encodeURIComponent(u)}`;
}

function mergeZhReadings(z, y) {
  const list = [];
  const seen = new Set();
  const push = (r) => {
    if (!r || (!r.pinyin && !r.zhuyin)) return;
    const py = String(r.pinyin || '').replace(/\s+/g, ' ').trim();
    if (!py && r.zhuyin) {
      // 只有注音时尽量补到已有拼音上
      const last = list[list.length - 1];
      if (last && !last.zhuyin) { last.zhuyin = r.zhuyin; return; }
    }
    const key = py.replace(/[\s\-·]+/g, '').toLowerCase();
    if (key && seen.has(key)) {
      const prev = list.find((x) => x.key === key);
      if (prev && !prev.zhuyin && r.zhuyin) prev.zhuyin = r.zhuyin;
      if (prev && !prev.audioList?.length && r.audioList?.length) prev.audioList = r.audioList;
      return;
    }
    if (!key) return;
    seen.add(key);
    list.push({ key, pinyin: py, zhuyin: r.zhuyin || '', audio: r.audio || '', audioList: r.audioList || (r.audio ? [r.audio] : []) });
  };
  // 汉典字头 → 基本解释 → 详细解释 → 有道规范词典，逐个补齐多音字读音
  for (const r of (z && z.head && z.head.readings) || []) push(r);
  for (const r of (z && z.jbjs) || []) push(r);
  for (const r of (z && z.xxjs) || []) push(r);
  for (const r of (y && y.norm) || []) push({ pinyin: r.pinyin, zhuyin: '', audio: '' });
  if (!list.length && y && y.phone) push({ pinyin: y.phone, zhuyin: '', audio: '' });
  return list.slice(0, 8);
}

async function lookupZh(q) {
  const [zdicRes, ydRes] = await Promise.allSettled([
    fetchRaw(`https://www.zdic.net/hans/${encodeURIComponent(q)}`, { timeout: 8000 }),
    fetchRaw(`https://dict.youdao.com/jsonapi?q=${encodeURIComponent(q)}`, { timeout: 7000, as: 'json' })
  ]);
  const zdicOk = zdicRes.status === 'fulfilled' && zdicRes.value;
  const ydOk = ydRes.status === 'fulfilled' && ydRes.value;
  if (zdicRes.status === 'rejected' && ydRes.status === 'rejected') {
    return { query: q, lang: 'zh', empty: true, error: '网络不可用，词典查询失败' };
  }
  let z = null;
  if (zdicOk) { try { z = parseZdic(zdicRes.value, q); } catch { z = null; } }
  let y = { norm: [], normSource: '', gloss: [], baike: '', phone: '' };
  if (ydOk) { try { y = parseYoudaoZh(ydRes.value); } catch { /* 忽略单个来源的解析失败 */ } }

  const isChar = [...q].length === 1;
  const readings = mergeZhReadings(z, y).map((r) => {
    const parts = r.audioList && r.audioList.length ? r.audioList : (r.audio ? [r.audio] : []);
    const urls = parts.map((u) => zdicAudioProxyUrl(u));
    const { key, ...rest } = r;
    return { ...rest, audioUrl: urls.length === 1 ? urls[0] : '', audioUrls: urls };
  });
  const modern = {
    norm: y.norm,
    normSource: y.normSource || '《现代汉语规范词典》',
    basic: (z && z.jbjs) || [],
    guoyu: (z && z.gyjs) || []
  };
  const detail = (z && z.xxjs) || [];
  const detailHasCites = detail.some((r) => r.groups.some((g) => g.items.some((it) => it.cites && it.cites.length)));
  const ancient = {
    detail,
    detailHasCites,
    shuowen: (z && z.shuowen) || [],
    kangxi: (z && z.kangxi) || null,
    yinyun: (z && z.yinyun) || []
  };
  const gloss = {
    hanEng: y.gloss,
    trans: (z && z.trans) || []
  };
  const related = {
    words: (z && z.words) || [],
    chengyu: (z && z.chengyu) || [],
    syn: (z && z.syn) || []
  };
  const baike = y.baike || '';
  const meta = (z && z.head && z.head.meta) || {};
  const metaOut = {};
  for (const k of ['部首', '部外', '总笔画', '统一码', '笔顺', '字形结构', '字形分析']) if (meta[k]) metaOut[k] = meta[k];

  const sources = [];
  if (modern.norm.length) sources.push(`有道 · ${modern.normSource}`);
  if (z) sources.push('汉典');
  if (baike) sources.push('百度百科');

  const result = {
    query: q, lang: 'zh', isChar,
    readings,
    audio: { word: `/api/dict/audio?u=${encodeURIComponent(`https://dict.youdao.com/dictvoice?audio=${encodeURIComponent(q)}&le=zh`)}` },
    meta: metaOut,
    modern, ancient, gloss, related,
    baike,
    sources
  };
  const hasAny = modern.norm.length || modern.basic.length || modern.guoyu.length ||
    ancient.detail.length || ancient.shuowen.length || (ancient.kangxi && ancient.kangxi.paras.length) ||
    gloss.hanEng.length || gloss.trans.length || baike || related.words.length;

  if (hasAny) return result;
  // 兜底：有道 suggest 的简明释义
  try {
    const sug = await fetchRaw(`https://dict.youdao.com/suggest?num=6&ver=3.0&doctype=json&cache=false&le=en&q=${encodeURIComponent(q)}`, { timeout: 5000, as: 'json' });
    const entries = (sug && sug.data && sug.data.entries) || [];
    const fallback = entries.slice(0, 5).map((e) => ({ word: plain(e.entry || ''), meaning: plain(e.explain || '') })).filter((e) => e.meaning);
    if (fallback.length) return { ...result, empty: true, fallback, sources: ['有道词典'] };
  } catch { /* 忽略 */ }
  if (zdicRes.status === 'rejected' && ydRes.status === 'rejected') {
    return { ...result, empty: true, error: '网络不可用，词典查询失败' };
  }
  return { ...result, empty: true };
}

/* ============================ 对外：英语查询 ============================ */

async function lookupEn(q) {
  let y = null, ydFailed = false;
  try {
    const j = await fetchRaw(`https://dict.youdao.com/jsonapi?q=${encodeURIComponent(q)}`, { timeout: 6500, as: 'json' });
    y = parseYoudaoEn(j);
  } catch { ydFailed = true; y = parseYoudaoEn(null); }
  let da = parseDictionaryApi(null);
  let daFailed = false;
  const needFallback = !(y.ec.length || y.ee.length || y.etym.length || y.syno.length);
  if (needFallback) {
    // 有道没有结果（或请求失败）时才去问 dictionaryapi.dev，避免白等超时
    try {
      const list = await fetchRaw(`https://api.dictionaryapi.dev/api/v2/entries/en/${encodeURIComponent(q)}`, { timeout: 4500, as: 'json' });
      da = parseDictionaryApi(list);
    } catch { daFailed = true; }
  }
  if (ydFailed && daFailed) {
    return { query: q, lang: 'en', empty: true, error: '网络不可用，词典查询失败' };
  }
  const usedDictApi = da.ee.length > 0;
  const usedYoudao = !!(y.ec.length || y.ee.length || y.etym.length || y.syno.length || y.rel.length || y.examples.length);
  if (!(y.ec.length || y.ee.length) && usedDictApi) {
    y = {
      ...y,
      word: y.word || da.word,
      ukphone: y.ukphone || da.phonetic,
      usphone: y.usphone || da.phonetic,
      ee: da.ee
    };
  }
  const empty = !(y.ec.length || y.ee.length || y.etym.length || y.syno.length || y.rel.length || y.examples.length);
  if (empty && !y.word) y.word = q;
  const sources = [];
  if (usedYoudao) sources.push('有道词典');
  if (y.ee.length) sources.push(usedDictApi && !usedYoudao ? 'Free Dictionary API' : 'WordNet');
  const audioBase = (type) => `/api/dict/audio?u=${encodeURIComponent(`https://dict.youdao.com/dictvoice?audio=${encodeURIComponent(q)}&type=${type}`)}`;
  return {
    query: q, lang: 'en', headword: y.word || q,
    phonetic: { uk: y.ukphone || '', us: y.usphone || '' },
    audio: { uk: audioBase(1), us: audioBase(2) },
    ec: y.ec, ee: y.ee, syno: y.syno, etym: y.etym, rel: y.rel, examples: y.examples,
    sources, empty
  };
}

/* ============================ 对外入口 ============================ */

export async function lookup(raw) {
  const n = normalizeQuery(raw);
  if (!n.q) { const err = new Error('请输入要查询的字词'); err.status = 400; throw err; }
  const key = n.lang + ':' + n.q.toLowerCase();
  let data = null;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.t < CACHE_TTL) data = hit.data;
  if (!data) {
    data = n.lang === 'en' ? await lookupEn(n.q) : await lookupZh(n.q);
    data.lang = n.lang;
    if (!data.error) {
      if (cache.size >= CACHE_MAX) cache.clear();
      cache.set(key, { t: Date.now(), data });
    }
  }
  const out = { ...data, original: String(raw || '').trim().slice(0, 80) };
  if (n.note) out.note = n.note;
  // 整段短语/长词未被收录时，退而查询其中的首个单词 / 前两个字
  if (out.empty && !out.error) {
    let sub = '';
    if (n.lang === 'en' && /\s/.test(n.q)) sub = n.q.split(/\s+/)[0];
    else if (n.lang === 'zh' && n.q.length > 2) sub = n.q.slice(0, 2);
    if (sub && sub !== n.q) {
      try {
        const subKey = n.lang + ':' + sub.toLowerCase();
        let subData = null;
        const subHit = cache.get(subKey);
        if (subHit && Date.now() - subHit.t < CACHE_TTL) subData = subHit.data;
        if (!subData) {
          subData = n.lang === 'en' ? await lookupEn(sub) : await lookupZh(sub);
          if (!subData.error) {
            if (cache.size >= CACHE_MAX) cache.clear();
            cache.set(subKey, { t: Date.now(), data: subData });
          }
        }
        if (subData && !subData.empty) {
          return {
            ...subData,
            original: out.original,
            note: `未收录「${n.q}」，已改为查询「${sub}」`
          };
        }
      } catch { /* 忽略兜底失败 */ }
    }
  }
  return out;
}

/** 代理播放音频：只允许汉典音频与有道发音接口，避免被当成开放代理 */
export function isAllowedAudioUrl(u) {
  try {
    const url = new URL(u);
    if (url.protocol !== 'https:') return false;
    if (url.hostname === 'img.zdic.net' && url.pathname.startsWith('/audio/')) return true;
    if (url.hostname === 'dict.youdao.com' && url.pathname === '/dictvoice') return true;
    return false;
  } catch { return false; }
}

export async function fetchAudio(u) {
  if (!isAllowedAudioUrl(u)) return null;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 7000);
  try {
    const r = await fetch(u, {
      signal: ctrl.signal,
      headers: { 'User-Agent': UA, 'Referer': 'https://www.zdic.net/', 'Accept': 'audio/mpeg,*/*' }
    });
    if (!r.ok) return null;
    const buf = Buffer.from(await r.arrayBuffer());
    if (!buf.length || buf.length > 1024 * 1024) return null;
    return { buf, type: r.headers.get('content-type') || 'audio/mpeg' };
  } finally {
    clearTimeout(timer);
  }
}
