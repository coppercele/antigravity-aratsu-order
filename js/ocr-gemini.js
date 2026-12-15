import { sanitizePrice, sanitizeQuantity } from "./calculator.js?v=17";
import { sanitizeBox } from "./geometry.js?v=17";

export class GeminiApiError extends Error {
  constructor(message, { status = 0, isAuthError = false, isRateLimit = false } = {}) {
    super(message);
    this.name = "GeminiApiError";
    this.status = status;
    this.isAuthError = isAuthError;
    this.isRateLimit = isRateLimit;
  }
}

const ORDER_SHEET_SCHEMA = {
  type: "OBJECT",
  properties: {
    tableDetected: { type: "BOOLEAN" },
    title: { type: "STRING" },
    tableBox: {
      type: "ARRAY",
      items: { type: "INTEGER" },
    },
    rows: {
      type: "ARRAY",
      items: {
        type: "OBJECT",
        properties: {
          label: { type: "STRING" },
          unitPrice: { type: "INTEGER" },
          quantity: { type: "INTEGER" },
          priceBox: {
            type: "ARRAY",
            items: { type: "INTEGER" },
          },
          quantityBox: {
            type: "ARRAY",
            items: { type: "INTEGER" },
          },
          subtotalBox: {
            type: "ARRAY",
            items: { type: "INTEGER" },
          },
        },
        required: ["label", "unitPrice", "quantity", "priceBox", "quantityBox", "subtotalBox"],
      },
    },
    totalBox: {
      type: "ARRAY",
      items: { type: "INTEGER" },
    },
  },
  required: ["tableDetected", "title", "tableBox", "rows", "totalBox"],
};

const SYSTEM_PROMPT = `You are a precise Japanese order-form OCR engine.
Analyze the image of a school uniform / supplies order sheet or price table (any school, any row count, any layout).

Instructions:
1. If no order table with item prices is clearly visible, return {"tableDetected": false, "title": "", "tableBox": [0,0,0,0], "rows": [], "totalBox": [0,0,0,0]}.
2. When an order table is visible, set "tableDetected": true and extract:
   - "title": document title if visible (e.g. "新津中 体操服申込書"), else "".
   - "tableBox": [ymin, xmin, ymax, xmax] normalized 0..1000 bounding box of the entire table.
   - "rows": all item rows from top to bottom (exclude header row and total row):
     - "label": item name (品名).
     - "unitPrice": printed unit price integer (strip commas/yen; e.g. "6,430" -> 6430). If unreadable, 0.
     - "quantity": handwritten or printed integer in the quantity column (数量 / 個数 / 枚数). If the cell is blank, has a dash (-/ー/／), or is crossed out, return 0. Read handwritten single or double digits carefully.
     - "priceBox": [ymin, xmin, ymax, xmax] (0..1000) of the unit price cell for this row.
     - "quantityBox": [ymin, xmin, ymax, xmax] (0..1000) of the quantity cell for this row.
     - "subtotalBox": [ymin, xmin, ymax, xmax] (0..1000) of the RIGHTMOST column cell on this row where the row subtotal belongs (note: its column header may be labeled "価格", "小計", "金額", or blank).
   - "totalBox": [ymin, xmin, ymax, xmax] (0..1000) of the VALUE cell next to "合計金額" / "合計" (do NOT include the "合計金額" label text itself).
3. All coordinates must be integers in 0..1000 relative to the full image (top=0, left=0, bottom=1000, right=1000).`;

function buildEndpoint(model, apiKey) {
  return `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
    model
  )}:generateContent?key=${encodeURIComponent(apiKey)}`;
}

async function parseErrorResponse(response) {
  let detail = "";
  try {
    const json = await response.json();
    detail = json?.error?.message || "";
  } catch {
    detail = await response.text().catch(() => "");
  }

  const status = response.status;
  const lower = detail.toLowerCase();
  const isAuthError =
    status === 401 ||
    status === 403 ||
    (status === 400 && (lower.includes("api key") || lower.includes("api_key_invalid")));
  const isRateLimit = status === 429;

  if (isAuthError) {
    return new GeminiApiError(
      "Gemini APIキーが無効または権限がありません。設定画面でAPIキーを確認してください。",
      { status, isAuthError: true }
    );
  }
  if (isRateLimit) {
    return new GeminiApiError(
      "Gemini APIの利用上限（レート制限）に達しました。少し待ってから再試行してください。",
      { status, isRateLimit: true }
    );
  }
  return new GeminiApiError(
    `Gemini APIエラー (${status})${detail ? `: ${detail}` : ""}`,
    { status }
  );
}

/**
 * Scan an order-sheet frame using Gemini Vision JSON structured output.
 */
export async function scanWithGemini({ base64, mimeType = "image/jpeg", apiKey, model = "gemini-2.5-flash", signal }) {
  if (!apiKey || !apiKey.trim()) {
    throw new GeminiApiError("Gemini APIキーが未設定です。", { isAuthError: true });
  }

  const generationConfig = {
    temperature: 0.1,
    responseMimeType: "application/json",
    responseSchema: ORDER_SHEET_SCHEMA,
  };

  if (model.startsWith("gemini-2.5")) {
    generationConfig.thinkingConfig = { thinkingBudget: 0 };
  }

  const payload = {
    contents: [
      {
        parts: [
          { text: SYSTEM_PROMPT },
          {
            inlineData: {
              mimeType,
              data: base64,
            },
          },
        ],
      },
    ],
    generationConfig,
  };

  const response = await fetch(buildEndpoint(model, apiKey.trim()), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
    signal,
  });

  if (!response.ok) {
    throw await parseErrorResponse(response);
  }

  const data = await response.json();
  const text = data?.candidates?.[0]?.content?.parts?.[0]?.text;
  if (!text) {
    throw new GeminiApiError("Geminiからの応答が空でした。もう一度お試しください。");
  }

  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new GeminiApiError("OCR結果のJSON解析に失敗しました。");
  }

  const rows = Array.isArray(parsed.rows)
    ? parsed.rows.map((r, idx) => ({
        label: typeof r?.label === "string" && r.label.trim() ? r.label.trim() : `品目 ${idx + 1}`,
        unitPrice: sanitizePrice(r?.unitPrice),
        quantity: sanitizeQuantity(r?.quantity),
        priceBox: sanitizeBox(r?.priceBox),
        quantityBox: sanitizeBox(r?.quantityBox),
        subtotalBox: sanitizeBox(r?.subtotalBox),
      }))
    : [];

  return {
    engine: "gemini",
    tableDetected: Boolean(parsed.tableDetected && rows.length > 0),
    title: typeof parsed.title === "string" ? parsed.title : "",
    tableBox: sanitizeBox(parsed.tableBox),
    rows,
    totalBox: sanitizeBox(parsed.totalBox),
  };
}

/**
 * Lightweight connection test for Settings modal.
 */
export async function testGeminiConnection(apiKey, model = "gemini-2.5-flash") {
  if (!apiKey || !apiKey.trim()) {
    throw new GeminiApiError("APIキーを入力してください。", { isAuthError: true });
  }

  const generationConfig = {
    maxOutputTokens: 16,
    temperature: 0,
  };
  if (model.startsWith("gemini-2.5")) {
    generationConfig.thinkingConfig = { thinkingBudget: 0 };
  }

  const response = await fetch(buildEndpoint(model, apiKey.trim()), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      contents: [{ parts: [{ text: "Reply with OK" }] }],
      generationConfig,
    }),
  });

  if (!response.ok) {
    throw await parseErrorResponse(response);
  }
  return true;
}
