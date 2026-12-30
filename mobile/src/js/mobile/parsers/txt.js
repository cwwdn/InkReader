// TXT / Markdown 解析（从桌面版 src/parsers/txt.js 移植，解码改用浏览器 TextDecoder）
import { decodeText } from '../util.js';
import { escapeHtml } from './common.js';

let mdInstance = null;
function getMd() {
  if (mdInstance !== false && !mdInstance) {
    try {
      if (typeof window !== 'undefined' && typeof window.markdownit === 'function') {
        mdInstance = window.markdownit({ html: false, linkify: true, breaks: false });
      } else {
        mdInstance = false;
      }
    } catch { mdInstance = false; }
  }
  return mdInstance || null;
}

const CHAPTER_PATTERNS = [
  /^\s*(?:第[零一二三四五六七八九十百千万两〇0-9]+[章节回卷篇集部幕][^\n]{0,60})$/,
  /^\s*(?:Chapter|CHAPTER|Part|PART|Section|SECTION|Book|BOOK)\s+[0-9IVXLCDMivxlcdm一二三四五六七八九十]+[^\n]{0,80}$/,
  /^\s*#{1,3}\s+[^\n]+$/
];

function textToHtml(text, isMarkdown) {
  if (isMarkdown) {
    const md = getMd();
    if (md) return md.render(text);
    // 极简 Markdown 兜底：标题 + 段落 + 粗体
    return text.replace(/\r\n/g, '\n').split(/\n\s*\n/).map((block) => {
      const lines = block.split('\n').filter(Boolean);
      return lines.map((line) => {
        const h = line.match(/^(#{1,6})\s+(.*)$/);
        const safe = escapeHtml(h ? h[2] : line).replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');
        if (h) return `<h${h[1].length}>${safe}</h${h[1].length}>`;
        return `<p>${safe}</p>`;
      }).join('\n');
    }).join('\n');
  }
  const blocks = text.split(/\n\s*\n/);
  return blocks.map(block => {
    const lines = block.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
    if (!lines.length) return '';
    return `<p>${lines.map(escapeHtml).join('<br/>')}</p>`;
  }).join('\n');
}

function splitChapters(text, isMarkdown) {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const marks = [];
  for (let i = 0; i < lines.length; i++) {
    if (CHAPTER_PATTERNS.some(re => re.test(lines[i]))) marks.push(i);
  }
  const usable = marks.length >= 2 && marks[0] < Math.max(40, lines.length * 0.15);
  const sections = [];
  if (usable) {
    for (let k = 0; k < marks.length; k++) {
      const start = marks[k];
      const end = k + 1 < marks.length ? marks[k + 1] : lines.length;
      sections.push(lines.slice(start, end).join('\n').trim());
    }
    const before = lines.slice(0, marks[0]).join('\n').trim();
    if (before) sections.unshift(before);
  } else {
    const chunkSize = 4500;
    let start = 0;
    while (start < lines.length) {
      let end = start;
      let count = 0;
      while (end < lines.length) {
        const len = lines[end].length + 1;
        if (count > 0 && count + len > chunkSize) break;
        count += len;
        end++;
        if (count >= chunkSize) break;
      }
      if (end === start + 1 && lines[start].length > chunkSize * 1.4) {
        const longLine = lines[start];
        const pieces = longLine.match(/[^。！？!?；;]+[。！？!?；;]?/g) || [longLine];
        let buf = '';
        for (const piecesItem of pieces) {
          if (buf && buf.length + piecesItem.length > chunkSize) {
            sections.push(buf.trim());
            buf = '';
          }
          buf += piecesItem;
        }
        if (buf.trim()) sections.push(buf.trim());
        start = end;
        continue;
      }
      if (end < lines.length && end === start + 1 && lines[start].length > chunkSize) {
        const piece = lines[start];
        let cut = chunkSize;
        const m = piece.slice(Math.floor(chunkSize * 0.6), chunkSize).match(/.*[。！？!?；;，,.\s]/);
        if (m) cut = Math.floor(chunkSize * 0.6) + m[0].length;
        sections.push(piece.slice(0, cut).trim());
        lines[start] = piece.slice(cut).trim();
        continue;
      }
      sections.push(lines.slice(start, end).join('\n').trim());
      start = end;
    }
  }
  return sections.filter(Boolean).map((section, index) => {
    const firstLine = section.split('\n')[0].trim().replace(/^#+\s*/, '');
    const title = firstLine && firstLine.length <= 80
      ? firstLine
      : `${usable ? '第 ' : '分段 '}${index + 1}`;
    return { title, html: textToHtml(section, isMarkdown) };
  });
}

export async function parseTxt(fileName, bytes) {
  const isMarkdown = /\.md$/i.test(fileName);
  const text = decodeText(bytes);
  const sections = splitChapters(text, isMarkdown);
  const baseName = String(fileName || '').replace(/\.[^.]+$/, '') || '未命名书籍';
  const chapters = sections.map((sec, i) => ({
    id: `c${i}`,
    index: i,
    spineIndex: i,
    title: sec.title || `第 ${i + 1} 章`,
    selector: '',
    level: 0
  }));
  return {
    type: 'reflowable',
    meta: {
      title: baseName,
      author: '未知作者',
      description: '',
      publisher: '',
      language: 'zh',
      published: '',
      subject: '',
      identifier: ''
    },
    chapters,
    spineCount: chapters.length,
    contents: sections.map(sec => ({ html: sec.html, css: '' })),
    assets: [],
    coverFile: null
  };
}
