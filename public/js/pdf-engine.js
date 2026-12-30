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

export async function renderPdfPage(doc, pageNumber, canvas, scale = 1.2, rotation = 0, trim = false) {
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
  if (trim) {
    try {
      const w = canvas.width, h = canvas.height;
      const image = ctx.getImageData(0, 0, w, h);
      const px = image.data;
      // 用四条边采样估计纸张底色，只裁去与底色接近的连续白边。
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
      if (maxX > minX && maxY > minY) {
        const pad = Math.round(14 * dpr);
        minX = Math.max(0, minX - pad); minY = Math.max(0, minY - pad); maxX = Math.min(w - 1, maxX + pad); maxY = Math.min(h - 1, maxY + pad);
        const cw = Math.max(1, maxX - minX + 1), ch = Math.max(1, maxY - minY + 1);
        if (cw < w * 0.985 || ch < h * 0.985) {
          const out = document.createElement('canvas'); out.width = cw; out.height = ch;
          out.getContext('2d').drawImage(canvas, minX, minY, cw, ch, 0, 0, cw, ch);
          canvas.width = cw; canvas.height = ch;
          canvas.style.width = `${Math.floor(cw / dpr)}px`; canvas.style.height = `${Math.floor(ch / dpr)}px`;
          canvas.getContext('2d').drawImage(out, 0, 0);
          return { width: cw / dpr, height: ch / dpr, trimmed: true };
        }
      }
    } catch (err) { console.warn('[pdf] 裁白边失败，保留整页', err); }
  }
  return { width: viewport.width, height: viewport.height };
}

export async function fitWidthScale(doc, pageNumber, containerWidth, rotation = 0) {
  const page = await doc.getPage(pageNumber);
  const viewport = page.getViewport({ scale: 1, rotation });
  return Math.max(0.4, Math.min(3, (containerWidth - 48) / viewport.width));
}
