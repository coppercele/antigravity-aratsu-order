const SAMPLE_SIZE = 64;

/**
 * Lightweight frame stability & scene change detector using a 64x64 grayscale buffer.
 */
export class MotionDetector {
  constructor(options = {}) {
    this.steadyThreshold = options.steadyThreshold ?? 6.5;
    this.changeThreshold = options.changeThreshold ?? 5.5;
    this.movingBlurThreshold = options.movingBlurThreshold ?? 12.0;

    this._canvas = document.createElement("canvas");
    this._canvas.width = SAMPLE_SIZE;
    this._canvas.height = SAMPLE_SIZE;
    this._ctx = this._canvas.getContext("2d", { willReadFrequently: true });

    this._prevLuma = null;
    this._refLuma = null;
  }

  /**
   * Sample a video or canvas element and compute frame-to-frame and reference diffs.
   */
  sample(source) {
    if (!source || !this._ctx) {
      return { frameDiff: 0, sceneDiff: 0, isSteady: false, isMovingFast: false, sceneChanged: false };
    }

    this._ctx.drawImage(source, 0, 0, SAMPLE_SIZE, SAMPLE_SIZE);
    const { data } = this._ctx.getImageData(0, 0, SAMPLE_SIZE, SAMPLE_SIZE);
    const len = SAMPLE_SIZE * SAMPLE_SIZE;
    const luma = new Uint8Array(len);

    for (let i = 0, p = 0; i < len; i++, p += 4) {
      luma[i] = (data[p] * 77 + data[p + 1] * 150 + data[p + 2] * 29) >> 8;
    }

    let frameDiff = 0;
    if (this._prevLuma) {
      let sum = 0;
      for (let i = 0; i < len; i++) {
        sum += Math.abs(luma[i] - this._prevLuma[i]);
      }
      frameDiff = sum / len;
    }

    let sceneDiff = 999;
    if (this._refLuma) {
      let sum = 0;
      for (let i = 0; i < len; i++) {
        sum += Math.abs(luma[i] - this._refLuma[i]);
      }
      sceneDiff = sum / len;
    }

    this._prevLuma = luma;

    return {
      frameDiff,
      sceneDiff,
      isSteady: frameDiff <= this.steadyThreshold,
      isMoved: frameDiff > 3.8,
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
