import { fft2 } from './fft.ts';
import type {
  DownsampledSpectrum,
  FftChannel,
  RadialProfile,
  RgbImage,
} from './types.ts';

const LOG_EPSILON = 1e-9;

function validateRgbImage(rgb: RgbImage, fnName: string): void {
  const { width, height, data } = rgb;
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
 * Extracts a single channel or BT.601 luminance plane from a tightly packed RGB image.
 * Does not mutate `rgb`.
 */
export function extractChannel(
  rgb: RgbImage,
  channel: FftChannel = 'green',
): Float64Array {
  validateRgbImage(rgb, 'extractChannel');

  const { data, width, height } = rgb;
  const pixelCount = width * height;
  const plane = new Float64Array(pixelCount);

  if (channel === 'luminance') {
    for (let i = 0, p = 0; i < pixelCount; i++, p += 3) {
      plane[i] = 0.299 * data[p] + 0.587 * data[p + 1] + 0.114 * data[p + 2];
    }
    return plane;
  }

  const offset = channel === 'red' ? 0 : channel === 'green' ? 1 : 2;
  for (let i = 0, p = offset; i < pixelCount; i++, p += 3) {
    plane[i] = data[p];
  }
  return plane;
}

/**
 * Computes the centered 2D log-magnitude spectrum of an RGB image:
 * `M(y, x) = 20 * ln(hypot(Re, Im) + 1e-9)` after `fftshift2d`.
 * Does not mutate `rgb`.
 */
export function computeMagnitudeSpectrum(
  rgb: RgbImage,
  channel: FftChannel = 'green',
): Float32Array {
  validateRgbImage(rgb, 'computeMagnitudeSpectrum');

  const { width, height } = rgb;
  const size = width * height;
  if (size === 0) {
    return new Float32Array(0);
  }

  const plane = extractChannel(rgb, channel);
  const { re, im } = fft2(plane, null, width, height);

  const magnitude = new Float32Array(size);
  const shiftY = Math.floor(height / 2);
  const shiftX = Math.floor(width / 2);

  for (let y = 0; y < height; y++) {
    const dstY = (y + shiftY) % height;
    const srcRow = y * width;
    const dstRow = dstY * width;
    for (let x = 0; x < width; x++) {
      const srcIdx = srcRow + x;
      const dstX = (x + shiftX) % width;
      magnitude[dstRow + dstX] =
        20 * Math.log(Math.hypot(re[srcIdx], im[srcIdx]) + LOG_EPSILON);
    }
  }

  return magnitude;
}

/**
 * Computes the 1D azimuthal radial power spectrum from a centered 2D magnitude map.
 * Excludes DC (`r === 0`), restricts to the inscribed circle `r <= min(cx, cy)`,
 * and averages log-magnitude values across `numBins` concentric rings.
 * Any empty rings on very small images are smoothly interpolated from populated neighbors.
 */
export function computeRadialProfile(
  magnitude: ArrayLike<number>,
  width: number,
  height: number,
  numBins = 64,
): RadialProfile {
  if (!Number.isInteger(width) || width < 0 || !Number.isInteger(height) || height < 0) {
    throw new RangeError(
      `computeRadialProfile: width (${width}) and height (${height}) must be non-negative integers`,
    );
  }
  if (magnitude.length !== width * height) {
    throw new RangeError(
      `computeRadialProfile: magnitude length (${magnitude.length}) does not match width * height (${width * height})`,
    );
  }
  if (!Number.isInteger(numBins) || numBins < 1) {
    throw new RangeError(
      `computeRadialProfile: numBins (${numBins}) must be a positive integer`,
    );
  }

  const frequencies = new Float32Array(numBins);
  for (let b = 0; b < numBins; b++) {
    frequencies[b] = (b + 0.5) / numBins;
  }

  const magnitudes = new Float32Array(numBins);
  const cx = Math.floor(width / 2);
  const cy = Math.floor(height / 2);
  const rMax = Math.min(cx, cy);

  if (rMax <= 0) {
    return { frequencies, magnitudes };
  }

  const sums = new Float64Array(numBins);
  const counts = new Uint32Array(numBins);
  const rMaxSq = rMax * rMax;

  for (let y = 0; y < height; y++) {
    const dy = y - cy;
    const dySq = dy * dy;
    const rowOffset = y * width;
    for (let x = 0; x < width; x++) {
      const dx = x - cx;
      const rSq = dx * dx + dySq;
      if (rSq === 0 || rSq > rMaxSq) {
        continue;
      }
      const rNorm = Math.sqrt(rSq) / rMax;
      const bin = Math.min(numBins - 1, Math.floor(rNorm * numBins));
      sums[bin] += magnitude[rowOffset + x];
      counts[bin]++;
    }
  }

  let hasPopulated = false;
  for (let b = 0; b < numBins; b++) {
    if (counts[b] > 0) {
      magnitudes[b] = sums[b] / counts[b];
      hasPopulated = true;
    }
  }

  if (!hasPopulated) {
    return { frequencies, magnitudes };
  }

  // Linearly interpolate any empty bins (e.g. when rMax < numBins) so profiles remain continuous.
  for (let b = 0; b < numBins; b++) {
    if (counts[b] > 0) continue;

    let left = b - 1;
    while (left >= 0 && counts[left] === 0) left--;
    let right = b + 1;
    while (right < numBins && counts[right] === 0) right++;

    if (left >= 0 && right < numBins) {
      const t = (b - left) / (right - left);
      magnitudes[b] = magnitudes[left] * (1 - t) + magnitudes[right] * t;
    } else if (left >= 0) {
      magnitudes[b] = magnitudes[left];
    } else if (right < numBins) {
      magnitudes[b] = magnitudes[right];
    }
  }

  return { frequencies, magnitudes };
}

/**
 * Downsamples a 2D magnitude spectrum for interactive 3D surface rendering using
 * strided subsampling (`scaleH = max(1, floor(H / targetRes))`, `scaleW = max(1, floor(W / targetRes))`).
 */
export function downsampleSpectrum(
  magnitude: ArrayLike<number>,
  width: number,
  height: number,
  targetRes = 128,
): DownsampledSpectrum {
  if (!Number.isInteger(width) || width < 0 || !Number.isInteger(height) || height < 0) {
    throw new RangeError(
      `downsampleSpectrum: width (${width}) and height (${height}) must be non-negative integers`,
    );
  }
  if (magnitude.length !== width * height) {
    throw new RangeError(
      `downsampleSpectrum: magnitude length (${magnitude.length}) does not match width * height (${width * height})`,
    );
  }
  if (!Number.isInteger(targetRes) || targetRes < 1) {
    throw new RangeError(
      `downsampleSpectrum: targetRes (${targetRes}) must be a positive integer`,
    );
  }

  if (width === 0 || height === 0) {
    return { data: new Float32Array(0), width: 0, height: 0 };
  }

  const scaleH = Math.max(1, Math.floor(height / targetRes));
  const scaleW = Math.max(1, Math.floor(width / targetRes));
  const outHeight = Math.ceil(height / scaleH);
  const outWidth = Math.ceil(width / scaleW);
  const data = new Float32Array(outWidth * outHeight);

  let outIdx = 0;
  for (let y = 0; y < height; y += scaleH) {
    const rowOffset = y * width;
    for (let x = 0; x < width; x += scaleW) {
      data[outIdx++] = magnitude[rowOffset + x];
    }
  }

  return { data, width: outWidth, height: outHeight };
}
