export const APP_VERSION = "V13";
export const SETTINGS_STORAGE_KEY = "order_ocr_pwa_settings_v1";

export const AVAILABLE_MODELS = [
  { id: "gemini-2.5-flash", label: "Gemini 2.5 Flash（推奨・高精度）" },
  { id: "gemini-2.5-flash-lite", label: "Gemini 2.5 Flash-Lite（高速・軽量）" },
  { id: "gemini-2.0-flash", label: "Gemini 2.0 Flash" },
];

export const DEFAULT_SETTINGS = {
  apiKey: "",
  model: "gemini-2.5-flash",
  mode: "auto", // "auto" | "gemini" | "local"
  autoScan: true,
  scanIntervalMs: 1500,
  lockUnitPrices: false,
  showQuantityBadges: true,
  showZeroSubtotals: false,
};

export const DEFAULT_DEMO_ROWS = [
  { label: "トレシャツ 冬", unitPrice: 6430, quantity: 0 },
  { label: "トレパン 冬", unitPrice: 4290, quantity: 0 },
  { label: "半袖シャツ 夏", unitPrice: 3630, quantity: 0 },
  { label: "タンパン 夏", unitPrice: 3300, quantity: 0 },
  { label: "スリッパ", unitPrice: 1780, quantity: 0 },
  { label: "体育館シューズ", unitPrice: 3850, quantity: 0 },
  { label: "通学カバン", unitPrice: 7900, quantity: 0 },
  { label: "帽子", unitPrice: 460, quantity: 0 },
];

/**
 * Load user settings from localStorage merged with defaults.
 */
export function loadSettings() {
  try {
    const raw = localStorage.getItem(SETTINGS_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_SETTINGS };
    const parsed = JSON.parse(raw);
    return {
      ...DEFAULT_SETTINGS,
      ...parsed,
      apiKey: typeof parsed.apiKey === "string" ? parsed.apiKey.trim() : "",
      scanIntervalMs: Math.min(5000, Math.max(800, Number(parsed.scanIntervalMs) || DEFAULT_SETTINGS.scanIntervalMs)),
    };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

/**
 * Persist partial or full settings to localStorage and return the updated object.
 */
export function saveSettings(partial) {
  const next = { ...loadSettings(), ...partial };
  next.apiKey = typeof next.apiKey === "string" ? next.apiKey.trim() : "";
  next.scanIntervalMs = Math.min(5000, Math.max(800, Number(next.scanIntervalMs) || DEFAULT_SETTINGS.scanIntervalMs));
  try {
    localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage quota / private mode failures
  }
  return next;
}

/**
 * Resolve active OCR engine ("gemini" or "local") based on settings.
 */
export function getEffectiveEngine(settings) {
  const hasKey = Boolean(settings?.apiKey && settings.apiKey.trim().length > 0);
  if (settings?.mode === "local") return "local";
  if (settings?.mode === "gemini") return hasKey ? "gemini" : "local";
  return hasKey ? "gemini" : "local";
}
