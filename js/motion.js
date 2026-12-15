const SAMPLE_SIZE = 64;

/**
 * Compute zero-mean mean absolute difference between two equal-length luma buffers.
 * Immune to global brightness/exposure shifts and 50/60Hz LED flicker.
 */
export function computeZeroMeanMad(a, b) {
  if (!a || !b || a.length === 0 || a.length !== b.length) return 0;
  const len = a.length;
  let sumA = 0;
  let sumB = 0;
  for (let i = 0; i < len; i++) {
    sumA += a[i];
    sumB += b[i];
  }
  const meanA = sumA / len;
  const meanB = sumB / len;

  let diffSum = 0;
  for (let i = 0; i < len; i++) {
    diffSum += Math.abs(a[i] - meanA - (b[i] - meanB));
  }
  return diffSum / len;
}

/**
 * Lightweight frame stability & scene change detector using a 64x64 grayscale buffer.
 */
export class MotionDetector {
  constructor(options = {}) {
    this.steadyThreshold = options.steadyThreshold ?? 10.0;
    this.changeThreshold = options.changeThreshold ?? 5.0;
    this.movingBlurThreshold = options.movingBlurThreshold ?? 18.0;

    this._canvas = document.createElement("canvas");
    this._canvas.width = SAMPLE_SIZE;
    this._canvas.height = SAMPLE_SIZE;
    this._ctx = this._canvas.getContext("2d", { willReadFrequently: true });

    this._prevLuma = null;
    this._refLuma = null;
  }

  /**
   * Sample a video or canvas element and compute exposure-invariant frame & reference diffs.
   */
  sample(source) {
    if (!source || !this._ctx) {
      return { frameDiff: 0, sceneDiff: 0, isSteady: false, isMoved: false, isMovingFast: false, sceneChanged: false };
    }

    this._ctx.drawImage(source, 0, 0, SAMPLE_SIZE, SAMPLE_SIZE);
    const { data } = this._ctx.getImageData(0, 0, SAMPLE_SIZE, SAMPLE_SIZE);
    const len = SAMPLE_SIZE * SAMPLE_SIZE;
    const luma = new Uint8Array(len);

    for (let i = 0, p = 0; i < len; i++, p += 4) {
      luma[i] = (data[p] * 77 + data[p + 1] * 150 + data[p + 2] * 29) >> 8;
    }

    const frameDiff = this._prevLuma ? computeZeroMeanMad(luma, this._prevLuma) : 0;
    const sceneDiff = this._refLuma ? computeZeroMeanMad(luma, this._refLuma) : 999;

    this._prevLuma = luma;

    return {
      frameDiff,
      sceneDiff,
      isSteady: frameDiff <= this.steadyThreshold,
      isMoved: frameDiff > 4.0,
      isMovingFast: frameDiff >= this.movingBlurThreshold,
      sceneChanged: sceneDiff >= this.changeThreshold,
    };
  }

  /**
   * Snapshot the most recently sampled frame as the reference for future scene-change checks.
   */
  markScanned() {
    if (this._prevLuma) {
      this._refLuma = new Uint8Array(this._prevLuma);
    }
  }

  reset() {
    this._prevLuma = null;
    this._refLuma = null;
  }
}
