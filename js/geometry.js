/**
 * Compute display rectangle inside the stage container.
 * On portrait screens, tall portrait feeds crop top/bottom (cover) so there are zero left/right margins.
 */
export function computeDisplayTransform(stageW, stageH, sourceW, sourceH) {
  if (
    !Number.isFinite(stageW) ||
    !Number.isFinite(stageH) ||
    !Number.isFinite(sourceW) ||
    !Number.isFinite(sourceH) ||
    stageW <= 0 ||
    stageH <= 0 ||
    sourceW <= 0 ||
    sourceH <= 0
  ) {
    return { drawX: 0, drawY: 0, drawW: 0, drawH: 0, mode: "contain", stageW: 0, stageH: 0 };
  }

  const stageRatio = stageW / stageH;
  const sourceRatio = sourceW / sourceH;

  let drawW = stageW;
  let drawH = stageH;
  let drawX = 0;
  let drawY = 0;
  let mode = "contain";

  if (stageW <= stageH && sourceRatio < stageRatio) {
    // Portrait screen with taller/narrower camera feed: fill width and crop top/bottom
    mode = "cover";
    drawW = stageW;
    drawH = stageW / sourceRatio;
    drawY = (stageH - drawH) / 2;
  } else if (sourceRatio > stageRatio) {
    drawW = stageW;
    drawH = stageW / sourceRatio;
    drawY = (stageH - drawH) / 2;
  } else {
    drawH = stageH;
    drawW = stageH * sourceRatio;
    drawX = (stageW - drawW) / 2;
  }

  return { drawX, drawY, drawW, drawH, mode, stageW, stageH };
}

/**
 * Validate and clamp a [ymin, xmin, ymax, xmax] normalized 0..1000 bounding box.
 */
export function sanitizeBox(box) {
  if (!Array.isArray(box) || box.length !== 4) return null;
  const nums = box.map((v) => Number(v));
  if (nums.some((n) => !Number.isFinite(n))) return null;

  const ymin = Math.max(0, Math.min(1000, nums[0]));
  const xmin = Math.max(0, Math.min(1000, nums[1]));
  const ymax = Math.max(0, Math.min(1000, nums[2]));
  const xmax = Math.max(0, Math.min(1000, nums[3]));

  if (ymax <= ymin + 2 || xmax <= xmin + 2) return null;
  return [ymin, xmin, ymax, xmax];
}

/**
 * Convert a [ymin, xmin, ymax, xmax] (0..1000) box to stage CSS pixel coordinates.
 */
export function normalizedBoxToPixels(box, transform) {
  const valid = sanitizeBox(box);
  if (!valid || !transform || transform.drawW <= 0 || transform.drawH <= 0) {
    return null;
  }

  const [ymin, xmin, ymax, xmax] = valid;
  const left = transform.drawX + (xmin / 1000) * transform.drawW;
  const top = transform.drawY + (ymin / 1000) * transform.drawH;
  const width = ((xmax - xmin) / 1000) * transform.drawW;
  const height = ((ymax - ymin) / 1000) * transform.drawH;

  return { left, top, width, height };
}

/**
 * Derive a fallback total box directly beneath the bottom-most valid subtotalBox.
 */
export function inferFallbackTotalBox(rows) {
  if (!Array.isArray(rows) || rows.length === 0) return null;

  let bottomMost = null;
  for (const row of rows) {
    const box = sanitizeBox(row?.subtotalBox);
    if (box && (!bottomMost || box[2] > bottomMost[2])) {
      bottomMost = box;
    }
  }
  if (!bottomMost) return null;

  const rowHeight = Math.max(24, bottomMost[2] - bottomMost[0]);
  const ymin = Math.min(960, bottomMost[2] + 4);
  const ymax = Math.min(996, ymin + Math.round(rowHeight * 1.15));
  if (ymax <= ymin + 6) return null;

  return [ymin, bottomMost[1], ymax, bottomMost[3]];
}

/**
 * Compute a scan guide rectangle inset by insetRatio (e.g. 0.1 = 10%) from the visible image area.
 */
export function computeGuideRect(transform, insetRatio = 0.1) {
  if (!transform || transform.drawW <= 0 || transform.drawH <= 0) {
    return null;
  }
  const sW = transform.stageW > 0 ? transform.stageW : transform.drawX + transform.drawW;
  const sH = transform.stageH > 0 ? transform.stageH : transform.drawY + transform.drawH;
  const visLeft = Math.max(0, transform.drawX);
  const visTop = Math.max(0, transform.drawY);
  const visRight = Math.min(sW, transform.drawX + transform.drawW);
  const visBottom = Math.min(sH, transform.drawY + transform.drawH);
  const visW = Math.max(0, visRight - visLeft);
  const visH = Math.max(0, visBottom - visTop);
  if (visW <= 0 || visH <= 0) return null;

  return {
    left: visLeft + visW * insetRatio,
    top: visTop + visH * insetRatio,
    width: visW * (1 - insetRatio * 2),
    height: visH * (1 - insetRatio * 2),
  };
}
