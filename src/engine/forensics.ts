import { clampIndex, cloneRgbImage, validateRgbImage } from './sampling.ts';
import type { RgbImage } from './types.ts';

/**
 * Exact 19-comparator median-of-9 network (Paeth, Graphics Gems).
 * Computes the exact 5th order statistic of 9 numbers with zero heap allocations.
 */
export function median9(
  a0: number,
  a1: number,
  a2: number,
  a3: number,
  a4: number,
  a5: number,
  a6: number,
  a7: number,
  a8: number,
): number {
  let t: number;

  // Sort triple (a0, a1, a2)
  if (a0 > a1) { t = a0; a0 = a1; a1 = t; }
  if (a1 > a2) { t = a1; a1 = a2; a2 = t; }
  if (a0 > a1) { t = a0; a0 = a1; a1 = t; }

  // Sort triple (a3, a4, a5)
  if (a3 > a4) { t = a3; a3 = a4; a4 = t; }
  if (a4 > a5) { t = a4; a4 = a5; a5 = t; }
  if (a3 > a4) { t = a3; a3 = a4; a4 = t; }

  // Sort triple (a6, a7, a8)
  if (a6 > a7) { t = a6; a6 = a7; a7 = t; }
  if (a7 > a8) { t = a7; a7 = a8; a8 = t; }
  if (a6 > a7) { t = a6; a6 = a7; a7 = t; }

  // Max of minimums -> lo
  let lo = a0 > a3 ? a0 : a3;
  if (a6 > lo) lo = a6;

  // Min of maximums -> hi
  let hi = a2 < a5 ? a2 : a5;
  if (a8 < hi) hi = a8;

  // Median of middles -> mid
  let m0 = a1;
  let m1 = a4;
  let m2 = a7;
  if (m0 > m1) { t = m0; m0 = m1; m1 = t; }
  if (m1 > m2) { t = m1; m1 = m2; m2 = t; }
  const mid = m0 > m1 ? m0 : m1;

  // Median of (lo, mid, hi)
  let x = lo;
  let y = mid;
  let z = hi;
  if (x > y) { t = x; x = y; y = t; }
  if (y > z) { t = y; y = z; z = t; }
  return x > y ? x : y;
}

/**
 * Computes the Scanner Noise Residual Map using a fast edge-preserving 3x3 median denoiser:
 * `R(x, y, c) = clamp(round(|I(x, y, c) - median3x3(I)(x, y, c)| * gain), 0, 255)`.
 *
 * When `grayscale` is `true`, collapses the amplified RGB residual into a high-contrast
 * BT.601 luminance visualization. Does not mutate `img`.
 */
export function computeNoiseResidual(
  img: RgbImage,
  gain = 12,
  grayscale = false,
): RgbImage {
  validateRgbImage(img, 'computeNoiseResidual');
  const { data, width, height } = img;
  if (width === 0 || height === 0) {
    return cloneRgbImage(img);
  }

  const out = new Uint8ClampedArray(data.length);
  if (!Number.isFinite(gain) || gain <= 0) {
    return { data: out, width, height };
  }

  const xMap = new Int32Array(width + 2);
  for (let i = -1; i <= width; i++) {
    xMap[i + 1] = clampIndex(i, width) * 3;
  }

  const yMap = new Int32Array(height + 2);
  for (let i = -1; i <= height; i++) {
    yMap[i + 1] = clampIndex(i, height) * width * 3;
  }

  for (let y = 0; y < height; y++) {
    const ym1 = yMap[y];
    const y0 = yMap[y + 1];
    const yp1 = yMap[y + 2];
    const dstRow = y * width * 3;

    for (let x = 0; x < width; x++) {
      const xm1 = xMap[x];
      const x0 = xMap[x + 1];
      const xp1 = xMap[x + 2];

      const i00 = ym1 + xm1;
      const i01 = ym1 + x0;
      const i02 = ym1 + xp1;
      const i10 = y0 + xm1;
      const i11 = y0 + x0;
      const i12 = y0 + xp1;
      const i20 = yp1 + xm1;
      const i21 = yp1 + x0;
      const i22 = yp1 + xp1;

      const medR = median9(
        data[i00], data[i01], data[i02],
        data[i10], data[i11], data[i12],
        data[i20], data[i21], data[i22],
      );
      const medG = median9(
        data[i00 + 1], data[i01 + 1], data[i02 + 1],
        data[i10 + 1], data[i11 + 1], data[i12 + 1],
        data[i20 + 1], data[i21 + 1], data[i22 + 1],
      );
      const medB = median9(
        data[i00 + 2], data[i01 + 2], data[i02 + 2],
        data[i10 + 2], data[i11 + 2], data[i12 + 2],
        data[i20 + 2], data[i21 + 2], data[i22 + 2],
      );

      const resR = Math.abs(data[i11] - medR) * gain;
      const resG = Math.abs(data[i11 + 1] - medG) * gain;
      const resB = Math.abs(data[i11 + 2] - medB) * gain;

      const dst = dstRow + x * 3;
      if (grayscale) {
        const luma = Math.round(0.299 * resR + 0.587 * resG + 0.114 * resB);
        out[dst] = luma;
        out[dst + 1] = luma;
        out[dst + 2] = luma;
      } else {
        out[dst] = Math.round(resR);
        out[dst + 1] = Math.round(resG);
        out[dst + 2] = Math.round(resB);
      }
    }
  }

  return { data: out, width, height };
}
