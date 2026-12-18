import {
  clampIndex,
  cloneRgbImage,
  sampleBicubic,
  sampleBilinearChannel,
  solveHomography,
  validateRgbImage,
  type Point2D,
} from './sampling.ts';
import type { CropRatioMode, RgbImage, RngFunction } from './types.ts';

const LUMA_GRAIN_NORM = 1 / Math.sqrt(0.21);
const CHROMA_GRAIN_NORM = 256 / 70;

/**
 * Reflects an out-of-bounds index into `[0, dim - 1]` while preserving even/odd parity.
 * Requires `dim >= 2`. Guarantees every tap of the 5x5 Malvar-He-Cutler kernel hits
 * the intended Bayer color site even along image borders and corners.
 */
function bayerReflectIndex(idx: number, dim: number): number {
  let i = idx;
  while (i < 0 || i >= dim) {
    if (i < 0) {
      i = -i;
    } else {
      i = 2 * (dim - 1) - i;
    }
  }
  return i;
}

/**
 * Fills a `Float32Array` with i.i.d. standard normal `N(0, 1)` samples using Box-Muller.
 */
function fillGaussianField(target: Float32Array, rng: RngFunction): void {
  const len = target.length;
  let i = 0;
  while (i < len) {
    const rawU1 = rng();
    const rawU2 = rng();
    const u1 = Number.isFinite(rawU1)
      ? Math.max(1e-12, Math.min(1 - 1e-12, rawU1))
      : 0.5;
    const u2 = Number.isFinite(rawU2) ? rawU2 - Math.floor(rawU2) : 0;

    const mag = Math.sqrt(-2.0 * Math.log(u1));
    const angle = 2.0 * Math.PI * u2;
    target[i++] = mag * Math.cos(angle);
    if (i < len) {
      target[i++] = mag * Math.sin(angle);
    }
  }
}

/**
 * Applies the 3x3 luminance grain spatial correlation kernel:
 * `[0.05, 0.1, 0.05; 0.1, 0.4, 0.1; 0.05, 0.1, 0.05]`
 * normalized to preserve unit variance on white Gaussian input.
 */
function filterLumaGrainField(
  src: Float32Array,
  width: number,
  height: number,
): Float32Array {
  const dst = new Float32Array(width * height);
  for (let y = 0; y < height; y++) {
    const ym1 = clampIndex(y - 1, height) * width;
    const y0 = y * width;
    const yp1 = clampIndex(y + 1, height) * width;

    for (let x = 0; x < width; x++) {
      const xm1 = clampIndex(x - 1, width);
      const xp1 = clampIndex(x + 1, width);

      const corners =
        src[ym1 + xm1] + src[ym1 + xp1] + src[yp1 + xm1] + src[yp1 + xp1];
      const edges =
        src[ym1 + x] + src[yp1 + x] + src[y0 + xm1] + src[y0 + xp1];
      const center = src[y0 + x];

      dst[y0 + x] = (0.4 * center + 0.1 * edges + 0.05 * corners) * LUMA_GRAIN_NORM;
    }
  }
  return dst;
}

/**
 * Applies a wider separable 5x5 binomial low-pass kernel (`[1, 4, 6, 4, 1] / 16`)
 * to chroma noise fields, normalized to preserve unit variance.
 */
function filterChromaGrainField(
  src: Float32Array,
  width: number,
  height: number,
): Float32Array {
  const temp = new Float32Array(width * height);
  const dst = new Float32Array(width * height);

  // Horizontal pass
  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) {
      const xm2 = clampIndex(x - 2, width);
      const xm1 = clampIndex(x - 1, width);
      const xp1 = clampIndex(x + 1, width);
      const xp2 = clampIndex(x + 2, width);
      temp[row + x] =
        (src[row + xm2] +
          4 * src[row + xm1] +
          6 * src[row + x] +
          4 * src[row + xp1] +
          src[row + xp2]) *
        0.0625;
    }
  }

  // Vertical pass + unit-variance normalization
  const scale = 0.0625 * CHROMA_GRAIN_NORM;
  for (let y = 0; y < height; y++) {
    const ym2 = clampIndex(y - 2, height) * width;
    const ym1 = clampIndex(y - 1, height) * width;
    const y0 = y * width;
    const yp1 = clampIndex(y + 1, height) * width;
    const yp2 = clampIndex(y + 2, height) * width;

    for (let x = 0; x < width; x++) {
      dst[y0 + x] =
        (temp[ym2 + x] +
          4 * temp[ym1 + x] +
          6 * temp[y0 + x] +
          4 * temp[yp1 + x] +
          temp[yp2 + x]) *
        scale;
    }
  }

  return dst;
}

/**
 * Horizontal mirror flip. Non-mutating; returns a cloned buffer when inactive.
 */
export function applyFlip(img: RgbImage, active: boolean): RgbImage {
  validateRgbImage(img, 'applyFlip');
  const { data, width, height } = img;
  if (!active || width <= 1 || height === 0) {
    return cloneRgbImage(img);
  }

  const out = new Uint8ClampedArray(data.length);
  for (let y = 0; y < height; y++) {
    const rowOffset = y * width;
    for (let x = 0; x < width; x++) {
      const srcIdx = (rowOffset + (width - 1 - x)) * 3;
      const dstIdx = (rowOffset + x) * 3;
      out[dstIdx] = data[srcIdx];
      out[dstIdx + 1] = data[srcIdx + 1];
      out[dstIdx + 2] = data[srcIdx + 2];
    }
  }

  return { data: out, width, height };
}

/**
 * Center-crops an RGB image to the target aspect ratio.
 * Non-mutating; `'Original'` returns an identical cloned image.
 */
export function applyCrop(img: RgbImage, ratioMode: CropRatioMode): RgbImage {
  validateRgbImage(img, 'applyCrop');
  const { data, width, height } = img;
  if (ratioMode === 'Original' || width === 0 || height === 0) {
    return cloneRgbImage(img);
  }

  let targetRatio: number;
  switch (ratioMode) {
    case '1:1 (Square)':
      targetRatio = 1.0;
      break;
    case '4:5 (Portrait)':
      targetRatio = 4 / 5;
      break;
    case '16:9 (Landscape)':
      targetRatio = 16 / 9;
      break;
    case '9:16 (Story)':
      targetRatio = 9 / 16;
      break;
  }

  const currentRatio = width / height;
  let newWidth = width;
  let newHeight = height;
  let startX = 0;
  let startY = 0;

  if (currentRatio > targetRatio) {
    newWidth = Math.max(1, Math.min(width, Math.floor(height * targetRatio)));
    startX = Math.floor((width - newWidth) / 2);
  } else {
    newHeight = Math.max(1, Math.min(height, Math.floor(width / targetRatio)));
    startY = Math.floor((height - newHeight) / 2);
  }

  const out = new Uint8ClampedArray(newWidth * newHeight * 3);
  const rowByteLen = newWidth * 3;
  for (let y = 0; y < newHeight; y++) {
    const srcStart = ((startY + y) * width + startX) * 3;
    const dstStart = y * rowByteLen;
    out.set(data.subarray(srcStart, srcStart + rowByteLen), dstStart);
  }

  return { data: out, width: newWidth, height: newHeight };
}

/**
 * Applies subtle perspective camera tilt via exact 3x3 inverse homography,
 * crops to the largest valid axis-aligned rectangle inscribed inside the warped trapezoid,
 * and bicubic-resizes back to `(width, height)` in a single resampling pass.
 * Produces zero black or mirrored border artifacts.
 */
export function applyPerspectiveTiltInscribed(
  img: RgbImage,
  strength: number,
): RgbImage {
  validateRgbImage(img, 'applyPerspectiveTiltInscribed');
  const { width, height } = img;
  if (!Number.isFinite(strength) || strength <= 0 || width < 4 || height < 4) {
    return cloneRgbImage(img);
  }

  const s = Math.min(1, strength);
  const offset = s * Math.min(width, height) * 0.08;
  const cropX = Math.ceil(offset);
  const cropY = Math.ceil(offset);
  const cropW = width - 2 * cropX;
  const cropH = height - cropY;

  if (cropW < 2 || cropH < 2) {
    return cloneRgbImage(img);
  }

  const srcPts: [Point2D, Point2D, Point2D, Point2D] = [
    { x: 0, y: 0 },
    { x: width - 1, y: 0 },
    { x: 0, y: height - 1 },
    { x: width - 1, y: height - 1 },
  ];
  const dstPts: [Point2D, Point2D, Point2D, Point2D] = [
    { x: offset, y: offset },
    { x: width - 1 - offset, y: offset },
    { x: 0, y: height - 1 },
    { x: width - 1, y: height - 1 },
  ];

  // Solve inverse homography directly: warped destination (u, v) -> source (sx, sy)
  const hInv = solveHomography(dstPts, srcPts);
  const h0 = hInv[0], h1 = hInv[1], h2 = hInv[2];
  const h3 = hInv[3], h4 = hInv[4], h5 = hInv[5];
  const h6 = hInv[6], h7 = hInv[7], h8 = hInv[8];

  const out = new Uint8ClampedArray(width * height * 3);
  const rgb: [number, number, number] = [0, 0, 0];
  const scaleU = (cropW - 1) / (width - 1);
  const scaleV = (cropH - 1) / (height - 1);

  for (let oy = 0; oy < height; oy++) {
    const v = cropY + oy * scaleV;
    const h1v2 = h1 * v + h2;
    const h4v5 = h4 * v + h5;
    const h7v8 = h7 * v + h8;
    const rowOffset = oy * width;

    for (let ox = 0; ox < width; ox++) {
      const u = cropX + ox * scaleU;
      const w = h6 * u + h7v8;
      const invW = Math.abs(w) > 1e-12 ? 1 / w : 1;
      const sx = (h0 * u + h1v2) * invW;
      const sy = (h3 * u + h4v5) * invW;

      sampleBicubic(img, sx, sy, rgb);
      const dstIdx = (rowOffset + ox) * 3;
      out[dstIdx] = Math.round(rgb[0]);
      out[dstIdx + 1] = Math.round(rgb[1]);
      out[dstIdx + 2] = Math.round(rgb[2]);
    }
  }

  return { data: out, width, height };
}

/**
 * Disrupts synthetic pixel lattices with a subtle center rotation (`0..1.5 deg`)
 * combined with an inscribed zoom-to-fit rescale (`s_inscribed(theta) * (1 + 0.02 * strength)`)
 * using Catmull-Rom bicubic interpolation (`a = -0.75`). Zero border padding.
 */
export function applyMicroRescaleGridBreak(
  img: RgbImage,
  strength: number,
): RgbImage {
  validateRgbImage(img, 'applyMicroRescaleGridBreak');
  const { width, height } = img;
  if (!Number.isFinite(strength) || strength <= 0 || width < 2 || height < 2) {
    return cloneRgbImage(img);
  }

  const s = Math.min(1, strength);
  const theta = (s * 1.5 * Math.PI) / 180;
  const cosT = Math.cos(theta);
  const sinT = Math.sin(theta);

  const cx = (width - 1) * 0.5;
  const cy = (height - 1) * 0.5;
  const maxAspect = Math.max(cx / cy, cy / cx);
  const inscribedScale = Math.abs(cosT) + maxAspect * Math.abs(sinT);
  const scale = inscribedScale * (1 + 0.02 * s);
  const invScale = 1 / scale;

  const a = cosT * invScale;
  const b = sinT * invScale;

  const out = new Uint8ClampedArray(width * height * 3);
  const rgb: [number, number, number] = [0, 0, 0];

  for (let y = 0; y < height; y++) {
    const dy = y - cy;
    const bDy = b * dy;
    const aDy = a * dy;
    const rowOffset = y * width;

    for (let x = 0; x < width; x++) {
      const dx = x - cx;
      const sx = cx + a * dx + bDy;
      const sy = cy - b * dx + aDy;

      sampleBicubic(img, sx, sy, rgb);
      const dstIdx = (rowOffset + x) * 3;
      out[dstIdx] = Math.round(rgb[0]);
      out[dstIdx + 1] = Math.round(rgb[1]);
      out[dstIdx + 2] = Math.round(rgb[2]);
    }
  }

  return { data: out, width, height };
}

/**
 * Samples an authentic single-channel RGGB Bayer Color Filter Array mosaic and reconstructs
 * full RGB using Malvar-He-Cutler (5x5 gradient-corrected linear) demosaicing with
 * parity-preserving border indexing.
 */
export function applyBayerCfaDemosaic(img: RgbImage, active: boolean): RgbImage {
  validateRgbImage(img, 'applyBayerCfaDemosaic');
  const { data, width, height } = img;
  if (!active || width < 2 || height < 2) {
    return cloneRgbImage(img);
  }

  // Step 1: Sample RGGB single-channel mosaic
  // (even y, even x) -> R, (even y, odd x) -> Gr, (odd y, even x) -> Gb, (odd y, odd x) -> B
  const mosaic = new Float32Array(width * height);
  for (let y = 0; y < height; y++) {
    const row = y * width;
    const oddY = (y & 1) === 1;
    for (let x = 0; x < width; x++) {
      const oddX = (x & 1) === 1;
      const channel = oddY ? (oddX ? 2 : 1) : oddX ? 1 : 0;
      mosaic[row + x] = data[(row + x) * 3 + channel];
    }
  }

  // Precompute parity-preserving coordinate maps for 5x5 neighborhood offsets [-2..+2]
  const xMap = new Int32Array(width + 4);
  for (let i = -2; i < width + 2; i++) {
    xMap[i + 2] = bayerReflectIndex(i, width);
  }
  const yMap = new Int32Array(height + 4);
  for (let i = -2; i < height + 2; i++) {
    yMap[i + 2] = bayerReflectIndex(i, height) * width;
  }

  // Step 2: 5x5 Malvar-He-Cutler gradient-corrected linear demosaicing
  const out = new Uint8ClampedArray(width * height * 3);

  for (let y = 0; y < height; y++) {
    const ym2 = yMap[y];
    const ym1 = yMap[y + 1];
    const y0 = yMap[y + 2];
    const yp1 = yMap[y + 3];
    const yp2 = yMap[y + 4];
    const oddY = (y & 1) === 1;
    const dstRow = y * width;

    for (let x = 0; x < width; x++) {
      const xm2 = xMap[x];
      const xm1 = xMap[x + 1];
      const x0 = xMap[x + 2];
      const xp1 = xMap[x + 3];
      const xp2 = xMap[x + 4];
      const oddX = (x & 1) === 1;

      const c00 = mosaic[y0 + x0];
      const m0m1 = mosaic[y0 + xm1];
      const m0p1 = mosaic[y0 + xp1];
      const mm10 = mosaic[ym1 + x0];
      const mp10 = mosaic[yp1 + x0];

      const m0m2 = mosaic[y0 + xm2];
      const m0p2 = mosaic[y0 + xp2];
      const mm20 = mosaic[ym2 + x0];
      const mp20 = mosaic[yp2 + x0];

      const diagSum =
        mosaic[ym1 + xm1] +
        mosaic[ym1 + xp1] +
        mosaic[yp1 + xm1] +
        mosaic[yp1 + xp1];

      let r: number;
      let g: number;
      let b: number;

      if (!oddY && !oddX) {
        // R site
        const axial2 = m0m2 + m0p2 + mm20 + mp20;
        r = c00;
        g = (4 * c00 + 2 * (m0m1 + m0p1 + mm10 + mp10) - axial2) * 0.125;
        b = (12 * c00 + 4 * diagSum - 3 * axial2) * 0.0625;
      } else if (!oddY && oddX) {
        // Gr site (G at R-row, B-col)
        const horiz2 = m0m2 + m0p2;
        const vert2 = mm20 + mp20;
        g = c00;
        r = (10 * c00 + 8 * (m0m1 + m0p1) - 2 * diagSum - 2 * horiz2 + vert2) * 0.0625;
        b = (10 * c00 + 8 * (mm10 + mp10) - 2 * diagSum - 2 * vert2 + horiz2) * 0.0625;
      } else if (oddY && !oddX) {
        // Gb site (G at B-row, R-col)
        const horiz2 = m0m2 + m0p2;
        const vert2 = mm20 + mp20;
        g = c00;
        r = (10 * c00 + 8 * (mm10 + mp10) - 2 * diagSum - 2 * vert2 + horiz2) * 0.0625;
        b = (10 * c00 + 8 * (m0m1 + m0p1) - 2 * diagSum - 2 * horiz2 + vert2) * 0.0625;
      } else {
        // B site
        const axial2 = m0m2 + m0p2 + mm20 + mp20;
        r = (12 * c00 + 4 * diagSum - 3 * axial2) * 0.0625;
        g = (4 * c00 + 2 * (m0m1 + m0p1 + mm10 + mp10) - axial2) * 0.125;
        b = c00;
      }

      const dstIdx = (dstRow + x) * 3;
      out[dstIdx] = Math.round(r);
      out[dstIdx + 1] = Math.round(g);
      out[dstIdx + 2] = Math.round(b);
    }
  }

  return { data: out, width, height };
}

/**
 * Applies physically grounded quadratic radial (`r^2`) lateral chromatic aberration
 * to Red and Blue channels around the optical center while keeping Green unchanged
 * and clamping sample coordinates to image bounds (zero black border fringes).
 */
export function applyRadialChromaticAberration(
  img: RgbImage,
  strength: number,
): RgbImage {
  validateRgbImage(img, 'applyRadialChromaticAberration');
  const { data, width, height } = img;
  if (!Number.isFinite(strength) || strength <= 0 || width <= 1 || height <= 1) {
    return cloneRgbImage(img);
  }

  const s = Math.min(1, strength);
  const cx = (width - 1) * 0.5;
  const cy = (height - 1) * 0.5;
  const rMaxSq = cx * cx + cy * cy;
  if (rMaxSq <= 0) {
    return cloneRgbImage(img);
  }

  const k = s * 0.012;
  const out = new Uint8ClampedArray(data.length);

  for (let y = 0; y < height; y++) {
    const oy = y - cy;
    const oySq = oy * oy;
    const rowOffset = y * width;

    for (let x = 0; x < width; x++) {
      const ox = x - cx;
      const rSq = (ox * ox + oySq) / rMaxSq;
      const factor = k * rSq;

      const rx = cx + ox * (1 - factor);
      const ry = cy + oy * (1 - factor);
      const bx = cx + ox * (1 + factor);
      const by = cy + oy * (1 + factor);

      const dstIdx = (rowOffset + x) * 3;
      out[dstIdx] = Math.round(sampleBilinearChannel(data, width, height, rx, ry, 0));
      out[dstIdx + 1] = data[dstIdx + 1];
      out[dstIdx + 2] = Math.round(sampleBilinearChannel(data, width, height, bx, by, 2));
    }
  }

  return { data: out, width, height };
}

/**
 * Applies natural `cos^4`-like radial lens vignetting:
 * `g(r) = 1 - (strength * 0.45) * r^2 * (1 + 0.35 * r^2)` for normalized `r in [0, 1]`.
 */
export function applyLensVignetting(img: RgbImage, strength: number): RgbImage {
  validateRgbImage(img, 'applyLensVignetting');
  const { data, width, height } = img;
  if (!Number.isFinite(strength) || strength <= 0 || width === 0 || height === 0) {
    return cloneRgbImage(img);
  }

  const s = Math.min(1, strength);
  const cx = (width - 1) * 0.5;
  const cy = (height - 1) * 0.5;
  const invCx = cx > 0 ? 1 / cx : 0;
  const invCy = cy > 0 ? 1 / cy : 0;
  const coeff = s * 0.45;

  const out = new Uint8ClampedArray(data.length);

  for (let y = 0; y < height; y++) {
    const ny = (y - cy) * invCy;
    const nySq = ny * ny;
    const rowOffset = y * width;

    for (let x = 0; x < width; x++) {
      const nx = (x - cx) * invCx;
      const rSq = 0.5 * (nx * nx + nySq);
      const gain = Math.max(0, 1 - coeff * rSq * (1 + 0.35 * rSq));

      const idx = (rowOffset + x) * 3;
      out[idx] = Math.round(data[idx] * gain);
      out[idx + 1] = Math.round(data[idx + 1] * gain);
      out[idx + 2] = Math.round(data[idx + 2] * gain);
    }
  }

  return { data: out, width, height };
}

/**
 * Applies sensor-realistic heteroscedastic Poisson-Gaussian ISO grain:
 * 80% spatially correlated luminance noise (3x3 clumping kernel) + 20% wider low-frequency
 * chroma noise (5x5 binomial kernel), with signal-dependent shot + read amplitude
 * `sigma(Y) = sqrt((Y_norm * 0.035 + 0.004) * strength)`.
 * Accepts an optional uniform `[0, 1)` PRNG for deterministic testing.
 */
export function applySensorIsoGrain(
  img: RgbImage,
  strength: number,
  rng: RngFunction = Math.random,
): RgbImage {
  validateRgbImage(img, 'applySensorIsoGrain');
  const { data, width, height } = img;
  if (!Number.isFinite(strength) || strength <= 0 || width === 0 || height === 0) {
    return cloneRgbImage(img);
  }

  const s = Math.min(1, strength);
  const pixelCount = width * height;

  const rawY = new Float32Array(pixelCount);
  const rawCr = new Float32Array(pixelCount);
  const rawCb = new Float32Array(pixelCount);

  fillGaussianField(rawY, rng);
  fillGaussianField(rawCr, rng);
  fillGaussianField(rawCb, rng);

  const lumaNoise = filterLumaGrainField(rawY, width, height);
  const crNoise = filterChromaGrainField(rawCr, width, height);
  const cbNoise = filterChromaGrainField(rawCb, width, height);

  const out = new Uint8ClampedArray(data.length);

  for (let i = 0; i < pixelCount; i++) {
    const idx = i * 3;
    const r = data[idx];
    const g = data[idx + 1];
    const b = data[idx + 2];

    const yNorm = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
    const sigma = Math.sqrt((yNorm * 0.035 + 0.004) * s) * 255;

    const dY = 0.8 * sigma * lumaNoise[i];
    const dCr = 0.2 * sigma * crNoise[i];
    const dCb = 0.2 * sigma * cbNoise[i];

    out[idx] = Math.round(r + dY + 1.402 * dCr);
    out[idx + 1] = Math.round(g + dY - 0.344136 * dCb - 0.714136 * dCr);
    out[idx + 2] = Math.round(b + dY + 1.772 * dCb);
  }

  return { data: out, width, height };
}
