export const APP_VERSION = "V20";
export const ROWS_STORAGE_KEY = "order_calc_pwa_rows_v1";

export const DEFAULT_ORDER_ROWS = [
  { label: "トレシャツ 冬", unitPrice: 6430, quantity: 0 },
  { label: "トレパン 冬", unitPrice: 4290, quantity: 0 },
  { label: "半袖シャツ 夏", unitPrice: 3630, quantity: 0 },
  { label: "タンパン 夏", unitPrice: 3300, quantity: 0 },
  { label: "スリッパ", unitPrice: 1780, quantity: 0 },
  { label: "体育館シューズ", unitPrice: 3850, quantity: 0 },
  { label: "通学カバン", unitPrice: 7900, quantity: 0, editablePrice: true },
  { label: "帽子", unitPrice: 460, quantity: 0 },
];

/**
 * Load saved item definitions (label & unitPrice) from localStorage,
 * starting every session with quantity = 0.
 */
export function loadSavedRows() {
  try {
    const raw = localStorage.getItem(ROWS_STORAGE_KEY);
    if (!raw) return DEFAULT_ORDER_ROWS.map((r) => ({ ...r }));
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed) || parsed.length === 0) {
      return DEFAULT_ORDER_ROWS.map((r) => ({ ...r }));
    }
    return parsed.map((row, idx) => {
      const label = typeof row?.label === "string" && row.label.trim() ? row.label.trim() : `品目 ${idx + 1}`;
      return {
        label,
        unitPrice: Number.isFinite(Number(row?.unitPrice)) && Number(row.unitPrice) >= 0
          ? Math.round(Number(row.unitPrice))
          : 0,
        quantity: 0,
        editablePrice: typeof row?.editablePrice === "boolean" ? row.editablePrice : label.includes("通学カバン"),
      };
    });
  } catch {
    return DEFAULT_ORDER_ROWS.map((r) => ({ ...r }));
  }
}

/**
 * Persist item definitions (label & unitPrice) to localStorage.
 */
export function saveRows(rows) {
  if (!Array.isArray(rows)) return;
  const payload = rows.map((row, idx) => {
    const label = typeof row?.label === "string" && row.label.trim() ? row.label.trim() : `品目 ${idx + 1}`;
    return {
      label,
      unitPrice: Number.isFinite(Number(row?.unitPrice)) && Number(row.unitPrice) >= 0
        ? Math.round(Number(row.unitPrice))
        : 0,
      editablePrice: typeof row?.editablePrice === "boolean" ? row.editablePrice : label.includes("通学カバン"),
    };
  });
  try {
    localStorage.setItem(ROWS_STORAGE_KEY, JSON.stringify(payload));
  } catch {
    // Ignore storage quota errors
  }
}
