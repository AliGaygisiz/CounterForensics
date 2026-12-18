import { clampIndex, cloneRgbImage, validateRgbImage } from './sampling.ts';
import type { RgbImage } from './types.ts';

function validateChannelInputs(
  length: number,
  width: number,
  height: number,
  fnName: string,
): void {
  if (!Number.isInteger(width) || width < 0 || !Number.isInteger(height) || height < 0) {
    throw new RangeError(
      `${fnName}: width (${width}) and height (${height}) must be non-negative integers`,
    );
  }
  const expected = width * height;
  if (length !== expected) {
    throw new RangeError(
      `${fnName}: channel buffer length (${length}) does not match width * height (${expected})`,
    );
  }
}

/**
 * Builds a normalized symmetric 1D Gaussian kernel whose weights sum to `1`.
 *
 * - If `ksize` is provided and `sigma <= 0`, derives `sigma` via the OpenCV convention
 *   `0.3 * ((ksize - 1) * 0.5 - 1) + 0.8`.
 * - If `ksize` is omitted or `<= 0` and `sigma > 0`, uses `radius = max(1, ceil(3 * sigma))`.
 * - Returns an identity `[1]` kernel when neither parameter requests smoothing.
 */
export function createGaussianKernel1D(sigma: number, ksize?: number): Float64Array {
  const hasKsize = ksize !== undefined && Number.isFinite(ksize) && ksize > 0;
  const hasSigma = Number.isFinite(sigma) && sigma > 0;

  let size: number;
  let effectiveSigma: number;

  if (hasKsize) {
    const floored = Math.floor(ksize);
    if (floored <= 1) {
      return Float64Array.of(1);
    }
    size = floored | 1;
    effectiveSigma = hasSigma ? sigma : 0.3 * ((size - 1) * 0.5 - 1) + 0.8;
  } else if (hasSigma) {
    const radius = Math.max(1, Math.ceil(3 * sigma));
    size = 2 * radius + 1;
    effectiveSigma = sigma;
  } else {
    return Float64Array.of(1);
  }

  const radius = (size - 1) >> 1;
  const kernel = new Float64Array(size);
  const invTwoSigmaSq = 1 / (2 * effectiveSigma * effectiveSigma);
  let sum = 0;

  for (let i = -radius; i <= radius; i++) {
    const w = Math.exp(-(i * i) * invTwoSigmaSq);
    kernel[i + radius] = w;
    sum += w;
  }

  const invSum = 1 / sum;
  for (let i = 0; i < size; i++) {
    kernel[i] *= invSum;
  }

  return kernel;
}

/**
 * Separable 2-pass Gaussian blur over a single-channel 2D buffer (`width * height`)
 * with clamped border indexing. Does not mutate the input buffer.
 */
export function gaussianBlurChannel(
  channel: ArrayLike<number>,
  width: number,
  height: number,
  sigma: number,
  ksize?: number,
): Float32Array {
  validateChannelInputs(channel.length, width, height, 'gaussianBlurChannel');

  const size = width * height;
  if (size === 0) {
    return new Float32Array(0);
  }

  const kernel = createGaussianKernel1D(sigma, ksize);
  if (kernel.length <= 1) {
    const copy = new Float32Array(size);
    for (let i = 0; i < size; i++) {
      copy[i] = channel[i];
    }
    return copy;
  }

  const radius = (kernel.length - 1) >> 1;
  const kLen = kernel.length;

  const xMap = new Int32Array(width + 2 * radius);
  for (let i = -radius; i < width + radius; i++) {
    xMap[i + radius] = clampIndex(i, width);
  }

  const yMap = new Int32Array(height + 2 * radius);
  for (let i = -radius; i < height + radius; i++) {
    yMap[i + radius] = clampIndex(i, height) * width;
  }

  const temp = new Float32Array(size);
  const out = new Float32Array(size);

  // Horizontal pass
  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) {
      let acc = 0;
      for (let k = 0; k < kLen; k++) {
        acc += channel[row + xMap[x + k]] * kernel[k];
      }
      temp[row + x] = acc;
    }
  }

  // Vertical pass
  for (let y = 0; y < height; y++) {
    const dstRow = y * width;
    for (let x = 0; x < width; x++) {
      let acc = 0;
      for (let k = 0; k < kLen; k++) {
        acc += temp[yMap[y + k] + x] * kernel[k];
      }
      out[dstRow + x] = acc;
    }
  }

  return out;
}

/**
 * Separable 2-pass Gaussian blur on an interleaved RGB image returning unrounded
 * `Float32Array` values (`length = width * height * 3`). Does not mutate `img`.
 */
export function gaussianBlurRgbFloat(
  img: RgbImage,
  sigma: number,
  ksize?: number,
): Float32Array {
  validateRgbImage(img, 'gaussianBlurRgbFloat');

  const { data, width, height } = img;
  const byteLen = data.length;
  if (byteLen === 0) {
    return new Float32Array(0);
  }

  const kernel = createGaussianKernel1D(sigma, ksize);
  if (kernel.length <= 1) {
    return Float32Array.from(data);
  }

  const radius = (kernel.length - 1) >> 1;
  const kLen = kernel.length;

  const xMap = new Int32Array(width + 2 * radius);
  for (let i = -radius; i < width + radius; i++) {
    xMap[i + radius] = clampIndex(i, width) * 3;
  }

  const yMap = new Int32Array(height + 2 * radius);
  for (let i = -radius; i < height + radius; i++) {
    yMap[i + radius] = clampIndex(i, height) * width * 3;
  }

  const temp = new Float32Array(byteLen);
  const out = new Float32Array(byteLen);

  // Horizontal pass
  for (let y = 0; y < height; y++) {
    const rowByte = y * width * 3;
    for (let x = 0; x < width; x++) {
      let rAcc = 0;
      let gAcc = 0;
      let bAcc = 0;
      for (let k = 0; k < kLen; k++) {
        const srcIdx = rowByte + xMap[x + k];
        const w = kernel[k];
        rAcc += data[srcIdx] * w;
        gAcc += data[srcIdx + 1] * w;
        bAcc += data[srcIdx + 2] * w;
      }
      const dstIdx = rowByte + x * 3;
      temp[dstIdx] = rAcc;
      temp[dstIdx + 1] = gAcc;
      temp[dstIdx + 2] = bAcc;
    }
  }

  // Vertical pass
  for (let y = 0; y < height; y++) {
    const dstRowByte = y * width * 3;
    for (let x = 0; x < width; x++) {
      const colByte = x * 3;
      let rAcc = 0;
      let gAcc = 0;
      let bAcc = 0;
      for (let k = 0; k < kLen; k++) {
        const srcIdx = yMap[y + k] + colByte;
        const w = kernel[k];
        rAcc += temp[srcIdx] * w;
        gAcc += temp[srcIdx + 1] * w;
        bAcc += temp[srcIdx + 2] * w;
      }
      const dstIdx = dstRowByte + colByte;
      out[dstIdx] = rAcc;
      out[dstIdx + 1] = gAcc;
      out[dstIdx + 2] = bAcc;
    }
  }

  return out;
}

/**
 * Separable 2-pass Gaussian blur on an `RgbImage` with clamped border indexing.
 * Does not mutate `img`.
 */
export function gaussianBlurRgb(
  img: RgbImage,
  sigma: number,
  ksize?: number,
): RgbImage {
  validateRgbImage(img, 'gaussianBlurRgb');

  const { width, height } = img;
  if (width === 0 || height === 0) {
    return cloneRgbImage(img);
  }

  const kernel = createGaussianKernel1D(sigma, ksize);
  if (kernel.length <= 1) {
    return cloneRgbImage(img);
  }

  const blurred = gaussianBlurRgbFloat(img, sigma, ksize);
  const out = new Uint8ClampedArray(blurred.length);
  for (let i = 0; i < blurred.length; i++) {
    out[i] = Math.round(blurred[i]);
  }

  return { data: out, width, height };
}
