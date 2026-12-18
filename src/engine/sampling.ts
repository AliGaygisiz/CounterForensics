import type { RgbImage } from './types.ts';

export interface Point2D {
  x: number;
  y: number;
}

/** Row-major 3x3 homography matrix of length 9. */
export type HomographyMatrix = Float64Array;

const BICUBIC_A = -0.75;

/**
 * Validates that an `RgbImage` has non-negative integer dimensions and matching buffer length.
 */
export function validateRgbImage(img: RgbImage, fnName: string): void {
  const { width, height, data } = img;
  if (!Number.isInteger(width) || width < 0 || !Number.isInteger(height) || height < 0) {
    throw new RangeError(
      `${fnName}: width (${width}) and height (${height}) must be non-negative integers`,
    );
  }
  const expected = width * height * 3;
  if (data.length !== expected) {
    throw new RangeError(
      `${fnName}: RGB buffer length (${data.length}) does not match width * height * 3 (${expected})`,
    );
  }
}

/**
 * Returns a fresh shallow-cloned `RgbImage` with an independent copy of `data`.
 */
export function cloneRgbImage(img: RgbImage): RgbImage {
  return {
    data: new Uint8ClampedArray(img.data),
    width: img.width,
    height: img.height,
  };
}

/**
 * Clamps an integer pixel index into `[0, maxExclusive - 1]`.
 */
export function clampIndex(index: number, maxExclusive: number): number {
  if (maxExclusive <= 1) return 0;
  if (index <= 0) return 0;
  const maxIdx = maxExclusive - 1;
  return index >= maxIdx ? maxIdx : index;
}

/**
 * Clamps a continuous coordinate into `[0, maxCoord]`. Non-finite inputs clamp to `0`.
 */
export function clampCoordinate(coord: number, maxCoord: number): number {
  if (!Number.isFinite(coord) || maxCoord <= 0 || coord <= 0) return 0;
  return coord >= maxCoord ? maxCoord : coord;
}

/**
 * Keys cubic convolution weight (`a = -0.75`, Catmull-Rom / OpenCV INTER_CUBIC family).
 * Satisfies exact partition of unity across the 4 support taps around any fractional offset.
 */
export function cubicWeight(distance: number): number {
  const d = Math.abs(distance);
  if (d < 1) {
    return ((BICUBIC_A + 2) * d - (BICUBIC_A + 3)) * d * d + 1;
  }
  if (d < 2) {
    return (((BICUBIC_A * d - 5 * BICUBIC_A) * d + 8 * BICUBIC_A) * d) - 4 * BICUBIC_A;
  }
  return 0;
}

/**
 * Bilinearly samples a single channel (`0 = R, 1 = G, 2 = B`) at continuous coordinates `(x, y)`
 * with clamped border coordinates.
 */
export function sampleBilinearChannel(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  x: number,
  y: number,
  channel: number,
): number {
  if (width <= 0 || height <= 0) return 0;

  const cx = clampCoordinate(x, width - 1);
  const cy = clampCoordinate(y, height - 1);
  const x0 = Math.floor(cx);
  const y0 = Math.floor(cy);
  const x1 = x0 + 1 < width ? x0 + 1 : x0;
  const y1 = y0 + 1 < height ? y0 + 1 : y0;

  const fx = cx - x0;
  const fy = cy - y0;
  const oneMinusFx = 1 - fx;
  const oneMinusFy = 1 - fy;

  const row0 = y0 * width;
  const row1 = y1 * width;
  const i00 = (row0 + x0) * 3 + channel;
  const i10 = (row0 + x1) * 3 + channel;
  const i01 = (row1 + x0) * 3 + channel;
  const i11 = (row1 + x1) * 3 + channel;

  return (
    oneMinusFx * oneMinusFy * data[i00] +
    fx * oneMinusFy * data[i10] +
    oneMinusFx * fy * data[i01] +
    fx * fy * data[i11]
  );
}

/**
 * Bilinearly samples RGB values at continuous coordinates `(x, y)` with clamped border indexing.
 */
export function sampleBilinear(
  img: RgbImage,
  x: number,
  y: number,
  out: [number, number, number] = [0, 0, 0],
): [number, number, number] {
  const { data, width, height } = img;
  if (width <= 0 || height <= 0) {
    out[0] = 0;
    out[1] = 0;
    out[2] = 0;
    return out;
  }

  const cx = clampCoordinate(x, width - 1);
  const cy = clampCoordinate(y, height - 1);
  const x0 = Math.floor(cx);
  const y0 = Math.floor(cy);
  const x1 = x0 + 1 < width ? x0 + 1 : x0;
  const y1 = y0 + 1 < height ? y0 + 1 : y0;

  const fx = cx - x0;
  const fy = cy - y0;
  const w00 = (1 - fx) * (1 - fy);
  const w10 = fx * (1 - fy);
  const w01 = (1 - fx) * fy;
  const w11 = fx * fy;

  const row0 = y0 * width;
  const row1 = y1 * width;
  const i00 = (row0 + x0) * 3;
  const i10 = (row0 + x1) * 3;
  const i01 = (row1 + x0) * 3;
  const i11 = (row1 + x1) * 3;

  out[0] = w00 * data[i00] + w10 * data[i10] + w01 * data[i01] + w11 * data[i11];
  out[1] =
    w00 * data[i00 + 1] + w10 * data[i10 + 1] + w01 * data[i01 + 1] + w11 * data[i11 + 1];
  out[2] =
    w00 * data[i00 + 2] + w10 * data[i10 + 2] + w01 * data[i01 + 2] + w11 * data[i11 + 2];
  return out;
}

/**
 * Bicubic (Keys / Catmull-Rom `a = -0.75`) RGB sampling at continuous coordinates `(x, y)`
 * with clamped border indexing. Output channels are clamped to `[0, 255]`.
 */
export function sampleBicubic(
  img: RgbImage,
  x: number,
  y: number,
  out: [number, number, number] = [0, 0, 0],
): [number, number, number] {
  const { data, width, height } = img;
  if (width <= 0 || height <= 0) {
    out[0] = 0;
    out[1] = 0;
    out[2] = 0;
    return out;
  }

  const cx = clampCoordinate(x, width - 1);
  const cy = clampCoordinate(y, height - 1);
  const ix = Math.floor(cx);
  const iy = Math.floor(cy);
  const fx = cx - ix;
  const fy = cy - iy;

  const wx0 = cubicWeight(1 + fx);
  const wx1 = cubicWeight(fx);
  const wx2 = cubicWeight(1 - fx);
  const wx3 = cubicWeight(2 - fx);

  const wy0 = cubicWeight(1 + fy);
  const wy1 = cubicWeight(fy);
  const wy2 = cubicWeight(1 - fy);
  const wy3 = cubicWeight(2 - fy);

  const sx0 = clampIndex(ix - 1, width) * 3;
  const sx1 = clampIndex(ix, width) * 3;
  const sx2 = clampIndex(ix + 1, width) * 3;
  const sx3 = clampIndex(ix + 2, width) * 3;

  const sy0 = clampIndex(iy - 1, height) * width * 3;
  const sy1 = clampIndex(iy, height) * width * 3;
  const sy2 = clampIndex(iy + 1, height) * width * 3;
  const sy3 = clampIndex(iy + 2, height) * width * 3;

  const r0 =
    wx0 * data[sy0 + sx0] +
    wx1 * data[sy0 + sx1] +
    wx2 * data[sy0 + sx2] +
    wx3 * data[sy0 + sx3];
  const r1 =
    wx0 * data[sy1 + sx0] +
    wx1 * data[sy1 + sx1] +
    wx2 * data[sy1 + sx2] +
    wx3 * data[sy1 + sx3];
  const r2 =
    wx0 * data[sy2 + sx0] +
    wx1 * data[sy2 + sx1] +
    wx2 * data[sy2 + sx2] +
    wx3 * data[sy2 + sx3];
  const r3 =
    wx0 * data[sy3 + sx0] +
    wx1 * data[sy3 + sx1] +
    wx2 * data[sy3 + sx2] +
    wx3 * data[sy3 + sx3];

  const g0 =
    wx0 * data[sy0 + sx0 + 1] +
    wx1 * data[sy0 + sx1 + 1] +
    wx2 * data[sy0 + sx2 + 1] +
    wx3 * data[sy0 + sx3 + 1];
  const g1 =
    wx0 * data[sy1 + sx0 + 1] +
    wx1 * data[sy1 + sx1 + 1] +
    wx2 * data[sy1 + sx2 + 1] +
    wx3 * data[sy1 + sx3 + 1];
  const g2 =
    wx0 * data[sy2 + sx0 + 1] +
    wx1 * data[sy2 + sx1 + 1] +
    wx2 * data[sy2 + sx2 + 1] +
    wx3 * data[sy2 + sx3 + 1];
  const g3 =
    wx0 * data[sy3 + sx0 + 1] +
    wx1 * data[sy3 + sx1 + 1] +
    wx2 * data[sy3 + sx2 + 1] +
    wx3 * data[sy3 + sx3 + 1];

  const b0 =
    wx0 * data[sy0 + sx0 + 2] +
    wx1 * data[sy0 + sx1 + 2] +
    wx2 * data[sy0 + sx2 + 2] +
    wx3 * data[sy0 + sx3 + 2];
  const b1 =
    wx0 * data[sy1 + sx0 + 2] +
    wx1 * data[sy1 + sx1 + 2] +
    wx2 * data[sy1 + sx2 + 2] +
    wx3 * data[sy1 + sx3 + 2];
  const b2 =
    wx0 * data[sy2 + sx0 + 2] +
    wx1 * data[sy2 + sx1 + 2] +
    wx2 * data[sy2 + sx2 + 2] +
    wx3 * data[sy2 + sx3 + 2];
  const b3 =
    wx0 * data[sy3 + sx0 + 2] +
    wx1 * data[sy3 + sx1 + 2] +
    wx2 * data[sy3 + sx2 + 2] +
    wx3 * data[sy3 + sx3 + 2];

  const r = wy0 * r0 + wy1 * r1 + wy2 * r2 + wy3 * r3;
  const g = wy0 * g0 + wy1 * g1 + wy2 * g2 + wy3 * g3;
  const b = wy0 * b0 + wy1 * b1 + wy2 * b2 + wy3 * b3;

  out[0] = r < 0 ? 0 : r > 255 ? 255 : r;
  out[1] = g < 0 ? 0 : g > 255 ? 255 : g;
  out[2] = b < 0 ? 0 : b > 255 ? 255 : b;
  return out;
}

/**
 * Solves the 3x3 projective homography `H` mapping 4 source points to 4 destination points
 * (`h[8] = 1`) using Gaussian elimination with partial pivoting.
 */
export function solveHomography(
  src: readonly [Point2D, Point2D, Point2D, Point2D],
  dst: readonly [Point2D, Point2D, Point2D, Point2D],
): HomographyMatrix {
  // Augmented 8x9 linear system [A | b]
  const n = 8;
  const aug = new Float64Array(n * (n + 1));

  for (let i = 0; i < 4; i++) {
    const { x, y } = src[i];
    const { x: u, y: v } = dst[i];

    const r1 = 2 * i * (n + 1);
    aug[r1 + 0] = x;
    aug[r1 + 1] = y;
    aug[r1 + 2] = 1;
    aug[r1 + 6] = -u * x;
    aug[r1 + 7] = -u * y;
    aug[r1 + 8] = u;

    const r2 = (2 * i + 1) * (n + 1);
    aug[r2 + 3] = x;
    aug[r2 + 4] = y;
    aug[r2 + 5] = 1;
    aug[r2 + 6] = -v * x;
    aug[r2 + 7] = -v * y;
    aug[r2 + 8] = v;
  }

  for (let col = 0; col < n; col++) {
    let pivotRow = col;
    let pivotAbs = Math.abs(aug[col * (n + 1) + col]);
    for (let row = col + 1; row < n; row++) {
      const candidate = Math.abs(aug[row * (n + 1) + col]);
      if (candidate > pivotAbs) {
        pivotAbs = candidate;
        pivotRow = row;
      }
    }

    if (pivotAbs < 1e-12) {
      throw new Error('solveHomography: degenerate or collinear point configuration');
    }

    if (pivotRow !== col) {
      const rowA = col * (n + 1);
      const rowB = pivotRow * (n + 1);
      for (let k = col; k <= n; k++) {
        const tmp = aug[rowA + k];
        aug[rowA + k] = aug[rowB + k];
        aug[rowB + k] = tmp;
      }
    }

    const pivotRowOffset = col * (n + 1);
    const pivotVal = aug[pivotRowOffset + col];
    for (let row = col + 1; row < n; row++) {
      const rowOffset = row * (n + 1);
      const factor = aug[rowOffset + col] / pivotVal;
      if (factor === 0) continue;
      aug[rowOffset + col] = 0;
      for (let k = col + 1; k <= n; k++) {
        aug[rowOffset + k] -= factor * aug[pivotRowOffset + k];
      }
    }
  }

  const h = new Float64Array(9);
  for (let row = n - 1; row >= 0; row--) {
    const rowOffset = row * (n + 1);
    let sum = aug[rowOffset + n];
    for (let k = row + 1; k < n; k++) {
      sum -= aug[rowOffset + k] * h[k];
    }
    h[row] = sum / aug[rowOffset + row];
  }
  h[8] = 1;
  return h;
}

/**
 * Inverts a 3x3 homography matrix normalized so `H_inv[8] = 1` (when non-zero).
 */
export function invertHomography(H: HomographyMatrix): HomographyMatrix {
  if (H.length !== 9) {
    throw new RangeError(`invertHomography: expected 9-element matrix, got ${H.length}`);
  }
  const a = H[0], b = H[1], c = H[2];
  const d = H[3], e = H[4], f = H[5];
  const g = H[6], h = H[7], i = H[8];

  const c00 = e * i - f * h;
  const c01 = -(d * i - f * g);
  const c02 = d * h - e * g;
  const c10 = -(b * i - c * h);
  const c11 = a * i - c * g;
  const c12 = -(a * h - b * g);
  const c20 = b * f - c * e;
  const c21 = -(a * f - c * d);
  const c22 = a * e - b * d;

  const det = a * c00 + b * c01 + c * c02;
  if (Math.abs(det) < 1e-12) {
    throw new Error('invertHomography: matrix is singular');
  }

  const inv = new Float64Array(9);
  const invDet = 1 / det;
  inv[0] = c00 * invDet;
  inv[1] = c10 * invDet;
  inv[2] = c20 * invDet;
  inv[3] = c01 * invDet;
  inv[4] = c11 * invDet;
  inv[5] = c21 * invDet;
  inv[6] = c02 * invDet;
  inv[7] = c12 * invDet;
  inv[8] = c22 * invDet;

  if (Math.abs(inv[8]) > 1e-12) {
    const scale = 1 / inv[8];
    for (let k = 0; k < 9; k++) {
      inv[k] *= scale;
    }
    inv[8] = 1;
  }

  return inv;
}

/**
 * Applies a 3x3 projective homography to `(x, y)`.
 */
export function applyHomography(H: HomographyMatrix, x: number, y: number): Point2D {
  const w = H[6] * x + H[7] * y + H[8];
  const invW = Math.abs(w) > 1e-12 ? 1 / w : 1;
  return {
    x: (H[0] * x + H[1] * y + H[2]) * invW,
    y: (H[3] * x + H[4] * y + H[5]) * invW,
  };
}
