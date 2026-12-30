import * as pdfjsLib from '/vendor/pdfjs/pdf.mjs';

pdfjsLib.GlobalWorkerOptions.workerSrc = '/vendor/pdfjs/pdf.worker.min.mjs';

export async function openPdf(url) {
  return pdfjsLib.getDocument({
    url,
    cMapUrl: '/vendor/pdfjs-cmaps/',
    cMapPacked: true,
    standardFontDataUrl: '/vendor/pdfjs-fonts/',
    useSystemFonts: true
  }).promise;
}

function cropCanvas(canvas, sx, sy, cw, ch, dpr) {
  const out = document.createElement('canvas'); out.width = cw; out.height = ch;
  out.getContext('2d').drawImage(canvas, sx, sy, cw, ch, 0, 0, cw, ch);
  canvas.width = cw; canvas.height = ch;
  canvas.style.width = `${Math.floor(cw / dpr)}px`; canvas.style.height = `${Math.floor(ch / dpr)}px`;
  canvas.getContext('2d').drawImage(out, 0, 0);
}

export async function renderPdfPage(doc, pageNumber, canvas, scale = 1.2, rotation = 0, trim = false, manualCrop = null) {
  const page = await doc.getPage(pageNumber);
  let viewport = page.getViewport({ scale, rotation });
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  canvas.width = Math.floor(viewport.width * dpr);
  canvas.height = Math.floor(viewport.height * dpr);
  canvas.style.width = `${Math.floor(viewport.width)}px`;
  canvas.style.height = `${Math.floor(viewport.height)}px`;
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  await page.render({ canvasContext: ctx, viewport }).promise;
  let result = null;
  if (trim) {
    try {
      const w = canvas.width, h = canvas.height;
      const image = ctx.getImageData(0, 0, w, h);
      const px = image.data;
      const candidates = [];
      // 候选 A：扫描连续亮色区域（适合“灰格背景 + 白色内页”的扫描版）。
      // 普通白纸黑字的结果接近整页，不会误裁正文。
      {
        const bright = (i) => (px[i] + px[i + 1] + px[i + 2]) / 3 > 232;
        let minX = w, maxX = -1, minY = h, maxY = -1, rowHits = 0, colHits = 0;
        for (let y = 0; y < h; y++) {
          let run = 0, best = 0;
          for (let x = 0; x < w; x++) {
            if (bright((y * w + x) * 4)) { run++; if (run > best) best = run; }
            else run = 0;
          }
          if (best > w * 0.25) { rowHits++; if (y < minY) minY = y; if (y > maxY) maxY = y; }
        }
        for (let x = 0; x < w; x++) {
          let run = 0, best = 0;
          for (let y = 0; y < h; y++) {
            if (bright((y * w + x) * 4)) { run++; if (run > best) best = run; }
            else run = 0;
          }
          if (best > h * 0.25) { colHits++; if (x < minX) minX = x; if (x > maxX) maxX = x; }
        }
        if (rowHits > h * 0.15 && colHits > w * 0.15 && maxX > minX && maxY > minY) {
          candidates.push({ minX, minY, maxX, maxY, pad: 0 });
        }
      }
      // 候选 B：估计四条边底色，裁到与底色明显不同的内容包围盒（适合普通白边文字页）。
      let br = 0, bg = 0, bb = 0, bn = 0;
      const step = Math.max(1, Math.floor(Math.min(w, h) / 80));
      for (let x = 0; x < w; x += step) for (const y of [0, h - 1]) { const i = (y * w + x) * 4; br += px[i]; bg += px[i + 1]; bb += px[i + 2]; bn++; }
      for (let y = 0; y < h; y += step) for (const x of [0, w - 1]) { const i = (y * w + x) * 4; br += px[i]; bg += px[i + 1]; bb += px[i + 2]; bn++; }
      br /= bn; bg /= bn; bb /= bn;
      let minX = w, minY = h, maxX = -1, maxY = -1;
      const stride = w > 1600 ? 2 : 1;
      for (let y = 0; y < h; y += stride) {
        for (let x = 0; x < w; x += stride) {
          const i = (y * w + x) * 4;
          if (Math.abs(px[i] - br) + Math.abs(px[i + 1] - bg) + Math.abs(px[i + 2] - bb) > 34) {
            if (x < minX) minX = x; if (x > maxX) maxX = x; if (y < minY) minY = y; if (y > maxY) maxY = y;
          }
        }
      }
      if (maxX > minX && maxY > minY) candidates.push({ minX, minY, maxX, maxY, pad: Math.round(14 * dpr) });
      // 选择有效候选里面积最小的裁剪框；若都不能明显缩小页面则保留整页。
      let best = null;
      for (const item of candidates) {
        const x0 = Math.max(0, item.minX - item.pad), y0 = Math.max(0, item.minY - item.pad);
        const x1 = Math.min(w - 1, item.maxX + item.pad), y1 = Math.min(h - 1, item.maxY + item.pad);
        const cw = Math.max(1, x1 - x0 + 1), ch = Math.max(1, y1 - y0 + 1);
        if (cw >= w * 0.985 && ch >= h * 0.985) continue;
        const area = cw * ch;
        if (!best || area < best.area) best = { x0, y0, cw, ch, area };
      }
      if (best) {
        cropCanvas(canvas, best.x0, best.y0, best.cw, best.ch, dpr);
        result = { width: best.cw / dpr, height: best.ch / dpr, trimmed: true };
      }
    } catch (err) { console.warn('[pdf] 裁白边失败，保留整页', err); }
  }
  if (manualCrop) {
    const p = (v) => Math.max(0, Math.min(45, Number(v) || 0)) / 100;
    const left = p(manualCrop.left), right = p(manualCrop.right), top = p(manualCrop.top), bottom = p(manualCrop.bottom);
    if (left + right < 0.9 && top + bottom < 0.9 && (left || right || top || bottom)) {
      const sx = Math.round(canvas.width * left), sy = Math.round(canvas.height * top);
      const cw = Math.max(1, Math.min(canvas.width - sx, Math.round(canvas.width * (1 - left - right))));
      const ch = Math.max(1, Math.min(canvas.height - sy, Math.round(canvas.height * (1 - top - bottom))));
      if (cw < canvas.width || ch < canvas.height) {
        cropCanvas(canvas, sx, sy, cw, ch, dpr);
        result = { width: cw / dpr, height: ch / dpr, trimmed: true };
      }
    }
  }
  return result || { width: viewport.width, height: viewport.height };
}

export async function fitWidthScale(doc, pageNumber, containerWidth, rotation = 0) {
  const page = await doc.getPage(pageNumber);
  const viewport = page.getViewport({ scale: 1, rotation });
  return Math.max(0.4, Math.min(3, (containerWidth - 48) / viewport.width));
}
