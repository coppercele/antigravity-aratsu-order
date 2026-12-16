import { DEFAULT_DEMO_ROWS } from "./config.js?v=18";
import { sanitizePrice, sanitizeQuantity } from "./calculator.js?v=18";

const TESSERACT_CDN = "https://cdn.jsdelivr.net/npm/tesseract.js@5/dist/tesseract.min.js";
const TESSERACT_LANG_PATH = "https://cdn.jsdelivr.net/npm/@tesseract.js-data/eng@1.0.0/4.0.0_best_int";

let tesseractScriptPromise = null;
let workerPoolPromise = null;
let activeProgressCb = null;
let lastProgressMsg = "";

function reportProgress(msg) {
  lastProgressMsg = msg;
  if (activeProgressCb) activeProgressCb(msg);
}

function withTimeout(promise, ms, message) {
  let timerId = null;
  const timeoutPromise = new Promise((_, reject) => {
    timerId = setTimeout(() => reject(new Error(message)), ms);
  });
  return Promise.race([promise, timeoutPromise]).finally(() => {
    if (timerId !== null) clearTimeout(timerId);
  });
}

function clusterPeaks(entries, thresh, minGap) {
  const peaks = [];
  let i = 0;
  while (i < entries.length) {
    if (entries[i].score >= thresh) {
      let j = i;
      let best = entries[i];
      while (j < entries.length && (entries[j].score >= thresh * 0.6 || j - i < 3)) {
        if (entries[j].score > best.score) best = entries[j];
        j++;
      }
      if (peaks.length === 0 || best.pos - peaks[peaks.length - 1].pos >= minGap) {
        peaks.push(best);
      }
      i = j;
    } else {
      i++;
    }
  }
  return peaks;
}

/**
 * Separable local-bright-envelope illumination normalization (removes uneven shadows in O(W*H)).
 */
export function normalizeIllumination(luma, w, h, radius = 10, minPaperBg = 42) {
  const len = w * h;
  const hMax = new Uint8Array(len);
  const localMax = new Uint8Array(len);

  // Horizontal sliding max (±radius)
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      const x0 = Math.max(0, x - radius);
      const x1 = Math.min(w - 1, x + radius);
      let m = 0;
      for (let k = x0; k <= x1; k++) {
        const v = luma[row + k];
        if (v > m) m = v;
      }
      hMax[row + x] = m;
    }
  }

  // Vertical sliding max (±radius)
  for (let y = 0; y < h; y++) {
    const y0 = Math.max(0, y - radius);
    const y1 = Math.min(h - 1, y + radius);
    for (let x = 0; x < w; x++) {
      let m = 0;
      for (let k = y0; k <= y1; k++) {
        const v = hMax[k * w + x];
        if (v > m) m = v;
      }
      localMax[y * w + x] = m;
    }
  }

  const out = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    const bg = localMax[i];
    if (bg < minPaperBg) {
      out[i] = luma[i];
    } else {
      const norm = Math.round((luma[i] / bg) * 235);
      out[i] = norm > 255 ? 255 : norm;
    }
  }
  return out;
}

/**
 * Pure tilt-tolerant ruled-table grid detector operating on a grayscale luma buffer.
 * Returns normalized 0..1000 boxes for table, price candidates, quantity, subtotal, and total.
 */
export function detectTableGridFromLuma(luma, w, h) {
  const emptyResult = {
    detected: false,
    itemRowCount: 0,
    tableBox: null,
    priceColumnCandidates: [],
    priceBoxes: [],
    quantityBoxes: [],
    subtotalBoxes: [],
    totalBox: null,
  };

  if (!luma || w < 80 || h < 80) return emptyResult;

  // 1. Flat-field shadow removal + local-contrast dark-on-paper masks
  const flat = normalizeIllumination(luma, w, h, 10, 42);
  const hmask = new Uint8Array(w * h);
  const vmask = new Uint8Array(w * h);

  for (let y = 5; y < h - 5; y++) {
    const row = y * w;
    for (let x = 5; x < w - 5; x++) {
      const v = flat[row + x];
      const up = flat[(y - 4) * w + x];
      const dn = flat[(y + 4) * w + x];
      if (up > 130 && dn > 130 && up - v > 14 && dn - v > 14) {
        hmask[row + x] = 1;
      }
      const lt = flat[row + x - 4];
      const rt = flat[row + x + 4];
      if (lt > 130 && rt > 130 && lt - v > 14 && rt - v > 14) {
        vmask[row + x] = 1;
      }
    }
  }

  // 2. Tilt-tolerant horizontal line detection
  const hBest = [];
  for (let y = 20; y < h - 20; y++) {
    let bestScore = 0;
    let bestSlope = 0;
    for (let dy = -12; dy <= 12; dy += 3) {
      let cnt = 0;
      for (let x = 10; x < w - 10; x += 2) {
        const yy = Math.round(y + (dy * (x - w / 2)) / w);
        if (yy >= 1 && yy < h - 1) {
          const idx = yy * w + x;
          if (hmask[idx] || hmask[idx - w] || hmask[idx + w]) cnt++;
        }
      }
      if (cnt > bestScore) {
        bestScore = cnt;
        bestSlope = dy;
      }
    }
    hBest.push({ pos: y, score: bestScore, slope: bestSlope });
  }

  const hThresh = ((w - 20) / 2) * 0.45;
  const hPeaks = clusterPeaks(hBest, hThresh, 10).filter(
    (p) => p.pos >= h * 0.12 && p.pos <= h * 0.90
  );

  if (hPeaks.length < 4) return emptyResult;

  // 3. Trim leading/trailing bands lacking vertical border lines (strips isolated underlines like 氏名)
  const bandVHits = [];
  for (let k = 0; k < hPeaks.length - 1; k++) {
    const y0 = Math.round(hPeaks[k].pos + 3);
    const y1 = Math.round(hPeaks[k + 1].pos - 3);
    if (y1 <= y0 + 2) {
      bandVHits.push(0);
      continue;
    }
    const bandH = y1 - y0;
    let hits = 0;
    for (let x = 10; x < w - 10; x++) {
      let colDark = 0;
      for (let y = y0; y < y1; y++) {
        const idx = y * w + x;
        if (vmask[idx] || vmask[idx - 1] || vmask[idx + 1]) colDark++;
      }
      if (colDark >= bandH * 0.55) hits++;
    }
    bandVHits.push(hits);
  }

  let startBand = 0;
  while (startBand < bandVHits.length && bandVHits[startBand] < 4) startBand++;
  let endBand = bandVHits.length;
  while (endBand > startBand && bandVHits[endBand - 1] < 4) endBand--;

  let tableH = hPeaks.slice(startBand, endBand + 1);
  if (tableH.length < 4) return emptyResult;

  // 4. Tilt-tolerant vertical line detection inside trimmed table vertical span
  const topY = tableH[0].pos;
  const botY = tableH[tableH.length - 1].pos;
  const spanY = Math.max(1, botY - topY);
  const midY = (topY + botY) / 2;

  const vBest = [];
  for (let x = 10; x < w - 10; x++) {
    let bestScore = 0;
    let bestSlope = 0;
    for (let dx = -18; dx <= 18; dx += 3) {
      let cnt = 0;
      for (let y = topY; y <= botY; y += 2) {
        const xx = Math.round(x + (dx * (y - midY)) / spanY);
        if (xx >= 1 && xx < w - 1) {
          const idx = y * w + xx;
          if (vmask[idx] || vmask[idx - 1] || vmask[idx + 1]) cnt++;
        }
      }
      if (cnt > bestScore) {
        bestScore = cnt;
        bestSlope = dx;
      }
    }
    vBest.push({ pos: x, score: bestScore, slope: bestSlope });
  }

  const vThresh = (spanY / 2) * 0.45;
  const vLines = clusterPeaks(vBest, vThresh, 12);
  if (vLines.length < 4) return emptyResult;

  const yAtX = (hLine, x) => hLine.pos + (hLine.slope * (x - w / 2)) / w;
  const xAtY = (vLine, y) => vLine.pos + (vLine.slope * (y - midY)) / spanY;

  // Strict band-to-vLine alignment trim (peels off non-table underlines like 氏名 / TEL even under shadows)
  const bandVMatchStatus = (hTop, hBot) => {
    const y0 = Math.round(hTop.pos + 3);
    const y1 = Math.round(hBot.pos - 3);
    const bH = y1 - y0;
    if (bH < 3) return { matched: 0, outerMatched: false };
    let matched = 0;
    let firstMatched = false;
    let lastMatched = false;
    for (let vi = 0; vi < vLines.length; vi++) {
      const vLine = vLines[vi];
      let hits = 0;
      for (let y = y0; y <= y1; y++) {
        const cx = Math.round(xAtY(vLine, y));
        let found = false;
        for (let dx = -2; dx <= 2; dx++) {
          const xx = cx + dx;
          if (xx >= 0 && xx < w && vmask[y * w + xx]) {
            found = true;
            break;
          }
        }
        if (found) hits++;
      }
      if (hits >= bH * 0.45) {
        matched++;
        if (vi === 0) firstMatched = true;
        if (vi === vLines.length - 1) lastMatched = true;
      }
    }
    return { matched, outerMatched: firstMatched && lastMatched };
  };

  const minBandVMatches = Math.max(2, Math.ceil(vLines.length * 0.6));
  while (tableH.length >= 4) {
    const st = bandVMatchStatus(tableH[0], tableH[1]);
    if (st.matched >= minBandVMatches) break;
    tableH = tableH.slice(1);
  }
  while (tableH.length >= 4) {
    const st = bandVMatchStatus(tableH[tableH.length - 2], tableH[tableH.length - 1]);
    if (st.outerMatched && st.matched >= 2) break;
    tableH = tableH.slice(0, -1);
  }
  if (tableH.length < 4) return emptyResult;
  const normY = (y) => Math.max(0, Math.min(1000, Math.round((y / h) * 1000)));
  const normX = (x) => Math.max(0, Math.min(1000, Math.round((x / w) * 1000)));

  const cellBox = (hTop, hBot, vLeft, vRight) => {
    const yMid = (hTop.pos + hBot.pos) / 2;
    const xLeft = xAtY(vLeft, yMid);
    const xRight = xAtY(vRight, yMid);
    const xMid = (xLeft + xRight) / 2;
    const yTop = yAtX(hTop, xMid);
    const yBot = yAtX(hBot, xMid);
    return [normY(yTop), normX(xLeft), normY(yBot), normX(xRight)];
  };

  // Item rows exclude header (band 0) and total row (last band)
  const itemRowCount = tableH.length - 3;
  if (itemRowCount < 1) return emptyResult;

  const numCols = vLines.length - 1;
  const qtyColIdx = numCols - 2;
  const subColIdx = numCols - 1;

  const candidateColIndices = [];
  for (const preferred of [1, 0, 2, 3]) {
    if (preferred < qtyColIdx && !candidateColIndices.includes(preferred)) {
      candidateColIndices.push(preferred);
    }
  }
  for (let c = 0; c < qtyColIdx; c++) {
    if (!candidateColIndices.includes(c)) candidateColIndices.push(c);
  }

  const priceColumnCandidates = candidateColIndices.map((colIdx) => {
    const boxes = [];
    for (let r = 1; r <= itemRowCount; r++) {
      boxes.push(cellBox(tableH[r], tableH[r + 1], vLines[colIdx], vLines[colIdx + 1]));
    }
    return boxes;
  });

  const quantityBoxes = [];
  const subtotalBoxes = [];
  for (let r = 1; r <= itemRowCount; r++) {
    quantityBoxes.push(cellBox(tableH[r], tableH[r + 1], vLines[qtyColIdx], vLines[qtyColIdx + 1]));
    subtotalBoxes.push(cellBox(tableH[r], tableH[r + 1], vLines[subColIdx], vLines[subColIdx + 1]));
  }

  // 5. Total row divider detection inside the bottom band
  const totTop = tableH[tableH.length - 2];
  const totBot = tableH[tableH.length - 1];
  const totY0 = Math.round(totTop.pos + 3);
  const totY1 = Math.round(totBot.pos - 3);
  const totH = Math.max(1, totY1 - totY0);
  const leftBoundX = Math.round(xAtY(vLines[0], totY0) + 12);
  const rightBoundX = Math.round(xAtY(vLines[vLines.length - 1], totY0) - 12);

  let totalDividerX = null;
  let bestTotV = 0;
  for (let x = leftBoundX; x <= rightBoundX; x++) {
    let hits = 0;
    for (let y = totY0; y <= totY1; y++) {
      const idx = y * w + x;
      if (vmask[idx] || vmask[idx - 1] || vmask[idx + 1]) hits++;
    }
    if (hits >= totH * 0.5 && hits > bestTotV) {
      bestTotV = hits;
      totalDividerX = x;
    }
  }

  const fallbackTotLeft = vLines[Math.max(1, vLines.length - 3)];
  const totalLeftLine =
    totalDividerX !== null ? { pos: totalDividerX, slope: 0 } : fallbackTotLeft;
  const totalBox = cellBox(totTop, totBot, totalLeftLine, vLines[vLines.length - 1]);

  const tableBox = cellBox(tableH[0], tableH[tableH.length - 1], vLines[0], vLines[vLines.length - 1]);

  return {
    detected: true,
    itemRowCount,
    tableBox,
    priceColumnCandidates,
    priceBoxes: priceColumnCandidates[0] || [],
    quantityBoxes,
    subtotalBoxes,
    totalBox,
  };
}

/**
 * Downscale sourceCanvas to 320px width and run grid detection.
 */
export function detectTableGridFromCanvas(sourceCanvas) {
  if (!sourceCanvas || !sourceCanvas.width || !sourceCanvas.height) {
    return detectTableGridFromLuma(null, 0, 0);
  }
  const targetW = 320;
  const targetH = Math.max(80, Math.round((sourceCanvas.height * targetW) / sourceCanvas.width));
  const work = document.createElement("canvas");
  work.width = targetW;
  work.height = targetH;
  const ctx = work.getContext("2d", { willReadFrequently: true });
  ctx.drawImage(sourceCanvas, 0, 0, targetW, targetH);

  const { data } = ctx.getImageData(0, 0, targetW, targetH);
  const luma = new Uint8Array(targetW * targetH);
  for (let i = 0, p = 0; i < luma.length; i++, p += 4) {
    luma[i] = (data[p] * 77 + data[p + 1] * 150 + data[p + 2] * 29) >> 8;
  }
  return detectTableGridFromLuma(luma, targetW, targetH);
}

/**
 * 4-quadrant 85th-percentile bilinear plane flattener for cell images (immune to monotonic shadow ramps).
 */
export function flattenCellIllumination(luma, sw, sh) {
  const mx = Math.max(1, sw >> 1);
  const my = Math.max(1, sh >> 1);
  const q85 = (x0, x1, y0, y1) => {
    const vals = [];
    for (let y = y0; y < y1; y++) {
      for (let x = x0; x < x1; x++) {
        vals.push(luma[y * sw + x]);
      }
    }
    if (vals.length === 0) return 200;
    vals.sort((a, b) => a - b);
    return vals[Math.min(vals.length - 1, Math.floor(vals.length * 0.65))] || 200;
  };

  const pTL = q85(0, mx, 0, my);
  const pTR = q85(mx, sw, 0, my);
  const pBL = q85(0, mx, my, sh);
  const pBR = q85(mx, sw, my, sh);

  const out = new Uint8Array(sw * sh);
  for (let y = 0; y < sh; y++) {
    const ty = sh > 1 ? (y - sh * 0.25) / (sh * 0.5) : 0.5;
    for (let x = 0; x < sw; x++) {
      const tx = sw > 1 ? (x - sw * 0.25) / (sw * 0.5) : 0.5;
      const top = pTL * (1 - tx) + pTR * tx;
      const bot = pBL * (1 - tx) + pBR * tx;
      const bg = Math.max(35, Math.min(255, top * (1 - ty) + bot * ty));
      const norm = Math.round((luma[y * sw + x] / bg) * 235);
      out[y * sw + x] = norm > 255 ? 255 : norm;
    }
  }
  return out;
}

/**
 * Pure cell image analyzer: adaptive pencil-friendly thresholding, ruled-line band stripping,
 * speckle removal, empty-cell rejection, and geometric stick-'1' detection.
 */
export function analyzeCellLuma(luma, sw, sh, { isQuantity = false } = {}) {
  const empty = { isEmpty: true, isStickOne: false };
  if (!luma || sw < 4 || sh < 4) return empty;

  const len = sw * sh;
  const flatLuma = flattenCellIllumination(luma, sw, sh);

  const hist = new Uint32Array(256);
  for (let i = 0; i < len; i++) {
    hist[flatLuma[i]]++;
  }

  // 85th-percentile paper background luminance
  let cum = 0;
  let paperBg = 220;
  const target85 = len * 0.85;
  for (let v = 0; v < 256; v++) {
    cum += hist[v];
    if (cum >= target85) {
      paperBg = v;
      break;
    }
  }

  // Minimum luminance inside inner region (excluding 1px rim)
  let minInner = paperBg;
  for (let y = 1; y < sh - 1; y++) {
    for (let x = 1; x < sw - 1; x++) {
      const v = flatLuma[y * sw + x];
      if (v < minInner) minInner = v;
    }
  }
  const maxDiff = paperBg - minInner;
  if (maxDiff < (isQuantity ? 18 : 20)) {
    return empty;
  }

  const diffThresh = isQuantity
    ? Math.max(15, Math.min(paperBg * 0.14, maxDiff * 0.42))
    : Math.max(18, Math.min(paperBg * 0.18, maxDiff * 0.45));

  const ink = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    if (paperBg - flatLuma[i] > diffThresh) {
      ink[i] = 1;
    }
  }

  // Strip ONLY ruled-line bands at outer 3px edges (>=45% dark density across full span)
  const edgeRows = [];
  for (let y = 0; y < Math.min(3, sh); y++) edgeRows.push(y);
  for (let y = Math.max(3, sh - 3); y < sh; y++) edgeRows.push(y);
  for (const y of edgeRows) {
    let rowSum = 0;
    for (let x = 0; x < sw; x++) rowSum += ink[y * sw + x];
    if (rowSum >= sw * 0.45) {
      for (let x = 0; x < sw; x++) ink[y * sw + x] = 0;
    }
  }

  const edgeCols = [];
  for (let x = 0; x < Math.min(3, sw); x++) edgeCols.push(x);
  for (let x = Math.max(3, sw - 3); x < sw; x++) edgeCols.push(x);
  for (const x of edgeCols) {
    let colSum = 0;
    for (let y = 0; y < sh; y++) colSum += ink[y * sw + x];
    if (colSum >= sh * 0.45) {
      for (let y = 0; y < sh; y++) ink[y * sw + x] = 0;
    }
  }

  // Remove isolated 1px speckles (0 dark 8-neighbors)
  const cleaned = new Uint8Array(ink);
  for (let y = 0; y < sh; y++) {
    for (let x = 0; x < sw; x++) {
      const idx = y * sw + x;
      if (!ink[idx]) continue;
      let nb = 0;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          if (dx === 0 && dy === 0) continue;
          const ny = y + dy;
          const nx = x + dx;
          if (ny >= 0 && ny < sh && nx >= 0 && nx < sw && ink[ny * sw + nx]) {
            nb++;
          }
        }
      }
      if (nb === 0) cleaned[idx] = 0;
    }
  }

  // Compute tight ink bounding box & row statistics
  let inkCount = 0;
  let minIx = sw;
  let minIy = sh;
  let maxIx = -1;
  let maxIy = -1;
  let rowsWithInk = 0;
  let maxRowInkWidth = 0;

  for (let y = 0; y < sh; y++) {
    let rowMinX = sw;
    let rowMaxX = -1;
    for (let x = 0; x < sw; x++) {
      if (cleaned[y * sw + x]) {
        inkCount++;
        if (x < minIx) minIx = x;
        if (x > maxIx) maxIx = x;
        if (y < minIy) minIy = y;
        if (y > maxIy) maxIy = y;
        if (x < rowMinX) rowMinX = x;
        if (x > rowMaxX) rowMaxX = x;
      }
    }
    if (rowMaxX >= rowMinX) {
      rowsWithInk++;
      const rw = rowMaxX - rowMinX + 1;
      if (rw > maxRowInkWidth) maxRowInkWidth = rw;
    }
  }

  const inkH = maxIy - minIy + 1;
  const inkW = maxIx - minIx + 1;
  if (inkCount < Math.max(5, Math.round(len * 0.004)) || inkH < sh * 0.28 || inkW < 1) {
    return empty;
  }

  const aspectRatio = inkH / Math.max(1, inkW);
  const rowCoverage = rowsWithInk / Math.max(1, inkH);
  const centerXRatio = (minIx + maxIx) / 2 / sw;

  const isStickOne =
    isQuantity &&
    inkH >= sh * 0.35 &&
    aspectRatio >= 2.3 &&
    rowCoverage >= 0.72 &&
    maxRowInkWidth <= Math.max(4, inkH * 0.40) &&
    centerXRatio >= 0.15 &&
    centerXRatio <= 0.85;

  return {
    isEmpty: false,
    paperBg,
    minInner,
    flatLuma,
    ink: cleaned,
    sw,
    sh,
    minIx,
    minIy,
    inkW,
    inkH,
    inkCount,
    aspectRatio,
    rowCoverage,
    maxRowInkWidth,
    centerXRatio,
    isStickOne,
  };
}

/**
 * Crop a cell, strip ruled borders, detect blank cells, and upscale to black-on-white.
 */
function prepareCellForOcr(sourceCanvas, box, { insetX = 0.12, insetY = 0.12, isQuantity = false } = {}) {
  if (!sourceCanvas || !box) return { isEmpty: true, canvas: null, analysis: null };
  const [ymin, xmin, ymax, xmax] = box;
  const rawX = (xmin / 1000) * sourceCanvas.width;
  const rawY = (ymin / 1000) * sourceCanvas.height;
  const rawW = ((xmax - xmin) / 1000) * sourceCanvas.width;
  const rawH = ((ymax - ymin) / 1000) * sourceCanvas.height;

  const padX = rawW * insetX;
  const padY = rawH * insetY;
  const sx = Math.max(0, Math.round(rawX + padX));
  const sy = Math.max(0, Math.round(rawY + padY));
  const sw = Math.max(4, Math.round(rawW - padX * 2));
  const sh = Math.max(4, Math.round(rawH - padY * 2));

  const crop = document.createElement("canvas");
  crop.width = sw;
  crop.height = sh;
  const ctx = crop.getContext("2d", { willReadFrequently: true });
  ctx.drawImage(sourceCanvas, sx, sy, sw, sh, 0, 0, sw, sh);

  const { data } = ctx.getImageData(0, 0, sw, sh);
  const len = sw * sh;
  const luma = new Uint8Array(len);
  for (let i = 0, p = 0; i < len; i++, p += 4) {
    luma[i] = (data[p] * 77 + data[p + 1] * 150 + data[p + 2] * 29) >> 8;
  }

  const analysis = analyzeCellLuma(luma, sw, sh, { isQuantity });
  if (analysis.isEmpty) {
    return { isEmpty: true, canvas: null, analysis };
  }

  let { ink, minIx, minIy, inkW, inkH, inkCount, paperBg, minInner, flatLuma } = analysis;

  if (!isQuantity) {
    // Smooth contrast-stretched grayscale preserves italic curves & commas on printed prices
    const x0 = Math.max(0, minIx - 2);
    const y0 = Math.max(0, minIy - 2);
    const x1 = Math.min(sw, minIx + inkW + 2);
    const y1 = Math.min(sh, minIy + inkH + 2);
    const cw = Math.max(1, x1 - x0);
    const ch = Math.max(1, y1 - y0);

    const gray = document.createElement("canvas");
    gray.width = cw;
    gray.height = ch;
    const gCtx = gray.getContext("2d");
    const outImg = gCtx.createImageData(cw, ch);
    const low = minInner;
    const high = Math.max(low + 20, Math.round(paperBg * 0.92));
    const span = high - low;

    for (let y = 0; y < ch; y++) {
      for (let x = 0; x < cw; x++) {
        const v = flatLuma[(y0 + y) * sw + (x0 + x)];
        const stretched = v <= low ? 0 : v >= high ? 255 : Math.round(((v - low) * 255) / span);
        const p = (y * cw + x) * 4;
        outImg.data[p] = stretched;
        outImg.data[p + 1] = stretched;
        outImg.data[p + 2] = stretched;
        outImg.data[p + 3] = 255;
      }
    }
    gCtx.putImageData(outImg, 0, 0);

    const targetInkH = 52;
    const scale = Math.max(1, targetInkH / Math.max(1, inkH));
    const pad = 18;
    const out = document.createElement("canvas");
    out.width = Math.round(cw * scale + pad * 2);
    out.height = Math.round(ch * scale + pad * 2);
    const outCtx = out.getContext("2d");
    outCtx.fillStyle = "#ffffff";
    outCtx.fillRect(0, 0, out.width, out.height);
    outCtx.imageSmoothingEnabled = true;
    outCtx.drawImage(gray, pad, pad, Math.round(cw * scale), Math.round(ch * scale));

    return { isEmpty: false, canvas: out, analysis };
  }

  // Gently thicken very thin strokes in small quantity crops before upscaling
  const density = inkCount / Math.max(1, inkW * inkH);
  if (isQuantity && (inkW <= 4 || density < 0.22) && (sw <= 48 || inkW <= 4)) {
    const dilated = new Uint8Array(ink);
    for (let y = minIy; y < minIy + inkH; y++) {
      for (let x = minIx; x < minIx + inkW; x++) {
        if (!ink[y * sw + x]) continue;
        if (x > 0) dilated[y * sw + x - 1] = 1;
        if (x < sw - 1) dilated[y * sw + x + 1] = 1;
        if (y > 0) dilated[(y - 1) * sw + x] = 1;
        if (y < sh - 1) dilated[(y + 1) * sw + x] = 1;
      }
    }
    ink = dilated;
  }

  // Render tight ink region as crisp black-on-white onto upscaled padded canvas
  const bw = document.createElement("canvas");
  bw.width = inkW;
  bw.height = inkH;
  const bwCtx = bw.getContext("2d");
  const outImg = bwCtx.createImageData(inkW, inkH);
  for (let y = 0; y < inkH; y++) {
    for (let x = 0; x < inkW; x++) {
      const val = ink[(minIy + y) * sw + (minIx + x)] ? 0 : 255;
      const p = (y * inkW + x) * 4;
      outImg.data[p] = val;
      outImg.data[p + 1] = val;
      outImg.data[p + 2] = val;
      outImg.data[p + 3] = 255;
    }
  }
  bwCtx.putImageData(outImg, 0, 0);

  const targetInkH = 44;
  const scale = Math.max(1, targetInkH / inkH);
  const pad = 14;
  const out = document.createElement("canvas");
  out.width = Math.round(inkW * scale + pad * 2);
  out.height = Math.round(inkH * scale + pad * 2);
  const outCtx = out.getContext("2d");
  outCtx.fillStyle = "#ffffff";
  outCtx.fillRect(0, 0, out.width, out.height);
  outCtx.imageSmoothingEnabled = false;
  outCtx.drawImage(bw, pad, pad, Math.round(inkW * scale), Math.round(inkH * scale));

  return { isEmpty: false, canvas: out, analysis };
}

function loadTesseractScript() {
  if (typeof window !== "undefined" && window.Tesseract) {
    return Promise.resolve(window.Tesseract);
  }
  if (tesseractScriptPromise) return tesseractScriptPromise;

  const loadPromise = new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = TESSERACT_CDN;
    script.async = true;
    script.onload = () => {
      if (window.Tesseract) resolve(window.Tesseract);
      else reject(new Error("Tesseract.js failed to initialize."));
    };
    script.onerror = () => {
      reject(new Error("Tesseract.js script failed to load."));
    };
    document.head.appendChild(script);
  });

  tesseractScriptPromise = withTimeout(
    loadPromise,
    15000,
    "OCRスクリプトの読込がタイムアウトしました"
  ).catch((err) => {
    tesseractScriptPromise = null;
    throw err;
  });

  return tesseractScriptPromise;
}

async function createOcrWorker(
  Tesseract,
  onLog,
  { langPath = TESSERACT_LANG_PATH, timeoutMs = 20000 } = {}
) {
  let timedOut = false;
  const workerPromise = new Promise((resolve, reject) => {
    let settled = false;
    const opts = {
      logger: onLog,
      errorHandler: (err) => {
        if (!settled) {
          settled = true;
          reject(err instanceof Error ? err : new Error(String(err || "OCR worker error")));
        }
        return err;
      },
    };
    if (langPath) opts.langPath = langPath;

    Tesseract.createWorker("eng", 1, opts)
      .then((w) => {
        if (timedOut) {
          w.terminate?.().catch?.(() => {});
          return;
        }
        if (!settled) {
          settled = true;
          w._lastParamsKey = "";
          resolve(w);
        }
      })
      .catch((err) => {
        if (!settled) {
          settled = true;
          reject(err);
        }
      });
  });

  return withTimeout(
    workerPromise,
    timeoutMs,
    "OCRエンジンの起動がタイムアウトしました"
  ).catch((err) => {
    timedOut = true;
    throw err;
  });
}

async function createFastWorker(Tesseract, onLog) {
  try {
    return await createOcrWorker(Tesseract, onLog, {
      langPath: TESSERACT_LANG_PATH,
      timeoutMs: 20000,
    });
  } catch {
    return await createOcrWorker(Tesseract, onLog, {
      langPath: null,
      timeoutMs: 20000,
    });
  }
}

async function getWorkerPool(onProgress) {
  if (onProgress) activeProgressCb = onProgress;
  if (workerPoolPromise) {
    if (onProgress && lastProgressMsg) onProgress(lastProgressMsg);
    return workerPoolPromise;
  }

  workerPoolPromise = (async () => {
    reportProgress("OCRエンジン読込中...");
    const Tesseract = await loadTesseractScript();
    const isIOS = typeof navigator !== "undefined" && /iP(hone|ad|od)/i.test(navigator.userAgent);
    const cores = typeof navigator !== "undefined" ? navigator.hardwareConcurrency || 4 : 4;
    const targetPoolSize = isIOS ? 1 : Math.min(3, Math.max(2, cores >= 6 ? 3 : 2));

    let reportedPct = -1;
    const onLog = (m) => {
      if (!m || !m.status) return;
      if (m.status === "loading tesseract core") {
        reportProgress("OCRコア読込中...");
      } else if (m.status === "initializing tesseract") {
        reportProgress("OCR初期化中...");
      } else if (m.status === "loading language traineddata") {
        const pct = Math.round((m.progress || 0) * 100);
        if (pct !== reportedPct) {
          reportedPct = pct;
          reportProgress(`OCR辞書読込中 ${pct}%`);
        }
      }
    };

    // Start Worker #1 alone first so first scan begins immediately without IndexedDB/WASM contention
    const firstWorker = await createFastWorker(Tesseract, onLog);
    lastProgressMsg = "";
    const idle = [firstWorker];
    const waiters = [];

    const acquire = () => {
      if (idle.length > 0) return Promise.resolve(idle.pop());
      return new Promise((resolve) => waiters.push(resolve));
    };

    const release = (worker) => {
      if (waiters.length > 0) {
        const next = waiters.shift();
        next(worker);
      } else {
        idle.push(worker);
      }
    };

    // Lazily spawn remaining worker(s) sequentially in background after dictionary is cached
    if (targetPoolSize > 1) {
      (async () => {
        for (let i = 1; i < targetPoolSize; i++) {
          try {
            const extraWorker = await createFastWorker(Tesseract);
            release(extraWorker);
          } catch {
            break;
          }
        }
      })();
    }

    return {
      size: targetPoolSize,
      async run(taskFn) {
        const worker = await acquire();
        let failed = false;
        try {
          return await taskFn(worker);
        } catch (err) {
          failed = true;
          workerPoolPromise = null;
          worker.terminate?.().catch?.(() => {});
          throw err;
        } finally {
          if (!failed) {
            release(worker);
          }
        }
      },
    };
  })().catch((err) => {
    lastProgressMsg = "";
    workerPoolPromise = null;
    throw err;
  });

  return workerPoolPromise;
}

/**
 * Pre-warm the Local OCR worker pool in the background.
 */
export function prewarmLocalOcr() {
  getWorkerPool(null).catch(() => {
    // Ignore offline errors during background pre-warm
  });
}

async function recognizeDigits(worker, canvas, { psm = "7", whitelist = "0123456789" } = {}) {
  const key = `${psm}|${whitelist}`;
  if (worker._lastParamsKey !== key) {
    await withTimeout(
      worker.setParameters({
        tessedit_pageseg_mode: psm,
        tessedit_char_whitelist: whitelist,
      }),
      10000,
      "OCR認識がタイムアウトしました"
    );
    worker._lastParamsKey = key;
  }
  const { data } = await withTimeout(
    worker.recognize(canvas),
    10000,
    "OCR認識がタイムアウトしました"
  );
  return (data?.text || "").trim();
}

/**
 * Parse OCR text for printed unit prices, preferring comma-grouped numbers and rejecting bogus values.
 */
export function parseOcrPrice(rawText) {
  if (!rawText) return 0;
  const normalized = String(rawText).replace(/\s+/g, "").trim();
  const commaMatch = normalized.match(/\d{1,3}(?:,\d{3})+/);
  const price = sanitizePrice(commaMatch ? commaMatch[0] : normalized);
  return price > 500000 ? 0 : price;
}

/**
 * Browser-side Local OCR: detects table grid, reads printed prices & handwritten quantities in parallel.
 */
export async function scanLocalOcr({ canvas, previousRows, lockedPrices, onProgress, onGridDetected } = {}) {
  const grid = detectTableGridFromCanvas(canvas);
  if (!grid.detected) {
    return {
      engine: "local",
      tableDetected: false,
      title: "",
      tableBox: null,
      rows: [],
      totalBox: null,
    };
  }

  if (typeof onGridDetected === "function") {
    onGridDetected(grid);
  }

  const rowCount = grid.itemRowCount;
  const getLabel = (idx) =>
    previousRows && previousRows.length === rowCount && previousRows[idx]?.label
      ? previousRows[idx].label
      : `品目 ${idx + 1}`;

  const hasLockedPrices =
    Array.isArray(lockedPrices) &&
    lockedPrices.length === rowCount &&
    lockedPrices.some((p) => sanitizePrice(p) > 0);

  // Prepare price cells only if not locked
  const pricePrepsByCol = hasLockedPrices
    ? null
    : grid.priceColumnCandidates.map((colBoxes) =>
        colBoxes.map((box) =>
          prepareCellForOcr(canvas, box, { insetX: 0.10, insetY: 0.13, isQuantity: false })
        )
      );

  // Prepare quantity cells up front (instant blank & stick-1 detection)
  const qtyPreps = grid.quantityBoxes.map((box) =>
    prepareCellForOcr(canvas, box, { insetX: 0.13, insetY: 0.11, isQuantity: true })
  );

  const qtyResults = new Array(rowCount).fill(0);
  const qtyTodoIndices = [];

  for (let r = 0; r < rowCount; r++) {
    const prep = qtyPreps[r];
    if (prep.isEmpty) {
      qtyResults[r] = 0;
      continue;
    }
    const { analysis } = prep;
    if (
      analysis.isStickOne &&
      analysis.aspectRatio >= 2.6 &&
      analysis.maxRowInkWidth <= Math.max(3, analysis.inkH * 0.35)
    ) {
      qtyResults[r] = 1;
      continue;
    }
    qtyTodoIndices.push(r);
  }

  const needPriceOcr = !hasLockedPrices && pricePrepsByCol.some((col) => col.some((p) => !p.isEmpty));
  const needQtyOcr = qtyTodoIndices.length > 0;

  let pool = null;
  if (needPriceOcr || needQtyOcr) {
    try {
      pool = await getWorkerPool(onProgress);
    } catch {
      // Graceful offline fallback: keep detected table geometry with editable rows
      const fallbackRows = Array.from({ length: rowCount }, (_, idx) => {
        const prev = previousRows?.[idx] || DEFAULT_DEMO_ROWS[idx];
        return {
          label: getLabel(idx),
          unitPrice: hasLockedPrices ? sanitizePrice(lockedPrices[idx]) : sanitizePrice(prev?.unitPrice),
          quantity: qtyResults[idx] || sanitizeQuantity(prev?.quantity),
          priceBox: grid.priceBoxes[idx] || null,
          quantityBox: grid.quantityBoxes[idx],
          subtotalBox: grid.subtotalBoxes[idx],
        };
      });
      return {
        engine: "local",
        tableDetected: true,
        ocrFallbackNote: true,
        usedLockedPrices: hasLockedPrices,
        title: "ローカル表検出（オフライン）",
        tableBox: grid.tableBox,
        rows: fallbackRows,
        totalBox: grid.totalBox,
      };
    }
  }

  // Unit prices: locked fast-path or parallel OCR
  let chosenPriceCol = grid.priceColumnCandidates[0] || [];
  if (hasLockedPrices && grid.priceColumnCandidates.length > 1) {
    let bestNonEmpty = -1;
    for (const colBoxes of grid.priceColumnCandidates) {
      let nonEmpty = 0;
      for (const box of colBoxes) {
        const prep = prepareCellForOcr(canvas, box, { insetX: 0.10, insetY: 0.13, isQuantity: false });
        if (!prep.isEmpty) nonEmpty++;
      }
      if (nonEmpty > bestNonEmpty) {
        bestNonEmpty = nonEmpty;
        chosenPriceCol = colBoxes;
      }
    }
  }
  let unitPrices = hasLockedPrices
    ? lockedPrices.map((p) => sanitizePrice(p))
    : new Array(rowCount).fill(0);

  if (!hasLockedPrices && pool) {
    // Prioritize columns where at least half of rows are non-empty (skip blank サイズ column first)
    const minNonEmpty = Math.ceil(rowCount * 0.5);
    const orderedCols = pricePrepsByCol
      .map((preps, idx) => ({
        preps,
        colBoxes: grid.priceColumnCandidates[idx],
        nonEmpty: preps.filter((p) => !p.isEmpty).length,
        order: idx,
      }))
      .sort((a, b) => {
        const aRich = a.nonEmpty >= minNonEmpty ? 1 : 0;
        const bRich = b.nonEmpty >= minNonEmpty ? 1 : 0;
        if (aRich !== bRich) return bRich - aRich;
        return a.order - b.order;
      });

    let bestValidCount = -1;
    for (const col of orderedCols) {
      if (onProgress) onProgress("単価を並列読取中...");

      const parsed = await Promise.all(
        col.preps.map((prep) => {
          if (prep.isEmpty) return Promise.resolve(0);
          return pool.run(async (worker) => {
            let text = await recognizeDigits(worker, prep.canvas, {
              psm: "7",
              whitelist: "0123456789,",
            });
            let price = parseOcrPrice(text);
            if (price === 0) {
              text = await recognizeDigits(worker, prep.canvas, {
                psm: "8",
                whitelist: "0123456789,",
              });
              price = parseOcrPrice(text);
            }
            return price;
          });
        })
      );

      const validCount = parsed.filter((p) => p >= 50 && p <= 500000).length;
      if (validCount > bestValidCount) {
        bestValidCount = validCount;
        unitPrices = parsed;
        chosenPriceCol = col.colBoxes;
      }
      if (validCount >= Math.ceil(rowCount * 0.65)) break;
    }
  }

  // Quantities: parallel OCR for remaining non-empty, non-stick-1 cells
  if (needQtyOcr && pool) {
    if (onProgress) onProgress("数量を並列読取中...");
    await Promise.all(
      qtyTodoIndices.map((r) =>
        pool.run(async (worker) => {
          const prep = qtyPreps[r];
          const { analysis } = prep;
          const psmOrder = analysis.inkW <= analysis.inkH * 1.15 ? ["10", "8"] : ["8", "7"];
          let text = "";
          for (const psm of psmOrder) {
            text = await recognizeDigits(worker, prep.canvas, {
              psm,
              whitelist: "0123456789",
            });
            if (text) break;
          }
          let qty = sanitizeQuantity(text);
          if (qty > 99) {
            qty = sanitizeQuantity(text.slice(0, 1));
          }
          if (qty === 0 && analysis.isStickOne) {
            qty = 1;
          }
          qtyResults[r] = qty;
        })
      )
    );
  }

  const rows = Array.from({ length: rowCount }, (_, idx) => ({
    label: getLabel(idx),
    unitPrice: unitPrices[idx] ?? 0,
    quantity: qtyResults[idx] ?? 0,
    quantityBox: grid.quantityBoxes[idx],
    subtotalBox: grid.subtotalBoxes[idx],
    priceBox: chosenPriceCol[idx] || null,
  }));

  return {
    engine: "local",
    tableDetected: true,
    usedLockedPrices: hasLockedPrices,
    title: hasLockedPrices ? "ローカルOCR（単価ロック）" : "ローカルOCR 読み取り結果",
    tableBox: grid.tableBox,
    rows,
    totalBox: grid.totalBox,
  };
}
