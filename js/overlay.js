import { formatYen } from "./calculator.js";
import {
  computeDisplayTransform,
  inferFallbackTotalBox,
  normalizedBoxToPixels,
  sanitizeBox,
} from "./geometry.js";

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
      const subPx = normalizedBoxToPixels(row.subtotalBox, transform);
      if (subPx) {
        const isZero = row.quantity <= 0 || row.subtotal <= 0;
        const text = isZero && !showZeroSubtotals ? "—" : formatYen(row.subtotal, true);
        const fontSize = Math.max(
          10,
          Math.min(24, subPx.height * 0.56, subPx.width / Math.max(2.2, text.length * 0.62))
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

      if (showQuantityBadges) {
        const qtyPx = normalizedBoxToPixels(row.quantityBox, transform);
        if (qtyPx && (row.quantity > 0 || isPaused)) {
          const badge = document.createElement("button");
          badge.type = "button";
          badge.className = `overlay-qty-badge ${row.quantity > 0 ? "has-qty" : "is-empty"}`;
          badge.style.left = `${qtyPx.left + qtyPx.width}px`;
          badge.style.top = `${qtyPx.top}px`;
          badge.textContent = row.quantity > 0 ? `×${row.quantity}` : "修正";
          badge.addEventListener("click", (e) => {
            e.stopPropagation();
            this.onRowTap(idx);
          });
          frag.appendChild(badge);
        }
      }
    });

    // Grand total overlay
    const resolvedTotalBox = sanitizeBox(totalBox) || inferFallbackTotalBox(rows);
    if (resolvedTotalBox) {
      const totalPx = normalizedBoxToPixels(resolvedTotalBox, transform);
      if (totalPx) {
        const totalText = formatYen(grandTotal, true);
        const fontSize = Math.max(
          12,
          Math.min(28, totalPx.height * 0.58, totalPx.width / Math.max(3, totalText.length * 0.6))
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
