import fs from 'node:fs';
import path from 'node:path';
import chardet from 'chardet';
import iconv from 'iconv-lite';
import MarkdownIt from 'markdown-it';

const md = new MarkdownIt({ html: false, linkify: true, breaks: false });

const CHAPTER_PATTERNS = [
  /^\s*(?:第[零一二三四五六七八九十百千万两〇0-9]+[章节回卷篇集部幕][^\n]{0,60})$/,
  /^\s*(?:Chapter|CHAPTER|Part|PART|Section|SECTION|Book|BOOK)\s+[0-9IVXLCDMivxlcdm一二三四五六七八九十]+[^\n]{0,80}$/,
  /^\s*#{1,3}\s+[^\n]+$/
];

function decodeText(buffer) {
  // 优先尝试 UTF-8（带 BOM 或严格解码成功）
  if (buffer[0] === 0xEF && buffer[1] === 0xBB && buffer[2] === 0xBF) {
    return buffer.subarray(3).toString('utf8');
  }
  try {
    const utf8 = new TextDecoder('utf-8', { fatal: true }).decode(buffer);
    if (!utf8.includes('\uFFFD')) return utf8;
  } catch { /* 不是 UTF-8 */ }
  let enc = chardet.detect(buffer) || 'GB18030';
  if (!iconv.encodingExists(enc)) enc = 'GB18030';
  return iconv.decode(buffer, enc);
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function textToHtml(text, isMarkdown) {
  if (isMarkdown) return md.render(text);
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
  // 章节标记太少或过度密集时，退化为按字数均分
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
    // 每章约 4500 字；按段落/换行切分，遇到没有换行的超长整段时按句子或字数硬切
    const chunkSize = 4500;
    let start = 0;
    while (start < lines.length) {
      let end = start;
      let count = 0;
      // 先尽量按整行累加
      while (end < lines.length) {
        const len = lines[end].length + 1;
        if (count > 0 && count + len > chunkSize) break;
        count += len;
        end++;
        if (count >= chunkSize) break;
      }
      // 单行本身超过一章大小：按句号/分号/问叹号切成多段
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
      // 在行内靠近块尾处找一个自然断点，避免把一段话从中间切开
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
    return {
      title,
      html: textToHtml(section, isMarkdown)
    };
  });
}

export async function parseText(filePath, ctx) {
  const isMarkdown = /\.md$/i.test(filePath);
  const buffer = fs.readFileSync(filePath);
  const text = decodeText(buffer);
  const sections = splitChapters(text, isMarkdown);
  const baseName = path.basename(ctx.originalName || filePath, path.extname(ctx.originalName || filePath));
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
    loadSpineChapter: async (i) => ({ html: sections[i]?.html || '', css: '' }),
    coverFile: null,
    destroy: () => {}
  };
}
