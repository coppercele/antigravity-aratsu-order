export class CameraError extends Error {
  constructor(message, code = "CAMERA_ERROR") {
    super(message);
    this.name = "CameraError";
    this.code = code;
  }
}

function withTimeout(promise, ms, timeoutMessage) {
  let timer = null;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => {
        reject(new CameraError(timeoutMessage, "CAMERA_TIMEOUT"));
      }, ms);
    }),
  ]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

/**
 * Manages rear camera stream, instant freeze-frame canvas pause/resume, and static image loading.
 */
export class CameraController {
  constructor(videoEl, freezeCanvasEl) {
    this.video = videoEl;
    this.freezeCanvas = freezeCanvasEl;
    this.freezeCtx = freezeCanvasEl.getContext("2d");
    this.stream = null;
    this.isPaused = false;
    this.isStaticImage = false;
    this.isActive = false;
    this.torchSupported = false;
    this.torchOn = false;

    // Critical attributes for iOS Safari inline playback
    this.video.playsInline = true;
    this.video.setAttribute("playsinline", "");
    this.video.setAttribute("webkit-playsinline", "");
    this.video.muted = true;
    this.video.autoplay = true;
  }

  async start() {
    if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== "function") {
      throw new CameraError(
        "カメラAPIを利用できません。HTTPS接続（GitHub Pages等）で開くか、右上の「画像」ボタンから写真を読み込んでください。",
        "HTTPS_REQUIRED"
      );
    }

    const constraintsList = [
      {
        video: {
          facingMode: { ideal: "environment" },
          width: { ideal: 1920 },
          height: { ideal: 1080 },
        },
        audio: false,
      },
      { video: { facingMode: "environment" }, audio: false },
      { video: true, audio: false },
    ];

    let lastErr = null;
    for (const constraints of constraintsList) {
      try {
        this.stream = await withTimeout(
          navigator.mediaDevices.getUserMedia(constraints),
          10000,
          "カメラの起動がタイムアウトしました。「カメラを起動」ボタンをタップしてください。"
        );
        break;
      } catch (err) {
        lastErr = err;
        if (err instanceof CameraError) {
          throw err;
        }
        if (err?.name === "NotAllowedError" || err?.name === "PermissionDeniedError") {
          throw new CameraError(
            "カメラのアクセス許可が拒否されました。ブラウザの設定でカメラを許可するか、「画像」ボタンから写真を読み込んでください。",
            "PERMISSION_DENIED"
          );
        }
      }
    }

    if (!this.stream) {
      throw new CameraError(
        `カメラを起動できませんでした（${lastErr?.message || "不明なエラー"}）。「画像」ボタンから写真を読み込むこともできます。`,
        "START_FAILED"
      );
    }

    this.video.srcObject = this.stream;
    try {
      await withTimeout(
        this.video.play(),
        8000,
        "カメラ映像の再生が開始できませんでした。「カメラを起動」ボタンをタップしてください。"
      );
    } catch (err) {
      this.stop();
      if (err instanceof CameraError) throw err;
      throw new CameraError(
        "カメラ映像の自動再生がブロックされました。「カメラを起動」ボタンをタップしてください。",
        "AUTOPLAY_BLOCKED"
      );
    }

    this.isActive = true;
    this.isPaused = false;
    this.isStaticImage = false;
    this.freezeCanvas.hidden = true;
    this.video.hidden = false;

    this.torchSupported = false;
    this.torchOn = false;
    try {
      const track = this.stream.getVideoTracks()[0];
      const caps = typeof track?.getCapabilities === "function" ? track.getCapabilities() : null;
      this.torchSupported = Boolean(caps && caps.torch);
    } catch {
      this.torchSupported = false;
    }
  }

  async setTorch(enabled) {
    const track = this.stream?.getVideoTracks?.()[0];
    if (!track || !this.torchSupported) {
      this.torchOn = false;
      return false;
    }
    await track.applyConstraints({ advanced: [{ torch: Boolean(enabled) }] });
    this.torchOn = Boolean(enabled);
    return this.torchOn;
  }

  /**
   * Freeze the current live video frame onto freezeCanvas without stopping the stream.
   */
  pause() {
    if (this.isPaused && !this.freezeCanvas.hidden) return;
    if (this.video.videoWidth > 0 && this.video.videoHeight > 0) {
      this.freezeCanvas.width = this.video.videoWidth;
      this.freezeCanvas.height = this.video.videoHeight;
      this.freezeCtx.drawImage(
        this.video,
        0,
        0,
        this.freezeCanvas.width,
        this.freezeCanvas.height
      );
      this.freezeCanvas.hidden = false;
    }
    if (!this.video.paused) {
      this.video.pause();
    }
    this.isPaused = true;
  }

  /**
   * Resume live camera feed from paused or static-image state.
   */
  async resume() {
    this.isStaticImage = false;
    this.freezeCanvas.hidden = true;

    if (!this.stream || !this.isActive) {
      await this.start();
      return;
    }

    const tracks = this.stream.getVideoTracks();
    const hasLiveTrack = tracks.some((t) => t.readyState === "live");
    if (!hasLiveTrack) {
      await this.start();
      return;
    }

    this.video.hidden = false;
    await this.video.play();
    this.isPaused = false;
  }

  /**
   * Decode a local image file (respecting EXIF orientation) into freezeCanvas.
   */
  async loadImageFile(file) {
    if (!file) throw new CameraError("画像ファイルが選択されていません。", "INVALID_FILE");

    let bitmap = null;
    let imgEl = null;
    let width = 0;
    let height = 0;

    if (typeof createImageBitmap === "function") {
      try {
        bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
      } catch {
        bitmap = await createImageBitmap(file);
      }
      width = bitmap.width;
      height = bitmap.height;
    } else {
      const url = URL.createObjectURL(file);
      try {
        imgEl = await new Promise((resolve, reject) => {
          const img = new Image();
          img.onload = () => resolve(img);
          img.onerror = reject;
          img.src = url;
        });
        width = imgEl.naturalWidth;
        height = imgEl.naturalHeight;
      } finally {
        URL.revokeObjectURL(url);
      }
    }

    this.freezeCanvas.width = width;
    this.freezeCanvas.height = height;
    this.freezeCtx.clearRect(0, 0, width, height);
    this.freezeCtx.drawImage(bitmap || imgEl, 0, 0, width, height);
    if (bitmap && typeof bitmap.close === "function") {
      bitmap.close();
    }

    if (this.video && !this.video.paused) {
      this.video.pause();
    }
    this.freezeCanvas.hidden = false;
    this.isPaused = true;
    this.isStaticImage = true;

    return { width, height };
  }

  stop() {
    if (this.stream) {
      for (const track of this.stream.getTracks()) {
        track.stop();
      }
      this.stream = null;
    }
    this.video.srcObject = null;
    this.isActive = false;
    this.isPaused = false;
    this.isStaticImage = false;
    this.torchOn = false;
    this.torchSupported = false;
  }

  getActiveElement() {
    return this.isPaused || this.isStaticImage ? this.freezeCanvas : this.video;
  }

  getSourceDimensions() {
    if (this.isPaused || this.isStaticImage) {
      return {
        width: this.freezeCanvas.width || 0,
        height: this.freezeCanvas.height || 0,
      };
    }
    return {
      width: this.video.videoWidth || 0,
      height: this.video.videoHeight || 0,
    };
  }

  /**
   * Capture current active frame resized proportionally to maxDim as a Canvas (no JPEG overhead).
   */
  captureFrameCanvas(maxDim = 960) {
    const source = this.getActiveElement();
    const { width: srcW, height: srcH } = this.getSourceDimensions();
    if (!source || srcW <= 0 || srcH <= 0) {
      throw new CameraError("映像フレームを取得できませんでした。", "NO_FRAME");
    }

    const scale = Math.min(1, maxDim / Math.max(srcW, srcH));
    const width = Math.max(1, Math.round(srcW * scale));
    const height = Math.max(1, Math.round(srcH * scale));

    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    ctx.drawImage(source, 0, 0, width, height);

    return { width, height, canvas };
  }

  /**
   * Capture current active frame resized proportionally to maxDim as JPEG base64 + canvas.
   */
  captureFrameDataUrl(maxDim = 1024, quality = 0.80) {
    const { width, height, canvas } = this.captureFrameCanvas(maxDim);
    const dataUrl = canvas.toDataURL("image/jpeg", quality);
    const base64 = dataUrl.split(",")[1] || "";

    return {
      base64,
      mimeType: "image/jpeg",
      width,
      height,
      canvas,
    };
  }
}
