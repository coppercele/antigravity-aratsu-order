const FULLWIDTH_DIGITS = /[０-９]/g;

/**
 * Normalize full-width digits and strip non-numeric characters except minus sign.
 */
function normalizeNumericString(value) {
  if (value === null || value === undefined) return "";
  return String(value)
    .replace(FULLWIDTH_DIGITS, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0))
    .replace(/[,\s¥￥円個枚点]/g, "")
    .trim();
}

/**
 * Sanitize unit price into a non-negative integer.
 */
export function sanitizePrice(value) {
  if (typeof value === "number") {
    return Number.isFinite(value) && value >= 0 ? Math.round(value) : 0;
  }
  const cleaned = normalizeNumericString(value).replace(/[^\d.-]/g, "");
  if (!cleaned) return 0;
  const parsed = Number.parseFloat(cleaned);
  if (!Number.isFinite(parsed) || parsed < 0) return 0;
  return Math.round(parsed);
}

/**
 * Sanitize quantity into a non-negative integer.
 * Blank, dash, or invalid strings default to 0.
 */
export function sanitizeQuantity(value) {
  if (typeof value === "number") {
    return Number.isFinite(value) && value >= 0 ? Math.round(value) : 0;
  }
  const normalized = normalizeNumericString(value);
  if (!normalized || /^[-ー－―/／]+$/.test(normalized)) return 0;
  const digits = normalized.replace(/[^\d]/g, "");
  if (!digits) return 0;
  const parsed = Number.parseInt(digits, 10);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : 0;
}

/**
 * Deterministically compute each row's subtotal and overall grand total.
 */
export function computeOrderTotals(rows) {
  if (!Array.isArray(rows)) {
    return { rows: [], grandTotal: 0, totalQuantity: 0 };
  }

  let grandTotal = 0;
  let totalQuantity = 0;

  const computedRows = rows.map((row, index) => {
    const unitPrice = sanitizePrice(row?.unitPrice);
    const quantity = sanitizeQuantity(row?.quantity);
    const subtotal = unitPrice * quantity;
    grandTotal += subtotal;
    totalQuantity += quantity;

    return {
      ...row,
      index,
      label: typeof row?.label === "string" && row.label.trim() ? row.label.trim() : `品目 ${index + 1}`,
      unitPrice,
      quantity,
      subtotal,
    };
  });

  return {
    rows: computedRows,
    grandTotal,
    totalQuantity,
  };
}

/**
 * Format integer yen amount using ja-JP thousands separators.
 */
export function formatYen(amount, withSymbol = true) {
  const safe = sanitizePrice(amount);
  const formatted = safe.toLocaleString("ja-JP");
  return withSymbol ? `¥${formatted}` : formatted;
}
