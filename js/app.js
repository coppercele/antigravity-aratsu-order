import {
  APP_VERSION,
  AVAILABLE_MODELS,
  DEFAULT_DEMO_ROWS,
  getEffectiveEngine,
  loadSettings,
  saveSettings,
} from "./config.js?v=18";
import { computeOrderTotals, formatYen, sanitizePrice, sanitizeQuantity } from "./calculator.js?v=18";
import { computeDisplayTransform, computeGuideRect } from "./geometry.js?v=18";
import { MotionDetector } from "./motion.js?v=18";
import { CameraController } from "./camera.js?v=18";
import { scanWithGemini, testGeminiConnection } from "./ocr-gemini.js?v=18";
import { prewarmLocalOcr, scanLocalOcr } from "./ocr-local.js?v=18";
import { OverlayRenderer } from "./overlay.js?v=18";
import { renderQrToCanvas } from "./qrcode.js?v=18";

const el = {
  statusPillBtn: document.getElementById("statusPillBtn"),
  statusDot: document.getElementById("statusDot"),
  statusText: document.getElementById("statusText"),
  autoScanBtn: document.getElementById("autoScanBtn"),
  priceLockBtn: document.getElementById("priceLockBtn"),
  imageFileInput: document.getElementById("imageFileInput"),
  qrBtn: document.getElementById("qrBtn"),
  torchBtn: document.getElementById("torchBtn"),
  settingsBtn: document.getElementById("settingsBtn"),

  cameraStage: document.getElementById("cameraStage"),
  cameraVideo: document.getElementById("cameraVideo"),
  freezeCanvas: document.getElementById("freezeCanvas"),
  scanGuideBox: document.getElementById("scanGuideBox"),
  overlayLayer: document.getElementById("overlayLayer"),
  pausedBanner: document.getElementById("pausedBanner"),
  toastBanner: document.getElementById("toastBanner"),
  cameraFallback: document.getElementById("cameraFallback"),
  fallbackMessage: document.getElementById("fallbackMessage"),
  retryCameraBtn: document.getElementById("retryCameraBtn"),
  hardReloadBtn: document.getElementById("hardReloadBtn"),

  summaryBtn: document.getElementById("summaryBtn"),
  summaryCountBadge: document.getElementById("summaryCountBadge"),
  summaryTotalText: document.getElementById("summaryTotalText"),
  pauseResumeBtn: document.getElementById("pauseResumeBtn"),
  pauseBtnIcon: document.getElementById("pauseBtnIcon"),
  pauseBtnText: document.getElementById("pauseBtnText"),
  appVersionBadge: document.getElementById("appVersionBadge"),
  scanNowBtn: document.getElementById("scanNowBtn"),
  scanSpinner: document.getElementById("scanSpinner"),
  scanBtnText: document.getElementById("scanBtnText"),

  summaryDrawerBackdrop: document.getElementById("summaryDrawerBackdrop"),
  drawerSubtitle: document.getElementById("drawerSubtitle"),
  closeDrawerBtn: document.getElementById("closeDrawerBtn"),
  drawerRowsList: document.getElementById("drawerRowsList"),
  addRowBtn: document.getElementById("addRowBtn"),
  resetQtyBtn: document.getElementById("resetQtyBtn"),
  drawerPriceLockBtn: document.getElementById("drawerPriceLockBtn"),
  drawerGrandTotal: document.getElementById("drawerGrandTotal"),

  cellEditorBackdrop: document.getElementById("cellEditorBackdrop"),
  cellEditorTitle: document.getElementById("cellEditorTitle"),
  closeCellEditorBtn: document.getElementById("closeCellEditorBtn"),
  cellQtyMinusBtn: document.getElementById("cellQtyMinusBtn"),
  cellQtyPlusBtn: document.getElementById("cellQtyPlusBtn"),
  cellQtyInput: document.getElementById("cellQtyInput"),
  cellPriceInput: document.getElementById("cellPriceInput"),
  cellPreviewSubtotal: document.getElementById("cellPreviewSubtotal"),
  saveCellEditorBtn: document.getElementById("saveCellEditorBtn"),

  settingsBackdrop: document.getElementById("settingsBackdrop"),
  closeSettingsBtn: document.getElementById("closeSettingsBtn"),
  apiKeyInput: document.getElementById("apiKeyInput"),
  toggleApiKeyBtn: document.getElementById("toggleApiKeyBtn"),
  modelSelect: document.getElementById("modelSelect"),
  modeSelect: document.getElementById("modeSelect"),
  intervalRange: document.getElementById("intervalRange"),
  intervalLabel: document.getElementById("intervalLabel"),
  lockPricesCheck: document.getElementById("lockPricesCheck"),
  showQtyBadgesCheck: document.getElementById("showQtyBadgesCheck"),
  showZeroSubtotalsCheck: document.getElementById("showZeroSubtotalsCheck"),
  testResultMsg: document.getElementById("testResultMsg"),
  testApiBtn: document.getElementById("testApiBtn"),
  saveSettingsBtn: document.getElementById("saveSettingsBtn"),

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
  settings: loadSettings(),
  rows: [],
  tableBox: null,
  totalBox: null,
  title: "",
  grandTotal: 0,
  totalQuantity: 0,
  isScanning: false,
  hasScannedCurrentScene: false,
  lastScanAt: 0,
  steadySinceMs: 0,
  sawMotionSinceLastScan: false,
  lockedPrices: null,
  lastScanElapsedMs: 0,
  userDisabledTorch: false,
  editingRowIndex: -1,
  toastTimer: null,
  abortController: null,
};

const camera = new CameraController(el.cameraVideo, el.freezeCanvas);
const motion = new MotionDetector();
const overlay = new OverlayRenderer(el.overlayLayer, {
  onRowTap: (idx) => openCellEditor(idx),
  onTotalTap: () => openSummaryDrawer(),
});

function showToast(message, durationMs = 3200) {
  el.toastBanner.textContent = message;
  el.toastBanner.hidden = false;
  if (state.toastTimer) clearTimeout(state.toastTimer);
  state.toastTimer = setTimeout(() => {
    el.toastBanner.hidden = true;
  }, durationMs);
}

function recalculateAndRender() {
  const computed = computeOrderTotals(state.rows);
  state.rows = computed.rows;
  state.grandTotal = computed.grandTotal;
  state.totalQuantity = computed.totalQuantity;

  el.summaryTotalText.textContent = formatYen(state.grandTotal, true);
  el.summaryCountBadge.textContent = `${state.totalQuantity}点`;
  el.drawerGrandTotal.textContent = formatYen(state.grandTotal, true);

  renderOverlay();
  if (!el.summaryDrawerBackdrop.hidden) {
    renderSummaryDrawerRows();
  }
}

function renderOverlay() {
  const stageRect = el.cameraStage.getBoundingClientRect();
  const { width: sourceW, height: sourceH } = camera.getSourceDimensions();

  const transform = computeDisplayTransform(stageRect.width, stageRect.height, sourceW, sourceH);
  el.cameraStage?.classList.toggle("fit-cover", transform.mode === "cover");
  const guide = computeGuideRect(transform, 0.1);
  if (el.scanGuideBox) {
    if (guide) {
      el.scanGuideBox.hidden = false;
      el.scanGuideBox.style.left = `${guide.left}px`;
      el.scanGuideBox.style.top = `${guide.top}px`;
      el.scanGuideBox.style.width = `${guide.width}px`;
      el.scanGuideBox.style.height = `${guide.height}px`;
    } else {
      el.scanGuideBox.hidden = true;
    }
  }

  overlay.setPaused(camera.isPaused);
  overlay.render({
    stageW: stageRect.width,
    stageH: stageRect.height,
    sourceW,
    sourceH,
    tableBox: state.tableBox,
    rows: state.rows,
    totalBox: state.totalBox,
    grandTotal: state.grandTotal,
    showQuantityBadges: state.settings.showQuantityBadges,
    showZeroSubtotals: state.settings.showZeroSubtotals,
    isPaused: camera.isPaused,
  });
}

function updateHudStatus() {
  const engine = getEffectiveEngine(state.settings);
  el.statusDot.classList.remove("is-local", "is-paused", "is-scanning");

  if (state.isScanning) {
    el.statusDot.classList.add("is-scanning");
    el.statusText.textContent = engine === "gemini" ? "Gemini 読取中..." : "ローカルOCR読取中...";
  } else if (camera.isPaused) {
    el.statusDot.classList.add("is-paused");
    el.statusText.textContent = camera.isStaticImage ? "画像表示中" : "一時停止中";
  } else if (engine === "gemini") {
    el.statusText.textContent = "Gemini OCR";
  } else {
    el.statusDot.classList.add("is-local");
    el.statusText.textContent = "ローカルOCR";
  }

  el.autoScanBtn.classList.toggle("is-on", state.settings.autoScan);
  el.autoScanBtn.setAttribute("aria-pressed", String(state.settings.autoScan));
  el.autoScanBtn.textContent = state.settings.autoScan ? "自動 ON" : "自動 OFF";

  const isLocked = Boolean(state.settings.lockUnitPrices);
  el.priceLockBtn.classList.toggle("is-locked", isLocked);
  el.priceLockBtn.setAttribute("aria-pressed", String(isLocked));
  el.priceLockBtn.textContent = isLocked ? "単価🔒" : "単価";
  el.drawerPriceLockBtn.textContent = isLocked ? "単価ロック ON" : "単価ロック OFF";

  if (el.torchBtn) {
    el.torchBtn.hidden = !camera.torchSupported;
    el.torchBtn.classList.toggle("is-torch-on", camera.torchOn);
    el.torchBtn.setAttribute("aria-pressed", String(camera.torchOn));
  }

  el.pauseResumeBtn.classList.toggle("is-live", !camera.isPaused);
  el.pauseResumeBtn.classList.toggle("is-paused", camera.isPaused);
  el.pauseBtnIcon.textContent = camera.isPaused ? "▶" : "⏸";
  el.pauseBtnText.textContent = camera.isPaused ? "再開" : "停止";
  el.pausedBanner.hidden = !camera.isPaused;

  el.scanNowBtn.disabled = state.isScanning;
  el.scanSpinner.hidden = !state.isScanning;
  el.scanBtnText.textContent = state.isScanning ? "読取中" : "読取";
}

async function performScan({ force = false } = {}) {
  if (state.isScanning) return;
  const { width, height } = camera.getSourceDimensions();
  if (width <= 0 || height <= 0) return;

  state.isScanning = true;
  state.sawMotionSinceLastScan = false;
  state.lastScanAt = Date.now();
  updateHudStatus();

  if (state.abortController) {
    state.abortController.abort();
  }
  state.abortController = new AbortController();

  const t0 = performance.now();

  try {
    const engine = getEffectiveEngine(state.settings);

    let result;
    if (engine === "gemini") {
      const frame = camera.captureFrameDataUrl(1024, 0.80);
      result = await scanWithGemini({
        base64: frame.base64,
        mimeType: frame.mimeType,
        apiKey: state.settings.apiKey,
        model: state.settings.model,
        signal: state.abortController.signal,
      });
    } else {
      const frame = camera.captureFrameCanvas(1150);
      result = await scanLocalOcr({
        canvas: frame.canvas,
        previousRows: state.rows,
        lockedPrices: state.settings.lockUnitPrices ? state.lockedPrices : null,
        onGridDetected: (grid) => {
          if (grid.detected && state.rows.length === grid.itemRowCount) {
            state.tableBox = grid.tableBox;
            state.totalBox = grid.totalBox;
            state.rows = state.rows.map((r, idx) => ({
              ...r,
              quantityBox: grid.quantityBoxes[idx],
              subtotalBox: grid.subtotalBoxes[idx],
              priceBox: grid.priceColumnCandidates.length === 1 ? grid.priceBoxes[idx] : r.priceBox,
            }));
            renderOverlay();
          }
        },
        onProgress: (msg) => {
          el.statusText.textContent = msg;
        },
      });
    }

    state.lastScanElapsedMs = Math.round(performance.now() - t0);

    if (result.tableDetected) {
      state.tableBox = result.tableBox;
      state.totalBox = result.totalBox;
      state.title = result.title || "";
      state.rows = result.rows;
      if (
        state.settings.lockUnitPrices &&
        (!state.lockedPrices || state.lockedPrices.length !== result.rows.length) &&
        result.rows.some((r) => r.unitPrice > 0)
      ) {
        state.lockedPrices = result.rows.map((r) => r.unitPrice);
      }
      state.hasScannedCurrentScene = true;
      motion.markScanned();
      recalculateAndRender();
      const sec = (state.lastScanElapsedMs / 1000).toFixed(1);
      const lockSuffix = result.usedLockedPrices ? "・単価ロック中" : "";
      el.drawerSubtitle.textContent =
        state.title ||
        (engine === "gemini"
          ? `Gemini OCR（${sec}秒）`
          : `ローカルOCR（${sec}秒${lockSuffix}・タップで修正可）`);
      if (result.ocrFallbackNote) {
        showToast("オフラインのため表枠のみ検出しました。セルをタップして数量を入力できます。", 3800);
      }
    } else if (force) {
      showToast("注文表が見つかりませんでした。表全体が画面に収まるよう調整してください。");
    }
  } catch (err) {
    if (err?.name === "AbortError") return;
    if (err?.isAuthError) {
      state.settings = saveSettings({ autoScan: false });
      showToast(err.message, 4500);
    } else if (force || err?.isRateLimit) {
      showToast(err?.message || "読み取り中にエラーが発生しました。", 3800);
    }
  } finally {
    state.isScanning = false;
    updateHudStatus();
  }
}

async function syncAutoTorch(shouldBeOn) {
  if (!camera.torchSupported) return;
  if (shouldBeOn && !state.userDisabledTorch && !camera.torchOn) {
    await camera.setTorch(true).catch(() => {});
  } else if (!shouldBeOn && camera.torchOn) {
    await camera.setTorch(false).catch(() => {});
  }
}

async function startCameraFlow() {
  el.cameraFallback.hidden = true;
  try {
    await camera.start();
    motion.reset();
    state.hasScannedCurrentScene = false;
    await syncAutoTorch(true);
    updateHudStatus();
    renderOverlay();
  } catch (err) {
    el.fallbackMessage.textContent = err?.message || "カメラを起動できませんでした。";
    el.cameraFallback.hidden = false;
    updateHudStatus();
  }
}

async function handlePauseResumeClick() {
  if (!camera.isPaused) {
    camera.pause();
    overlay.setMoving(false);
    await syncAutoTorch(false);
    updateHudStatus();
    renderOverlay();
    if (!state.hasScannedCurrentScene) {
      await performScan({ force: true });
    }
  } else {
    try {
      await camera.resume();
      el.cameraFallback.hidden = true;
      motion.reset();
      state.steadySinceMs = 0;
      await syncAutoTorch(true);
      updateHudStatus();
      renderOverlay();
    } catch (err) {
      el.fallbackMessage.textContent = err?.message || "カメラを再開できませんでした。";
      el.cameraFallback.hidden = false;
      updateHudStatus();
    }
  }
}

async function handleImageSelected(file) {
  if (!file) return;
  try {
    await camera.loadImageFile(file);
    el.cameraFallback.hidden = true;
    motion.reset();
    state.tableBox = null;
    state.totalBox = null;
    state.hasScannedCurrentScene = false;
    await syncAutoTorch(false);
    updateHudStatus();
    renderOverlay();
    await performScan({ force: true });
  } catch (err) {
    showToast(err?.message || "画像の読み込みに失敗しました。");
  }
}

/* Summary Drawer */
function openSummaryDrawer() {
  if (state.rows.length === 0) {
    state.rows = DEFAULT_DEMO_ROWS.map((r) => ({ ...r }));
    recalculateAndRender();
  } else {
    renderSummaryDrawerRows();
  }
  el.summaryDrawerBackdrop.hidden = false;
}

function closeSummaryDrawer() {
  el.summaryDrawerBackdrop.hidden = true;
}

function renderSummaryDrawerRows() {
  el.drawerRowsList.innerHTML = "";
  state.rows.forEach((row, idx) => {
    const card = document.createElement("div");
    card.className = "drawer-row-card";

    const top = document.createElement("div");
    top.className = "drawer-row-top";

    const nameInput = document.createElement("input");
    nameInput.type = "text";
    nameInput.className = "drawer-row-name";
    nameInput.value = row.label;
    nameInput.addEventListener("change", () => {
      state.rows[idx].label = nameInput.value.trim() || `品目 ${idx + 1}`;
      recalculateAndRender();
    });

    const delBtn = document.createElement("button");
    delBtn.type = "button";
    delBtn.className = "drawer-row-del";
    delBtn.textContent = "削除";
    delBtn.addEventListener("click", () => {
      state.rows.splice(idx, 1);
      recalculateAndRender();
    });

    top.append(nameInput, delBtn);

    const bottom = document.createElement("div");
    bottom.className = "drawer-row-bottom";

    const priceWrap = document.createElement("div");
    priceWrap.className = "drawer-price-wrap";
    priceWrap.append("単価 ¥");
    const priceInput = document.createElement("input");
    priceInput.type = "number";
    priceInput.inputMode = "numeric";
    priceInput.min = "0";
    priceInput.className = "drawer-price-input";
    priceInput.value = String(row.unitPrice);
    priceInput.addEventListener("input", () => {
      state.rows[idx].unitPrice = sanitizePrice(priceInput.value);
      if (state.settings.lockUnitPrices) {
        state.lockedPrices = state.rows.map((r) => r.unitPrice);
      }
      recalculateAndRender();
    });
    priceWrap.appendChild(priceInput);

    const stepper = document.createElement("div");
    stepper.className = "stepper";

    const minusBtn = document.createElement("button");
    minusBtn.type = "button";
    minusBtn.textContent = "−";
    minusBtn.addEventListener("click", () => {
      state.rows[idx].quantity = Math.max(0, state.rows[idx].quantity - 1);
      recalculateAndRender();
    });

    const qtyInput = document.createElement("input");
    qtyInput.type = "number";
    qtyInput.inputMode = "numeric";
    qtyInput.min = "0";
    qtyInput.value = String(row.quantity);
    qtyInput.addEventListener("input", () => {
      state.rows[idx].quantity = sanitizeQuantity(qtyInput.value);
      recalculateAndRender();
    });

    const plusBtn = document.createElement("button");
    plusBtn.type = "button";
    plusBtn.textContent = "＋";
    plusBtn.addEventListener("click", () => {
      state.rows[idx].quantity += 1;
      recalculateAndRender();
    });

    stepper.append(minusBtn, qtyInput, plusBtn);

    const subText = document.createElement("div");
    subText.className = "drawer-row-subtotal";
    subText.textContent = formatYen(row.subtotal, true);

    bottom.append(priceWrap, stepper, subText);
    card.append(top, bottom);
    el.drawerRowsList.appendChild(card);
  });
}

/* Quick Cell Editor */
function openCellEditor(idx) {
  const row = state.rows[idx];
  if (!row) return;
  state.editingRowIndex = idx;
  el.cellEditorTitle.textContent = `${row.label} の修正`;
  el.cellQtyInput.value = String(row.quantity);
  el.cellPriceInput.value = String(row.unitPrice);
  updateCellEditorPreview();
  el.cellEditorBackdrop.hidden = false;
}

function closeCellEditor() {
  el.cellEditorBackdrop.hidden = true;
  state.editingRowIndex = -1;
}

function updateCellEditorPreview() {
  const q = sanitizeQuantity(el.cellQtyInput.value);
  const p = sanitizePrice(el.cellPriceInput.value);
  el.cellPreviewSubtotal.textContent = formatYen(q * p, true);
}

function saveCellEditor() {
  const idx = state.editingRowIndex;
  if (idx >= 0 && state.rows[idx]) {
    state.rows[idx].quantity = sanitizeQuantity(el.cellQtyInput.value);
    state.rows[idx].unitPrice = sanitizePrice(el.cellPriceInput.value);
    if (state.settings.lockUnitPrices) {
      state.lockedPrices = state.rows.map((r) => r.unitPrice);
    }
    recalculateAndRender();
  }
  closeCellEditor();
}

/* Settings Modal */
function populateModelSelect() {
  el.modelSelect.innerHTML = "";
  for (const m of AVAILABLE_MODELS) {
    const opt = document.createElement("option");
    opt.value = m.id;
    opt.textContent = m.label;
    el.modelSelect.appendChild(opt);
  }
}

function openSettingsModal() {
  el.apiKeyInput.value = state.settings.apiKey;
  el.apiKeyInput.type = "password";
  el.toggleApiKeyBtn.textContent = "表示";
  el.modelSelect.value = state.settings.model;
  el.modeSelect.value = state.settings.mode === "local" ? "local" : "auto";
  el.intervalRange.value = String(state.settings.scanIntervalMs);
  el.intervalLabel.textContent = `${(state.settings.scanIntervalMs / 1000).toFixed(1)}秒`;
  el.lockPricesCheck.checked = state.settings.lockUnitPrices;
  el.showQtyBadgesCheck.checked = state.settings.showQuantityBadges;
  el.showZeroSubtotalsCheck.checked = state.settings.showZeroSubtotals;
  el.testResultMsg.hidden = true;
  el.settingsBackdrop.hidden = false;
}

function closeSettingsModal() {
  el.settingsBackdrop.hidden = true;
}

/* QR Share Modal */
function getCurrentShareUrl() {
  return `${window.location.origin}${window.location.pathname}`;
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

/* Auto-scan monitoring loop */
function startAutoScanLoop() {
  setInterval(() => {
    if (
      !camera.isActive ||
      camera.isPaused ||
      camera.isStaticImage ||
      !state.settings.autoScan ||
      state.isScanning
    ) {
      overlay.setMoving(false);
      return;
    }

    if (el.cameraVideo.videoWidth <= 0 || el.cameraVideo.videoHeight <= 0) return;

    let sample;
    try {
      sample = motion.sample(el.cameraVideo);
    } catch {
      return;
    }
    overlay.setMoving(sample.isMovingFast);
    if (!sample.isSteady || sample.isMoved) {
      state.sawMotionSinceLastScan = true;
    }

    const now = Date.now();
    if (sample.isSteady) {
      if (state.steadySinceMs === 0) state.steadySinceMs = now;
    } else {
      state.steadySinceMs = 0;
    }

    const steadyElapsed = state.steadySinceMs > 0 ? now - state.steadySinceMs : 0;
    const sinceLastScan = now - state.lastScanAt;

    // Immediate first scan once video frames arrive (unless panning rapidly)
    if (!state.hasScannedCurrentScene && !sample.isMovingFast) {
      performScan({ force: false });
      return;
    }

    const needsScan = sample.sceneChanged || state.sawMotionSinceLastScan;
    if (!needsScan || sample.isMovingFast) return;

    const isLocal = getEffectiveEngine(state.settings) === "local";
    const cooldownMs =
      isLocal && state.sawMotionSinceLastScan
        ? Math.min(state.settings.scanIntervalMs, 700)
        : state.settings.scanIntervalMs;

    // Steady scan OR anti-starvation scan so handheld tremor never stalls auto-scan indefinitely
    if (
      (sample.isSteady && steadyElapsed >= 160 && sinceLastScan >= cooldownMs) ||
      sinceLastScan >= state.settings.scanIntervalMs
    ) {
      performScan({ force: false });
    }
  }, 80);
}

function togglePriceLock() {
  const nextLocked = !state.settings.lockUnitPrices;
  state.settings = saveSettings({ lockUnitPrices: nextLocked });
  if (nextLocked) {
    if (state.rows.some((r) => r.unitPrice > 0)) {
      state.lockedPrices = state.rows.map((r) => r.unitPrice);
      showToast(`単価をロックしました（${state.rows.length}行）`);
    } else {
      state.lockedPrices = null;
      showToast("次の読取後に単価をロックします。");
    }
  } else {
    state.lockedPrices = null;
    showToast("単価ロックを解除しました。");
  }
  updateHudStatus();
}

function bindEvents() {
  el.statusPillBtn.addEventListener("click", openSettingsModal);
  el.qrBtn.addEventListener("click", openQrModal);
  el.torchBtn?.addEventListener("click", async () => {
    try {
      const next = !camera.torchOn;
      await camera.setTorch(next);
      state.userDisabledTorch = !next;
      updateHudStatus();
    } catch {
      showToast("この端末ではライト制御を利用できません。");
    }
  });
  el.settingsBtn?.addEventListener("click", openSettingsModal);

  el.autoScanBtn.addEventListener("click", () => {
    state.settings = saveSettings({ autoScan: !state.settings.autoScan });
    updateHudStatus();
  });

  el.priceLockBtn.addEventListener("click", togglePriceLock);
  el.drawerPriceLockBtn.addEventListener("click", togglePriceLock);

  el.imageFileInput.addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (file) await handleImageSelected(file);
  });

  el.retryCameraBtn.addEventListener("click", startCameraFlow);
  el.pauseResumeBtn.addEventListener("click", handlePauseResumeClick);
  el.scanNowBtn.addEventListener("click", () => performScan({ force: true }));
  el.summaryBtn.addEventListener("click", openSummaryDrawer);

  el.closeDrawerBtn.addEventListener("click", closeSummaryDrawer);
  el.summaryDrawerBackdrop.addEventListener("click", (e) => {
    if (e.target === el.summaryDrawerBackdrop) closeSummaryDrawer();
  });

  el.addRowBtn.addEventListener("click", () => {
    state.rows.push({
      label: `品目 ${state.rows.length + 1}`,
      unitPrice: 0,
      quantity: 1,
      quantityBox: null,
      subtotalBox: null,
    });
    recalculateAndRender();
  });

  el.resetQtyBtn.addEventListener("click", () => {
    state.rows = state.rows.map((r) => ({ ...r, quantity: 0 }));
    recalculateAndRender();
  });

  el.closeCellEditorBtn.addEventListener("click", closeCellEditor);
  el.cellEditorBackdrop.addEventListener("click", (e) => {
    if (e.target === el.cellEditorBackdrop) closeCellEditor();
  });
  el.cellQtyMinusBtn.addEventListener("click", () => {
    el.cellQtyInput.value = String(Math.max(0, sanitizeQuantity(el.cellQtyInput.value) - 1));
    updateCellEditorPreview();
  });
  el.cellQtyPlusBtn.addEventListener("click", () => {
    el.cellQtyInput.value = String(sanitizeQuantity(el.cellQtyInput.value) + 1);
    updateCellEditorPreview();
  });
  el.cellQtyInput.addEventListener("input", updateCellEditorPreview);
  el.cellPriceInput.addEventListener("input", updateCellEditorPreview);
  document.querySelectorAll(".quick-qty-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      el.cellQtyInput.value = btn.dataset.qty || "0";
      updateCellEditorPreview();
    });
  });
  el.saveCellEditorBtn.addEventListener("click", saveCellEditor);

  el.closeSettingsBtn.addEventListener("click", closeSettingsModal);
  el.settingsBackdrop.addEventListener("click", (e) => {
    if (e.target === el.settingsBackdrop) closeSettingsModal();
  });
  el.toggleApiKeyBtn.addEventListener("click", () => {
    const isHidden = el.apiKeyInput.type === "password";
    el.apiKeyInput.type = isHidden ? "text" : "password";
    el.toggleApiKeyBtn.textContent = isHidden ? "隠す" : "表示";
  });
  el.intervalRange.addEventListener("input", () => {
    el.intervalLabel.textContent = `${(Number(el.intervalRange.value) / 1000).toFixed(1)}秒`;
  });

  el.testApiBtn.addEventListener("click", async () => {
    el.testResultMsg.hidden = false;
    el.testResultMsg.className = "test-result";
    el.testResultMsg.textContent = "接続確認中...";
    try {
      await testGeminiConnection(el.apiKeyInput.value, el.modelSelect.value);
      el.testResultMsg.className = "test-result ok";
      el.testResultMsg.textContent = "接続成功！このAPIキーとモデルで読み取り可能です。";
    } catch (err) {
      el.testResultMsg.className = "test-result err";
      el.testResultMsg.textContent = err?.message || "接続テストに失敗しました。";
    }
  });

  el.saveSettingsBtn.addEventListener("click", () => {
    const nextLock = el.lockPricesCheck.checked;
    state.settings = saveSettings({
      apiKey: el.apiKeyInput.value,
      model: el.modelSelect.value,
      mode: el.modeSelect.value,
      scanIntervalMs: Number(el.intervalRange.value),
      lockUnitPrices: nextLock,
      showQuantityBadges: el.showQtyBadgesCheck.checked,
      showZeroSubtotals: el.showZeroSubtotalsCheck.checked,
    });
    if (!nextLock) {
      state.lockedPrices = null;
    } else if (!state.lockedPrices && state.rows.some((r) => r.unitPrice > 0)) {
      state.lockedPrices = state.rows.map((r) => r.unitPrice);
    }
    updateHudStatus();
    renderOverlay();
    closeSettingsModal();
    showToast("設定を保存しました。");
  });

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

  if (typeof ResizeObserver === "function") {
    new ResizeObserver(() => renderOverlay()).observe(el.cameraStage);
  }
  window.addEventListener("resize", renderOverlay);
  window.visualViewport?.addEventListener("resize", () => {
    renderOverlay();
  });
  el.cameraVideo.addEventListener("loadedmetadata", renderOverlay);

  // iOS Standalone PWA: resume camera stream if suspended when returning from background
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && !camera.isPaused && !camera.isStaticImage) {
      const tracks = camera.stream?.getVideoTracks?.() || [];
      const hasLive = tracks.some((t) => t.readyState === "live");
      if (!hasLive) {
        startCameraFlow();
      }
    }
  });
}

function registerServiceWorker() {
  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("./sw.js").catch(() => {
      // Non-fatal if SW registration fails in dev environments
    });
  }
}

async function init() {
  try {
    if (el.appVersionBadge) {
      el.appVersionBadge.textContent = APP_VERSION;
    }
    populateModelSelect();
    bindEvents();
    updateHudStatus();
    window.__ORDER_OCR_BOOTED__ = true;
    recalculateAndRender();
    registerServiceWorker();
    startAutoScanLoop();
    await startCameraFlow();
    if (getEffectiveEngine(state.settings) === "local") {
      prewarmLocalOcr();
    }
  } catch (err) {
    if (el.fallbackMessage) {
      el.fallbackMessage.textContent = err?.message || "アプリの初期化に失敗しました。";
    }
    if (el.cameraFallback) {
      el.cameraFallback.hidden = false;
    }
    if (el.statusText) {
      el.statusText.textContent = "初期化エラー";
    }
  }
}

init();
