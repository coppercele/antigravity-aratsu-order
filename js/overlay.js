import { formatYen } from "./calculator.js?v=16";
import {
  computeDisplayTransform,
  inferFallbackTotalBox,
  normalizedBoxToPixels,
  sanitizeBox,
} from "./geometry.js?v=16";

/**
 * Renders aligned subtotal, quantity-badge, and grand-total overlays over the camera/canvas stage.
 */
export class OverlayRenderer {
  constructor(layerEl, { onRowTap, onTotalTap } = {}) {
    this.layerEl = layerEl;
    this.onRowTap = onRowTap || (() => {});
    this.onTotalTap = onTotalTap || (() => {});
  }

  setMoving(isMoving) {
    this.layerEl.classList.toggle("is-moving", Boolean(isMoving));
  }

  setPaused(isPaused) {
    this.layerEl.classList.toggle("is-paused", Boolean(isPaused));
  }

  clear() {
    this.layerEl.innerHTML = "";
  }

  render({
    stageW,
    stageH,
    sourceW,
    sourceH,
    tableBox,
    rows,
    totalBox,
    grandTotal,
    showQuantityBadges = true,
    showZeroSubtotals = false,
    isPaused = false,
  }) {
    this.layerEl.innerHTML = "";
    if (!rows || rows.length === 0 || stageW <= 0 || stageH <= 0 || sourceW <= 0 || sourceH <= 0) {
      return;
    }

    const transform = computeDisplayTransform(stageW, stageH, sourceW, sourceH);
    if (transform.drawW <= 0 || transform.drawH <= 0) return;

    const frag = document.createDocumentFragment();

    // Optional subtle table outline
    const validTableBox = sanitizeBox(tableBox);
    if (validTableBox) {
      const rect = normalizedBoxToPixels(validTableBox, transform);
      if (rect) {
        const frame = document.createElement("div");
        frame.className = "overlay-table-frame";
        frame.style.left = `${rect.left}px`;
        frame.style.top = `${rect.top}px`;
        frame.style.width = `${rect.width}px`;
        frame.style.height = `${rect.height}px`;
        frag.appendChild(frame);
      }
    }

    // Row overlays
    rows.forEach((row, idx) => {
      if (showQuantityBadges) {
        const pricePx = normalizedBoxToPixels(row.priceBox, transform);
        if (pricePx) {
          const isZeroPrice = row.unitPrice <= 0;
          const priceText = formatYen(row.unitPrice, false);
          const innerW = Math.max(12, pricePx.width - 6);
          const priceFontSize = Math.max(
            10,
            Math.min(26, pricePx.height * 0.68, innerW / Math.max(2.0, priceText.length * 0.60))
          );

          const priceCell = document.createElement("button");
          priceCell.type = "button";
          priceCell.className = `overlay-price-cell ${isZeroPrice ? "is-zero" : ""}`;
          priceCell.style.left = `${pricePx.left}px`;
          priceCell.style.top = `${pricePx.top}px`;
          priceCell.style.width = `${pricePx.width}px`;
          priceCell.style.height = `${pricePx.height}px`;
          priceCell.style.fontSize = `${priceFontSize.toFixed(1)}px`;
          priceCell.title = `${row.label} 単価: ${priceText}`;
          priceCell.textContent = priceText;
          priceCell.addEventListener("click", (e) => {
            e.stopPropagation();
            this.onRowTap(idx);
          });
          frag.appendChild(priceCell);
        }

        const qtyPx = normalizedBoxToPixels(row.quantityBox, transform);
        if (qtyPx) {
          const hasQty = row.quantity > 0;
          const qtyText = hasQty ? String(row.quantity) : showZeroSubtotals ? "0" : "—";
          const qtyFontSize = Math.max(
            10,
            Math.min(22, qtyPx.height * 0.60, qtyPx.width / Math.max(1.5, qtyText.length * 0.70))
          );

          const qtyCell = document.createElement("button");
          qtyCell.type = "button";
          qtyCell.className = `overlay-qty-cell ${hasQty ? "has-qty" : "is-empty"}`;
          qtyCell.style.left = `${qtyPx.left}px`;
          qtyCell.style.top = `${qtyPx.top}px`;
          qtyCell.style.width = `${qtyPx.width}px`;
          qtyCell.style.height = `${qtyPx.height}px`;
          qtyCell.style.fontSize = `${qtyFontSize.toFixed(1)}px`;
          qtyCell.title = `${row.label} 数量: ${row.quantity}`;
          qtyCell.textContent = qtyText;
          qtyCell.addEventListener("click", (e) => {
            e.stopPropagation();
            this.onRowTap(idx);
          });
          frag.appendChild(qtyCell);
        }
      }

      const subPx = normalizedBoxToPixels(row.subtotalBox, transform);
      if (subPx) {
        const isZero = row.quantity <= 0 || row.subtotal <= 0;
        const text = isZero && !showZeroSubtotals ? "—" : formatYen(row.subtotal, false);
        const innerW = Math.max(12, subPx.width - 8);
        const fontSize = Math.max(
          10,
          Math.min(28, subPx.height * 0.68, innerW / Math.max(2.0, text.length * 0.60))
        );

        const cell = document.createElement("button");
        cell.type = "button";
        cell.className = `overlay-subtotal-cell ${isZero ? "is-zero" : "is-active"}`;
        cell.style.left = `${subPx.left}px`;
        cell.style.top = `${subPx.top}px`;
        cell.style.width = `${subPx.width}px`;
        cell.style.height = `${subPx.height}px`;
        cell.style.fontSize = `${fontSize.toFixed(1)}px`;
        cell.title = `${row.label}: ${formatYen(row.unitPrice)} × ${row.quantity}`;
        cell.textContent = text;
        cell.addEventListener("click", (e) => {
          e.stopPropagation();
          this.onRowTap(idx);
        });
        frag.appendChild(cell);
      }
    });

    // Grand total overlay
    const resolvedTotalBox = sanitizeBox(totalBox) || inferFallbackTotalBox(rows);
    if (resolvedTotalBox) {
      const totalPx = normalizedBoxToPixels(resolvedTotalBox, transform);
      if (totalPx) {
        const totalText = formatYen(grandTotal, true);
        const innerW = Math.max(16, totalPx.width - 14);
        const fontSize = Math.max(
          11,
          Math.min(28, totalPx.height * 0.58, innerW / Math.max(3, totalText.length * 0.65))
        );

        const totalCell = document.createElement("button");
        totalCell.type = "button";
        totalCell.className = "overlay-total-cell";
        totalCell.style.left = `${totalPx.left}px`;
        totalCell.style.top = `${totalPx.top}px`;
        totalCell.style.width = `${totalPx.width}px`;
        totalCell.style.height = `${totalPx.height}px`;
        totalCell.style.fontSize = `${fontSize.toFixed(1)}px`;
        totalCell.textContent = totalText;
        totalCell.addEventListener("click", (e) => {
          e.stopPropagation();
          this.onTotalTap();
        });
        frag.appendChild(totalCell);
      }
    }

    this.layerEl.appendChild(frag);
  }
}
