import { DEFAULT_DEMO_ROWS } from "./config.js";
import { sanitizePrice, sanitizeQuantity } from "./calculator.js";

/**
 * Lightweight client-side table rectangle detector using adaptive dark-pixel projections.
 * Returns [ymin, xmin, ymax, xmax] normalized to 0..1000.
 */
export function detectTableBoxOnCanvas(sourceCanvas) {
  const fallback = [260, 60, 740, 940];
  if (!sourceCanvas || !sourceCanvas.width || !sourceCanvas.height) {
    return fallback;
  }

  const targetW = 320;
  const scale = targetW / sourceCanvas.width;
  const targetH = Math.max(60, Math.round(sourceCanvas.height * scale));

  const work = document.createElement("canvas");
  work.width = targetW;
  work.height = targetH;
  const ctx = work.getContext("2d", { willReadFrequently: true });
  ctx.drawImage(sourceCanvas, 0, 0, targetW, targetH);

  const { data } = ctx.getImageData(0, 0, targetW, targetH);
  const luma = new Uint8Array(targetW * targetH);
  let sumLuma = 0;
  for (let i = 0, p = 0; i < luma.length; i++, p += 4) {
    const v = (data[p] * 77 + data[p + 1] * 150 + data[p + 2] * 29) >> 8;
    luma[i] = v;
    sumLuma += v;
  }
  const meanLuma = sumLuma / luma.length;
  const darkThresh = Math.max(40, meanLuma * 0.72);

  // Horizontal and vertical dark-pixel counts
  const rowCounts = new Int32Array(targetH);
  const colCounts = new Int32Array(targetW);

  for (let y = 0; y < targetH; y++) {
    const rowOffset = y * targetW;
    for (let x = 0; x < targetW; x++) {
      if (luma[rowOffset + x] < darkThresh) {
        rowCounts[y]++;
        colCounts[x]++;
      }
    }
  }

  // Find candidate horizontal ruled lines (at least 35% of width)
  const minRowPixels = targetW * 0.35;
  const lineYs = [];
  for (let y = Math.floor(targetH * 0.08); y < Math.floor(targetH * 0.92); y++) {
    if (rowCounts[y] >= minRowPixels) {
      lineYs.push(y);
    }
  }

  // Find candidate vertical ruled lines (at least 25% of height)
  const minColPixels = targetH * 0.25;
  const lineXs = [];
  for (let x = Math.floor(targetW * 0.03); x < Math.floor(targetW * 0.97); x++) {
    if (colCounts[x] >= minColPixels) {
      lineXs.push(x);
    }
  }

  if (lineYs.length < 2 || lineXs.length < 2) {
    return fallback;
  }

  const ymin = Math.round((lineYs[0] / targetH) * 1000);
  const ymax = Math.round((lineYs[lineYs.length - 1] / targetH) * 1000);
  const xmin = Math.round((lineXs[0] / targetW) * 1000);
  const xmax = Math.round((lineXs[lineXs.length - 1] / targetW) * 1000);

  if (ymax - ymin < 140 || xmax - xmin < 250) {
    return fallback;
  }

  return [ymin, xmin, ymax, xmax];
}

/**
 * Local Demo / Manual-correction OCR fallback.
 * Aligns editable rows to the detected table box so the user can test and adjust quantities immediately.
 */
export function scanLocalDemo({ canvas, previousRows }) {
  const tableBox = detectTableBoxOnCanvas(canvas);
  const [tymin, txmin, tymax, txmax] = tableBox;

  const baseRows =
    Array.isArray(previousRows) && previousRows.length > 0
      ? previousRows
      : DEFAULT_DEMO_ROWS;

  const tableW = txmax - txmin;
  const tableH = tymax - tymin;

  // Header (~9%) + N item rows + Total row (~11%)
  const headerH = tableH * 0.09;
  const totalH = tableH * 0.11;
  const bodyH = Math.max(40, tableH - headerH - totalH);
  const rowCount = Math.max(1, baseRows.length);
  const rowH = bodyH / rowCount;

  const qtyXmin = Math.round(txmin + tableW * 0.60);
  const qtyXmax = Math.round(txmin + tableW * 0.71);
  const subXmin = Math.round(txmin + tableW * 0.72);
  const subXmax = Math.round(txmax - 4);

  const rows = baseRows.map((row, idx) => {
    const rYmin = Math.round(tymin + headerH + idx * rowH + 2);
    const rYmax = Math.round(tymin + headerH + (idx + 1) * rowH - 2);
    return {
      label: row.label || `品目 ${idx + 1}`,
      unitPrice: sanitizePrice(row.unitPrice),
      quantity: sanitizeQuantity(row.quantity),
      quantityBox: [rYmin, qtyXmin, rYmax, qtyXmax],
      subtotalBox: [rYmin, subXmin, rYmax, subXmax],
    };
  });

  const totalYmin = Math.round(tymax - totalH + 2);
  const totalYmax = Math.round(tymax - 2);
  const totalXmin = Math.round(txmin + tableW * 0.61);
  const totalBox = [totalYmin, totalXmin, totalYmax, subXmax];

  return {
    engine: "local",
    tableDetected: true,
    title: "デモ・手動モード",
    tableBox,
    rows,
    totalBox,
  };
}
