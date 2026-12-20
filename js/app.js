import { APP_VERSION, DEFAULT_ORDER_ROWS, loadSavedRows, saveRows } from "./config.js?v=20";
import { computeOrderTotals, formatYen, sanitizePrice, sanitizeQuantity } from "./calculator.js?v=20";
import { renderQrToCanvas } from "./qrcode.js?v=20";

const el = {
  appVersionBadge: document.getElementById("appVersionBadge"),
  editItemsBtn: document.getElementById("editItemsBtn"),
  qrBtn: document.getElementById("qrBtn"),
  orderTableBody: document.getElementById("orderTableBody"),
  summaryCountBadge: document.getElementById("summaryCountBadge"),
  summaryTotalText: document.getElementById("summaryTotalText"),
  clearQtyBtn: document.getElementById("clearQtyBtn"),
  toastBanner: document.getElementById("toastBanner"),

  qtyModalBackdrop: document.getElementById("qtyModalBackdrop"),
  qtyModalTitle: document.getElementById("qtyModalTitle"),
  qtyModalUnitPrice: document.getElementById("qtyModalUnitPrice"),
  closeQtyModalBtn: document.getElementById("closeQtyModalBtn"),
  qtyDirectInput: document.getElementById("qtyDirectInput"),
  confirmQtyBtn: document.getElementById("confirmQtyBtn"),

  editModalBackdrop: document.getElementById("editModalBackdrop"),
  closeEditModalBtn: document.getElementById("closeEditModalBtn"),
  editRowsList: document.getElementById("editRowsList"),
  addItemBtn: document.getElementById("addItemBtn"),
  resetDefaultItemsBtn: document.getElementById("resetDefaultItemsBtn"),
  saveItemsBtn: document.getElementById("saveItemsBtn"),

  qrModalBackdrop: document.getElementById("qrModalBackdrop"),
  closeQrModalBtn: document.getElementById("closeQrModalBtn"),
  doneQrModalBtn: document.getElementById("doneQrModalBtn"),
  qrCanvas: document.getElementById("qrCanvas"),
  qrErrorMsg: document.getElementById("qrErrorMsg"),
  qrUrlInput: document.getElementById("qrUrlInput"),
  resetQrUrlBtn: document.getElementById("resetQrUrlBtn"),
  copyQrUrlBtn: document.getElementById("copyQrUrlBtn"),
};

const state = {
  rows: loadSavedRows(),
  draftRows: [],
  editingRowIndex: -1,
  toastTimer: null,
};

function showToast(message, durationMs = 2400) {
  el.toastBanner.textContent = message;
  el.toastBanner.hidden = false;
  if (state.toastTimer) clearTimeout(state.toastTimer);
  state.toastTimer = setTimeout(() => {
    el.toastBanner.hidden = true;
  }, durationMs);
}

function renderTableAndTotals() {
  const computed = computeOrderTotals(state.rows);
  state.rows = computed.rows;

  el.summaryCountBadge.textContent = `${computed.totalQuantity}点`;
  el.summaryTotalText.textContent = formatYen(computed.grandTotal, true);

  el.orderTableBody.innerHTML = "";

  state.rows.forEach((row, idx) => {
    const tr = document.createElement("tr");
    tr.className = row.quantity > 0 ? "order-row is-active" : "order-row";

    const nameTd = document.createElement("td");
    nameTd.className = "cell-name";
    nameTd.textContent = row.label;

    const priceTd = document.createElement("td");
    priceTd.className = "cell-price";
    const subTd = document.createElement("td");
    subTd.className = "cell-sub";
    subTd.textContent = row.quantity > 0 ? formatYen(row.subtotal, false) : "—";

    if (row.editablePrice) {
      const priceInput = document.createElement("input");
      priceInput.type = "number";
      priceInput.inputMode = "numeric";
      priceInput.min = "0";
      priceInput.className = "price-inline-input";
      priceInput.value = String(row.unitPrice);
      priceInput.setAttribute("aria-label", `${row.label}の単価`);
      priceInput.addEventListener("focus", () => {
        priceInput.select();
      });
      priceInput.addEventListener("input", () => {
        state.rows[idx].unitPrice = sanitizePrice(priceInput.value);
        const updated = computeOrderTotals(state.rows);
        state.rows = updated.rows;
        const updatedRow = state.rows[idx];
        subTd.textContent = updatedRow.quantity > 0 ? formatYen(updatedRow.subtotal, false) : "—";
        el.summaryCountBadge.textContent = `${updated.totalQuantity}点`;
        el.summaryTotalText.textContent = formatYen(updated.grandTotal, true);
      });
      const normalizePriceInput = () => {
        priceInput.value = String(state.rows[idx]?.unitPrice ?? 0);
      };
      priceInput.addEventListener("change", normalizePriceInput);
      priceInput.addEventListener("blur", normalizePriceInput);
      priceTd.append(priceInput);
    } else {
      priceTd.textContent = formatYen(row.unitPrice, false);
    }

    const qtyTd = document.createElement("td");
    qtyTd.className = "cell-qty";

    const stepper = document.createElement("div");
    stepper.className = "qty-stepper";

    const minusBtn = document.createElement("button");
    minusBtn.type = "button";
    minusBtn.className = "step-btn is-minus";
    minusBtn.textContent = "−";
    minusBtn.disabled = row.quantity <= 0;
    minusBtn.setAttribute("aria-label", `${row.label}の数量を減らす`);
    minusBtn.addEventListener("click", () => {
      updateRowQuantity(idx, Math.max(0, row.quantity - 1));
    });

    const valueBtn = document.createElement("button");
    valueBtn.type = "button";
    valueBtn.className = "qty-value-btn";
    valueBtn.textContent = String(row.quantity);
    valueBtn.setAttribute("aria-label", `${row.label}の数量を選択`);
    valueBtn.addEventListener("click", () => {
      openQtyModal(idx);
    });

    const plusBtn = document.createElement("button");
    plusBtn.type = "button";
    plusBtn.className = "step-btn is-plus";
    plusBtn.textContent = "+";
    plusBtn.setAttribute("aria-label", `${row.label}の数量を増やす`);
    plusBtn.addEventListener("click", () => {
      updateRowQuantity(idx, row.quantity + 1);
    });

    stepper.append(minusBtn, valueBtn, plusBtn);
    qtyTd.append(stepper);

    tr.append(nameTd, priceTd, qtyTd, subTd);
    el.orderTableBody.append(tr);
  });
}

function updateRowQuantity(index, nextQty) {
  if (index < 0 || index >= state.rows.length) return;
  state.rows[index].quantity = sanitizeQuantity(nextQty);
  renderTableAndTotals();
}

/* Quick Quantity Modal */
function openQtyModal(index) {
  const row = state.rows[index];
  if (!row) return;
  state.editingRowIndex = index;
  el.qtyModalTitle.textContent = row.label;
  el.qtyModalUnitPrice.textContent = `単価 ${formatYen(row.unitPrice, true)}`;
  el.qtyDirectInput.value = String(row.quantity);

  document.querySelectorAll(".qty-pad-btn").forEach((btn) => {
    const val = Number(btn.dataset.qty);
    btn.classList.toggle("is-selected", val === row.quantity);
  });

  el.qtyModalBackdrop.hidden = false;
}

function closeQtyModal() {
  state.editingRowIndex = -1;
  el.qtyModalBackdrop.hidden = true;
}

/* Item Editor Modal */
function renderEditModalRows() {
  el.editRowsList.innerHTML = "";
  state.draftRows.forEach((row, idx) => {
    const item = document.createElement("div");
    item.className = "edit-row-item";

    const nameInput = document.createElement("input");
    nameInput.type = "text";
    nameInput.className = "edit-name-input";
    nameInput.placeholder = "品名";
    nameInput.value = row.label;
    nameInput.addEventListener("input", () => {
      state.draftRows[idx].label = nameInput.value;
    });

    const priceInput = document.createElement("input");
    priceInput.type = "number";
    priceInput.inputMode = "numeric";
    priceInput.min = "0";
    priceInput.className = "edit-price-input";
    priceInput.placeholder = "単価";
    priceInput.value = String(row.unitPrice);
    priceInput.addEventListener("input", () => {
      state.draftRows[idx].unitPrice = sanitizePrice(priceInput.value);
    });

    const delBtn = document.createElement("button");
    delBtn.type = "button";
    delBtn.className = "edit-del-btn";
    delBtn.textContent = "削除";
    delBtn.addEventListener("click", () => {
      state.draftRows.splice(idx, 1);
      renderEditModalRows();
    });

    item.append(nameInput, priceInput, delBtn);
    el.editRowsList.append(item);
  });
}

function openEditModal() {
  state.draftRows = state.rows.map((r) => ({
    label: r.label,
    unitPrice: r.unitPrice,
    quantity: r.quantity,
    editablePrice: Boolean(r.editablePrice),
  }));
  renderEditModalRows();
  el.editModalBackdrop.hidden = false;
}

function closeEditModal() {
  el.editModalBackdrop.hidden = true;
}

/* QR Modal */
function getCurrentShareUrl() {
  try {
    const url = new URL(window.location.href);
    url.hash = "";
    return url.toString();
  } catch {
    return window.location.href;
  }
}

function renderQrFromInput() {
  const url = el.qrUrlInput.value.trim();
  if (!url) {
    el.qrErrorMsg.textContent = "URLを入力してください。";
    el.qrErrorMsg.hidden = false;
    return;
  }
  try {
    renderQrToCanvas(el.qrCanvas, url, { scale: 6, margin: 4 });
    el.qrErrorMsg.hidden = true;
  } catch (err) {
    el.qrErrorMsg.textContent = err?.message || "QRコードを生成できませんでした。";
    el.qrErrorMsg.hidden = false;
  }
}

function openQrModal() {
  el.qrUrlInput.value = getCurrentShareUrl();
  renderQrFromInput();
  el.qrModalBackdrop.hidden = false;
}

function closeQrModal() {
  el.qrModalBackdrop.hidden = true;
}

function bindEvents() {
  el.clearQtyBtn.addEventListener("click", () => {
    state.rows = state.rows.map((r) => ({ ...r, quantity: 0 }));
    renderTableAndTotals();
    showToast("数量をすべてクリアしました。");
  });

  /* Quick Quantity Modal */
  el.closeQtyModalBtn.addEventListener("click", closeQtyModal);
  el.qtyModalBackdrop.addEventListener("click", (e) => {
    if (e.target === el.qtyModalBackdrop) closeQtyModal();
  });
  document.querySelectorAll(".qty-pad-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      if (state.editingRowIndex < 0) return;
      updateRowQuantity(state.editingRowIndex, btn.dataset.qty || "0");
      closeQtyModal();
    });
  });
  el.confirmQtyBtn.addEventListener("click", () => {
    if (state.editingRowIndex < 0) return;
    updateRowQuantity(state.editingRowIndex, el.qtyDirectInput.value);
    closeQtyModal();
  });

  /* Item Editor Modal */
  el.editItemsBtn.addEventListener("click", openEditModal);
  el.closeEditModalBtn.addEventListener("click", closeEditModal);
  el.editModalBackdrop.addEventListener("click", (e) => {
    if (e.target === el.editModalBackdrop) closeEditModal();
  });
  el.addItemBtn.addEventListener("click", () => {
    state.draftRows.push({
      label: `品目 ${state.draftRows.length + 1}`,
      unitPrice: 0,
      quantity: 0,
      editablePrice: false,
    });
    renderEditModalRows();
    el.editRowsList.scrollTop = el.editRowsList.scrollHeight;
  });
  el.resetDefaultItemsBtn.addEventListener("click", () => {
    state.draftRows = DEFAULT_ORDER_ROWS.map((r) => ({ ...r }));
    renderEditModalRows();
    showToast("初期品目に戻しました（保存で確定）");
  });
  el.saveItemsBtn.addEventListener("click", () => {
    const cleaned = state.draftRows
      .filter((r) => r.label.trim() !== "" || sanitizePrice(r.unitPrice) > 0)
      .map((r, idx) => {
        const label = r.label.trim() || `品目 ${idx + 1}`;
        return {
          label,
          unitPrice: sanitizePrice(r.unitPrice),
          quantity: sanitizeQuantity(r.quantity),
          editablePrice: Boolean(r.editablePrice) || label.includes("通学カバン"),
        };
      });
    if (cleaned.length === 0) {
      showToast("1つ以上の品目を残してください。");
      return;
    }
    state.rows = cleaned;
    saveRows(state.rows);
    renderTableAndTotals();
    closeEditModal();
    showToast("品目を保存しました。");
  });

  /* QR Modal */
  el.qrBtn.addEventListener("click", openQrModal);
  el.closeQrModalBtn.addEventListener("click", closeQrModal);
  el.doneQrModalBtn.addEventListener("click", closeQrModal);
  el.qrModalBackdrop.addEventListener("click", (e) => {
    if (e.target === el.qrModalBackdrop) closeQrModal();
  });
  el.qrUrlInput.addEventListener("input", renderQrFromInput);
  el.resetQrUrlBtn.addEventListener("click", () => {
    el.qrUrlInput.value = getCurrentShareUrl();
    renderQrFromInput();
  });
  el.copyQrUrlBtn.addEventListener("click", async () => {
    const text = el.qrUrlInput.value.trim();
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      el.qrUrlInput.select();
      document.execCommand("copy");
    }
    showToast("URLをコピーしました。");
  });
}

function registerServiceWorker() {
  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("./sw.js").catch(() => {
      // Non-fatal if SW registration fails in dev environments
    });
  }
}

function init() {
  if (el.appVersionBadge) {
    el.appVersionBadge.textContent = APP_VERSION;
  }
  bindEvents();
  renderTableAndTotals();
  registerServiceWorker();
}

init();
