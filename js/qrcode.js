/**
 * Pure ES-Module ISO/IEC 18004 QR Code Generator (Byte mode, Error Correction Level M, Versions 1-10).
 * Supports up to 214 UTF-8 bytes with zero external dependencies.
 */

// Version 1..10 EC-M tables: totalCodewords, ecPerBlock, data block sizes
const VERSION_SPECS = [
  null,
  { version: 1, total: 26, ecPerBlock: 10, blocks: [16], align: [] },
  { version: 2, total: 44, ecPerBlock: 16, blocks: [28], align: [6, 18] },
  { version: 3, total: 70, ecPerBlock: 26, blocks: [44], align: [6, 22] },
  { version: 4, total: 100, ecPerBlock: 18, blocks: [32, 32], align: [6, 26] },
  { version: 5, total: 134, ecPerBlock: 24, blocks: [43, 43], align: [6, 30] },
  { version: 6, total: 172, ecPerBlock: 16, blocks: [27, 27, 27, 27], align: [6, 34] },
  { version: 7, total: 196, ecPerBlock: 18, blocks: [31, 31, 31, 31], align: [6, 22, 38] },
  { version: 8, total: 242, ecPerBlock: 22, blocks: [38, 38, 39, 39], align: [6, 24, 42] },
  { version: 9, total: 292, ecPerBlock: 22, blocks: [36, 36, 36, 37, 37], align: [6, 26, 46] },
  { version: 10, total: 346, ecPerBlock: 26, blocks: [43, 43, 43, 43, 44], align: [6, 28, 50] },
];

// GF(256) with primitive polynomial 0x11D
const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
(() => {
  let x = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x;
    GF_EXP[i + 255] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
})();

function gfMul(a, b) {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

function buildGeneratorPoly(degree) {
  let poly = new Uint8Array([1]);
  for (let i = 0; i < degree; i++) {
    const next = new Uint8Array(poly.length + 1);
    const factor = GF_EXP[i];
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], factor);
    }
    poly = next;
  }
  return poly;
}

function computeReedSolomon(data, ecCount) {
  const gen = buildGeneratorPoly(ecCount);
  const res = new Uint8Array(ecCount);
  for (let i = 0; i < data.length; i++) {
    const factor = data[i] ^ res[0];
    res.copyWithin(0, 1);
    res[ecCount - 1] = 0;
    if (factor !== 0) {
      for (let j = 0; j < ecCount; j++) {
        res[j] ^= gfMul(gen[j + 1], factor);
      }
    }
  }
  return res;
}

function encodeByteData(bytes, spec) {
  const totalDataCodewords = spec.blocks.reduce((sum, n) => sum + n, 0);
  const totalDataBits = totalDataCodewords * 8;
  const countBits = spec.version <= 9 ? 8 : 16;

  const bits = [];
  const pushBits = (val, len) => {
    for (let i = len - 1; i >= 0; i--) {
      bits.push((val >> i) & 1);
    }
  };

  // Mode indicator 0100 (Byte)
  pushBits(0b0100, 4);
  pushBits(bytes.length, countBits);
  for (let i = 0; i < bytes.length; i++) {
    pushBits(bytes[i], 8);
  }

  // Terminator (up to 4 zero bits)
  const remaining = totalDataBits - bits.length;
  const termLen = Math.min(4, Math.max(0, remaining));
  for (let i = 0; i < termLen; i++) bits.push(0);

  // Byte align
  while (bits.length % 8 !== 0) bits.push(0);

  // Convert to bytes and pad with 0xEC / 0x11
  const codewords = new Uint8Array(totalDataCodewords);
  for (let i = 0; i < bits.length; i += 8) {
    let b = 0;
    for (let k = 0; k < 8; k++) b = (b << 1) | bits[i + k];
    codewords[i >> 3] = b;
  }

  let idx = bits.length >> 3;
  let padToggle = true;
  while (idx < totalDataCodewords) {
    codewords[idx++] = padToggle ? 0xec : 0x11;
    padToggle = !padToggle;
  }

  // Split into blocks & compute ECC
  const dataBlocks = [];
  const ecBlocks = [];
  let offset = 0;
  for (const blockLen of spec.blocks) {
    const slice = codewords.slice(offset, offset + blockLen);
    offset += blockLen;
    dataBlocks.push(slice);
    ecBlocks.push(computeReedSolomon(slice, spec.ecPerBlock));
  }

  // Interleave data codewords, then EC codewords
  const out = [];
  const maxDataLen = Math.max(...spec.blocks);
  for (let i = 0; i < maxDataLen; i++) {
    for (const blk of dataBlocks) {
      if (i < blk.length) out.push(blk[i]);
    }
  }
  for (let i = 0; i < spec.ecPerBlock; i++) {
    for (const ec of ecBlocks) {
      out.push(ec[i]);
    }
  }
  return new Uint8Array(out);
}

function createMatrix(size) {
  // modules: 0 (light), 1 (dark); isFunc: true if reserved function pattern
  const modules = Array.from({ length: size }, () => new Uint8Array(size));
  const isFunc = Array.from({ length: size }, () => new Uint8Array(size));

  const setFunc = (r, c, dark) => {
    if (r >= 0 && r < size && c >= 0 && c < size) {
      modules[r][c] = dark ? 1 : 0;
      isFunc[r][c] = 1;
    }
  };

  const drawFinder = (r0, c0) => {
    for (let dr = -1; dr <= 7; dr++) {
      for (let dc = -1; dc <= 7; dc++) {
        const r = r0 + dr;
        const c = c0 + dc;
        if (r < 0 || r >= size || c < 0 || c >= size) continue;
        const inOuter = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
        const onBorder = dr === 0 || dr === 6 || dc === 0 || dc === 6;
        const inCenter = dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4;
        setFunc(r, c, inOuter && (onBorder || inCenter));
      }
    }
  };

  drawFinder(0, 0);
  drawFinder(0, size - 7);
  drawFinder(size - 7, 0);

  // Timing patterns
  for (let i = 8; i < size - 8; i++) {
    setFunc(6, i, i % 2 === 0);
    setFunc(i, 6, i % 2 === 0);
  }

  // Dark module
  setFunc(size - 8, 8, true);

  return { modules, isFunc, setFunc };
}

function placeAlignmentPatterns(spec, size, isFunc, setFunc) {
  const coords = spec.align;
  if (!coords || coords.length === 0) return;

  for (const rCenter of coords) {
    for (const cCenter of coords) {
      // Skip if overlapping any of the 3 finder patterns
      const nearTop = rCenter <= 8;
      const nearBottom = rCenter >= size - 9;
      const nearLeft = cCenter <= 8;
      const nearRight = cCenter >= size - 9;
      if ((nearTop && nearLeft) || (nearTop && nearRight) || (nearBottom && nearLeft)) {
        continue;
      }
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) {
          const dark = Math.max(Math.abs(dr), Math.abs(dc)) !== 1;
          setFunc(rCenter + dr, cCenter + dc, dark);
        }
      }
    }
  }
}

function reserveFormatAndVersion(version, size, setFunc) {
  // Reserve format info around top-left, top-right, bottom-left
  for (let i = 0; i <= 8; i++) {
    if (i !== 6) {
      setFunc(8, i, false);
      setFunc(i, 8, false);
    }
  }
  for (let i = 0; i < 8; i++) {
    setFunc(8, size - 1 - i, false);
  }
  for (let i = 0; i < 7; i++) {
    setFunc(size - 1 - i, 8, false);
  }

  // Version info for V7..V10 (Golay(18,6) generator 0x1F25)
  if (version >= 7) {
    let rem = version;
    for (let i = 0; i < 12; i++) {
      rem = (rem << 1) ^ (((rem >> 11) & 1) * 0x1f25);
    }
    const bits = (version << 12) | rem;
    for (let i = 0; i < 18; i++) {
      const bit = ((bits >> i) & 1) === 1;
      const a = Math.floor(i / 3);
      const b = size - 11 + (i % 3);
      setFunc(a, b, bit);
      setFunc(b, a, bit);
    }
  }
}

function placeDataBits(modules, isFunc, size, codewords) {
  let bitIndex = 0;
  const totalBits = codewords.length * 8;
  let upward = true;

  for (let rightCol = size - 1; rightCol >= 1; rightCol -= 2) {
    if (rightCol === 6) rightCol = 5;
    for (let step = 0; step < size; step++) {
      const r = upward ? size - 1 - step : step;
      for (let offset = 0; offset < 2; offset++) {
        const c = rightCol - offset;
        if (!isFunc[r][c]) {
          let bit = 0;
          if (bitIndex < totalBits) {
            const byte = codewords[bitIndex >> 3];
            bit = (byte >> (7 - (bitIndex & 7))) & 1;
            bitIndex++;
          }
          modules[r][c] = bit;
        }
      }
    }
    upward = !upward;
  }
}

function maskBit(maskId, r, c) {
  switch (maskId) {
    case 0: return (r + c) % 2 === 0;
    case 1: return r % 2 === 0;
    case 2: return c % 3 === 0;
    case 3: return (r + c) % 3 === 0;
    case 4: return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
    case 5: return ((r * c) % 2) + ((r * c) % 3) === 0;
    case 6: return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0;
    case 7: return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0;
    default: return false;
  }
}

function writeFormatInfo(modules, size, maskId) {
  // EC Level M = 0b00
  const data = (0b00 << 3) | (maskId & 0b111);
  let rem = data;
  for (let i = 0; i < 10; i++) {
    rem = (rem << 1) ^ (((rem >> 9) & 1) * 0x537);
  }
  const bits = ((data << 10) | rem) ^ 0x5412;

  for (let i = 0; i <= 5; i++) modules[8][i] = (bits >> i) & 1;
  modules[8][7] = (bits >> 6) & 1;
  modules[8][8] = (bits >> 7) & 1;
  modules[7][8] = (bits >> 8) & 1;
  for (let i = 9; i < 15; i++) modules[14 - i][8] = (bits >> i) & 1;

  for (let i = 0; i < 8; i++) modules[8][size - 1 - i] = (bits >> i) & 1;
  for (let i = 8; i < 15; i++) modules[size - 15 + i][8] = (bits >> i) & 1;
}

function evaluatePenalty(modules, size) {
  let penalty = 0;

  // Rule 1: 5+ consecutive same-color modules in rows/cols
  for (let r = 0; r < size; r++) {
    let run = 1;
    for (let c = 1; c < size; c++) {
      if (modules[r][c] === modules[r][c - 1]) {
        run++;
      } else {
        if (run >= 5) penalty += 3 + (run - 5);
        run = 1;
      }
    }
    if (run >= 5) penalty += 3 + (run - 5);
  }
  for (let c = 0; c < size; c++) {
    let run = 1;
    for (let r = 1; r < size; r++) {
      if (modules[r][c] === modules[r - 1][c]) {
        run++;
      } else {
        if (run >= 5) penalty += 3 + (run - 5);
        run = 1;
      }
    }
    if (run >= 5) penalty += 3 + (run - 5);
  }

  // Rule 2: 2x2 blocks of same color
  for (let r = 0; r < size - 1; r++) {
    for (let c = 0; c < size - 1; c++) {
      const v = modules[r][c];
      if (v === modules[r][c + 1] && v === modules[r + 1][c] && v === modules[r + 1][c + 1]) {
        penalty += 3;
      }
    }
  }

  // Rule 3: finder-like 1:1:3:1:1 patterns
  const matchPattern = (arr) => {
    for (let i = 0; i <= arr.length - 11; i++) {
      if (
        (arr[i] === 1 && arr[i + 1] === 0 && arr[i + 2] === 1 && arr[i + 3] === 1 &&
          arr[i + 4] === 1 && arr[i + 5] === 0 && arr[i + 6] === 1 &&
          arr[i + 7] === 0 && arr[i + 8] === 0 && arr[i + 9] === 0 && arr[i + 10] === 0) ||
        (arr[i] === 0 && arr[i + 1] === 0 && arr[i + 2] === 0 && arr[i + 3] === 0 &&
          arr[i + 4] === 1 && arr[i + 5] === 0 && arr[i + 6] === 1 &&
          arr[i + 7] === 1 && arr[i + 8] === 1 && arr[i + 9] === 0 && arr[i + 10] === 1)
      ) {
        penalty += 40;
      }
    }
  };
  const colBuf = new Uint8Array(size);
  for (let r = 0; r < size; r++) matchPattern(modules[r]);
  for (let c = 0; c < size; c++) {
    for (let r = 0; r < size; r++) colBuf[r] = modules[r][c];
    matchPattern(colBuf);
  }

  // Rule 4: balance of dark modules
  let dark = 0;
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      if (modules[r][c]) dark++;
    }
  }
  const pct = (dark * 100) / (size * size);
  const k = Math.floor(Math.abs(pct - 50) / 5);
  penalty += k * 10;

  return penalty;
}

/**
 * Generate a QR code boolean matrix for the given UTF-8 text (EC Level M, Versions 1-10).
 */
export function generateQrMatrix(text) {
  if (typeof text !== "string" || text.length === 0) {
    throw new Error("QRコードにする文字列を入力してください。");
  }

  const bytes = new TextEncoder().encode(text);
  let chosen = null;
  for (let v = 1; v <= 10; v++) {
    const spec = VERSION_SPECS[v];
    const capBits = spec.blocks.reduce((s, n) => s + n, 0) * 8;
    const headerBits = 4 + (v <= 9 ? 8 : 16);
    if (headerBits + bytes.length * 8 <= capBits) {
      chosen = spec;
      break;
    }
  }

  if (!chosen) {
    throw new Error("URLまたはテキストが長すぎます（最大214バイトまで対応）。");
  }

  const size = chosen.version * 4 + 17;
  const codewords = encodeByteData(bytes, chosen);
  const { modules: baseModules, isFunc, setFunc } = createMatrix(size);

  placeAlignmentPatterns(chosen, size, isFunc, setFunc);
  reserveFormatAndVersion(chosen.version, size, setFunc);
  placeDataBits(baseModules, isFunc, size, codewords);

  let bestMask = 0;
  let bestPenalty = Infinity;
  let bestModules = null;

  for (let maskId = 0; maskId < 8; maskId++) {
    const candidate = baseModules.map((row) => new Uint8Array(row));
    for (let r = 0; r < size; r++) {
      for (let c = 0; c < size; c++) {
        if (!isFunc[r][c] && maskBit(maskId, r, c)) {
          candidate[r][c] ^= 1;
        }
      }
    }
    writeFormatInfo(candidate, size, maskId);
    const p = evaluatePenalty(candidate, size);
    if (p < bestPenalty) {
      bestPenalty = p;
      bestMask = maskId;
      bestModules = candidate;
    }
  }

  return {
    version: chosen.version,
    size,
    maskId: bestMask,
    modules: bestModules,
  };
}

/**
 * Render QR code onto an HTMLCanvasElement.
 */
export function renderQrToCanvas(
  canvas,
  text,
  { scale = 6, margin = 4, darkColor = "#000000", lightColor = "#ffffff" } = {}
) {
  const qr = generateQrMatrix(text);
  const totalDim = (qr.size + margin * 2) * scale;
  canvas.width = totalDim;
  canvas.height = totalDim;

  const ctx = canvas.getContext("2d");
  ctx.fillStyle = lightColor;
  ctx.fillRect(0, 0, totalDim, totalDim);

  ctx.fillStyle = darkColor;
  for (let r = 0; r < qr.size; r++) {
    for (let c = 0; c < qr.size; c++) {
      if (qr.modules[r][c]) {
        ctx.fillRect((c + margin) * scale, (r + margin) * scale, scale, scale);
      }
    }
  }
  return qr;
}

/**
 * Render QR code as a crisp self-contained SVG string.
 */
export function renderQrToSvg(
  text,
  { margin = 4, darkColor = "#000000", lightColor = "#ffffff" } = {}
) {
  const qr = generateQrMatrix(text);
  const dim = qr.size + margin * 2;
  const rects = [];
  for (let r = 0; r < qr.size; r++) {
    for (let c = 0; c < qr.size; c++) {
      if (qr.modules[r][c]) {
        rects.push(`<rect x="${c + margin}" y="${r + margin}" width="1" height="1"/>`);
      }
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${dim} ${dim}" shape-rendering="crispEdges" role="img" aria-label="QRコード"><rect width="${dim}" height="${dim}" fill="${lightColor}"/><g fill="${darkColor}">${rects.join("")}</g></svg>`;
}
