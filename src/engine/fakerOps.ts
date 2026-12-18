import {
  fft2,
  fftshiftComplex2d,
  ifft2,
  ifftshiftComplex2d,
} from './fft.ts';
import { gaussianBlurChannel, gaussianBlurRgbFloat } from './filters.ts';
import { clampIndex, cloneRgbImage, validateRgbImage } from './sampling.ts';
import type { Complex2D, RgbImage } from './types.ts';

// Full-range ITU-R BT.601 RGB <-> YCrCb constants (exact algebraic inverses)
const BT601_KR = 0.299;
const BT601_KG = 0.587;
const BT601_KB = 0.114;
const BT601_R_FROM_CR = 2 * (1 - BT601_KR); // 1.402
const BT601_B_FROM_CB = 2 * (1 - BT601_KB); // 1.772
const BT601_CR_SCALE = 1 / BT601_R_FROM_CR; // 0.7132667617689016
const BT601_CB_SCALE = 1 / BT601_B_FROM_CB; // 0.5643340857787811
const BT601_G_FROM_CR = (BT601_KR * BT601_R_FROM_CR) / BT601_KG; // 0.7141362862010221
const BT601_G_FROM_CB = (BT601_KB * BT601_B_FROM_CB) / BT601_KG; // 0.3441362862010221

const SPECTRAL_GRID_STEP = 32;
/** Target spatial RMS perturbation (in 8-bit gray levels) at `strength = 1.0`. */
const SPECTRAL_GRID_TARGET_RMS = 2.5;

export interface HermitianGridChannelResult {
  /** Reconstructed 2D spatial signal from `ifft2(ifftshift(F'))`. */
  spatial: Complex2D;
  /** Centered (fftshifted) 2D spectrum `F'` after conjugate-symmetric lattice boost. */
  shiftedSpectrum: Complex2D;
  /** Maximum absolute imaginary residual `max |Im(spatial)|`. */
  maxImagResidual: number;
}

interface LatticePair {
  idx: number;
  conjIdx: number;
  highPass: number;
}

/**
 * Calibrated edge-preserving bilateral filter (`d = 9`, `radius = 4`,
 * `sigmaColor = 15 + strength * 65`, `sigmaSpace = 3 + strength * 7`).
 * Uses precomputed 9x9 spatial Gaussian LUT and 766-entry L1 RGB color weight LUT.
 * Flattens skin/background micro-texture while keeping strong high-contrast edges crisp.
 * Does not mutate `img`.
 */
export function applyPlasticityBilateral(
  img: RgbImage,
  strength: number,
): RgbImage {
  validateRgbImage(img, 'applyPlasticityBilateral');
  const { data, width, height } = img;
  if (!Number.isFinite(strength) || strength <= 0 || width === 0 || height === 0) {
    return cloneRgbImage(img);
  }

  const s = Math.min(1, strength);
  const radius = 4;
  const diameter = 9;
  const sigmaColor = 15 + s * 65;
  const sigmaSpace = 3 + s * 7;

  // Precompute 9x9 spatial Gaussian weight LUT
  const spatialLut = new Float64Array(diameter * diameter);
  const invTwoSigmaSpaceSq = 1 / (2 * sigmaSpace * sigmaSpace);
  for (let dy = -radius; dy <= radius; dy++) {
    const rowOff = (dy + radius) * diameter;
    for (let dx = -radius; dx <= radius; dx++) {
      spatialLut[rowOff + (dx + radius)] = Math.exp(
        -(dx * dx + dy * dy) * invTwoSigmaSpaceSq,
      );
    }
  }

  // Precompute 766-entry L1 RGB color weight LUT (diff in [0..765])
  const colorLut = new Float64Array(766);
  const invTwoSigmaColorSq = 1 / (2 * sigmaColor * sigmaColor);
  for (let diff = 0; diff <= 765; diff++) {
    colorLut[diff] = Math.exp(-(diff * diff) * invTwoSigmaColorSq);
  }

  // Precompute clamped coordinate lookup tables
  const xMap = new Int32Array(width + 2 * radius);
  for (let i = -radius; i < width + radius; i++) {
    xMap[i + radius] = clampIndex(i, width) * 3;
  }
  const yMap = new Int32Array(height + 2 * radius);
  for (let i = -radius; i < height + radius; i++) {
    yMap[i + radius] = clampIndex(i, height) * width * 3;
  }

  const out = new Uint8ClampedArray(data.length);

  for (let y = 0; y < height; y++) {
    const dstRowByte = y * width * 3;
    for (let x = 0; x < width; x++) {
      const centerIdx = dstRowByte + x * 3;
      const cr = data[centerIdx];
      const cg = data[centerIdx + 1];
      const cb = data[centerIdx + 2];

      let wSum = 0;
      let rSum = 0;
      let gSum = 0;
      let bSum = 0;

      for (let ky = 0; ky < diameter; ky++) {
        const nyByte = yMap[y + ky];
        const spatialRow = ky * diameter;
        for (let kx = 0; kx < diameter; kx++) {
          const nIdx = nyByte + xMap[x + kx];
          const nr = data[nIdx];
          const ng = data[nIdx + 1];
          const nb = data[nIdx + 2];

          const dr = nr >= cr ? nr - cr : cr - nr;
          const dg = ng >= cg ? ng - cg : cg - ng;
          const db = nb >= cb ? nb - cb : cb - nb;
          const w = spatialLut[spatialRow + kx] * colorLut[dr + dg + db];

          wSum += w;
          rSum += nr * w;
          gSum += ng * w;
          bSum += nb * w;
        }
      }

      const invWSum = 1 / wSum;
      out[centerIdx] = Math.round(rSum * invWSum);
      out[centerIdx + 1] = Math.round(gSum * invWSum);
      out[centerIdx + 2] = Math.round(bSum * invWSum);
    }
  }

  return { data: out, width, height };
}

/**
 * Applies AI crispness enhancement via unsharp masking with separable Gaussian blur
 * (`sigma = 2.0`): `clamp(round(orig * (1 + s) - blur * s), 0, 255)`.
 * Does not mutate `img`.
 */
export function applyUnsharpMask(img: RgbImage, strength: number): RgbImage {
  validateRgbImage(img, 'applyUnsharpMask');
  const { data, width, height } = img;
  if (!Number.isFinite(strength) || strength <= 0 || width === 0 || height === 0) {
    return cloneRgbImage(img);
  }

  const s = Math.min(1, strength);
  const blurred = gaussianBlurRgbFloat(img, 2.0);
  const out = new Uint8ClampedArray(data.length);
  const onePlusS = 1 + s;

  for (let i = 0; i < data.length; i++) {
    out[i] = Math.round(data[i] * onePlusS - blurred[i] * s);
  }

  return { data: out, width, height };
}

/**
 * Applies chrominance smoothing in exact full-range BT.601 YCrCb space:
 * blurs `Cr` and `Cb` with a separable Gaussian kernel of size
 * `ksize = max(3, floor(W * 0.02 * strength) | 1)` while leaving luminance `Y` untouched.
 * Does not mutate `img`.
 */
export function applyChromaSmoothing(
  img: RgbImage,
  strength: number,
): RgbImage {
  validateRgbImage(img, 'applyChromaSmoothing');
  const { data, width, height } = img;
  if (!Number.isFinite(strength) || strength <= 0 || width === 0 || height === 0) {
    return cloneRgbImage(img);
  }

  const s = Math.min(1, strength);
  const pixelCount = width * height;
  const yPlane = new Float32Array(pixelCount);
  const crPlane = new Float32Array(pixelCount);
  const cbPlane = new Float32Array(pixelCount);

  for (let i = 0, p = 0; i < pixelCount; i++, p += 3) {
    const r = data[p];
    const g = data[p + 1];
    const b = data[p + 2];
    const y = BT601_KR * r + BT601_KG * g + BT601_KB * b;
    yPlane[i] = y;
    crPlane[i] = (r - y) * BT601_CR_SCALE + 128;
    cbPlane[i] = (b - y) * BT601_CB_SCALE + 128;
  }

  const ksize = Math.max(3, Math.floor(width * 0.02 * s) | 1);
  const blurredCr = gaussianBlurChannel(crPlane, width, height, 0, ksize);
  const blurredCb = gaussianBlurChannel(cbPlane, width, height, 0, ksize);

  const out = new Uint8ClampedArray(data.length);
  for (let i = 0, p = 0; i < pixelCount; i++, p += 3) {
    const y = yPlane[i];
    const dCr = blurredCr[i] - 128;
    const dCb = blurredCb[i] - 128;
    out[p] = Math.round(y + BT601_R_FROM_CR * dCr);
    out[p + 1] = Math.round(y - BT601_G_FROM_CR * dCr - BT601_G_FROM_CB * dCb);
    out[p + 2] = Math.round(y + BT601_B_FROM_CB * dCb);
  }

  return { data: out, width, height };
}

/**
 * Single-channel Hermitian conjugate-symmetric spectral grid injection.
 *
 * Places high-frequency lattice boosts symmetrically around DC `(crow, ccol)` at
 * `(crow + k * 32, ccol + m * 32)` weighted by the radial high-pass ramp
 * `clamp((dist - 0.3 * maxRadius) / (0.2 * maxRadius), 0, 1)`.
 * Enforces exact conjugate symmetry `F(-u, -v) = conj(F(u, v))` (including even-dimension
 * Nyquist self-conjugate indices) so `ifft2(ifftshift(F'))` is purely real.
 */
export function injectHermitianSpectralGridChannel(
  channel: ArrayLike<number>,
  width: number,
  height: number,
  strength: number,
): HermitianGridChannelResult {
  if (!Number.isInteger(width) || width < 0 || !Number.isInteger(height) || height < 0) {
    throw new RangeError(
      `injectHermitianSpectralGridChannel: width (${width}) and height (${height}) must be non-negative integers`,
    );
  }
  const size = width * height;
  if (channel.length !== size) {
    throw new RangeError(
      `injectHermitianSpectralGridChannel: channel length (${channel.length}) does not match width * height (${size})`,
    );
  }

  if (size === 0) {
    const empty: Complex2D = {
      re: new Float64Array(0),
      im: new Float64Array(0),
      width,
      height,
    };
    return {
      spatial: empty,
      shiftedSpectrum: {
        re: new Float64Array(0),
        im: new Float64Array(0),
        width,
        height,
      },
      maxImagResidual: 0,
    };
  }

  const shifted = fftshiftComplex2d(fft2(channel, null, width, height));

  if (!Number.isFinite(strength) || strength <= 0 || width < 2 || height < 2) {
    const spatialRe = new Float64Array(size);
    for (let i = 0; i < size; i++) {
      spatialRe[i] = channel[i];
    }
    return {
      spatial: { re: spatialRe, im: new Float64Array(size), width, height },
      shiftedSpectrum: shifted,
      maxImagResidual: 0,
    };
  }

  const s = Math.min(1, strength);
  const crow = Math.floor(height / 2);
  const ccol = Math.floor(width / 2);
  const maxRadius = Math.hypot(ccol, crow);

  if (maxRadius <= 0) {
    const spatialRe = new Float64Array(size);
    for (let i = 0; i < size; i++) {
      spatialRe[i] = channel[i];
    }
    return {
      spatial: { re: spatialRe, im: new Float64Array(size), width, height },
      shiftedSpectrum: shifted,
      maxImagResidual: 0,
    };
  }

  const rLow = 0.3 * maxRadius;
  const rBand = 0.2 * maxRadius;
  const kMin = -Math.floor(crow / SPECTRAL_GRID_STEP);
  const kMax = Math.floor((height - 1 - crow) / SPECTRAL_GRID_STEP);
  const mMin = -Math.floor(ccol / SPECTRAL_GRID_STEP);
  const mMax = Math.floor((width - 1 - ccol) / SPECTRAL_GRID_STEP);

  const twoCrowPlus2H = 2 * crow + 2 * height;
  const twoCcolPlus2W = 2 * ccol + 2 * width;

  const pairs: LatticePair[] = [];
  let sumWeightSq = 0;

  for (let k = kMin; k <= kMax; k++) {
    const r = crow + k * SPECTRAL_GRID_STEP;
    const dr = r - crow;
    const rConj = (twoCrowPlus2H - r) % height;

    for (let m = mMin; m <= mMax; m++) {
      const c = ccol + m * SPECTRAL_GRID_STEP;
      const dc = c - ccol;
      const dist = Math.hypot(dc, dr);
      if (dist <= rLow) {
        continue;
      }

      const rawHp = (dist - rLow) / rBand;
      const highPass = rawHp >= 1 ? 1 : rawHp;
      if (highPass <= 0) {
        continue;
      }

      const cConj = (twoCcolPlus2W - c) % width;
      const idx = r * width + c;
      const conjIdx = rConj * width + cConj;

      // Process each conjugate pair exactly once via canonical index ordering
      if (idx > conjIdx) {
        continue;
      }

      pairs.push({ idx, conjIdx, highPass });
      const multiplicity = idx === conjIdx ? 1 : 2;
      sumWeightSq += multiplicity * highPass * highPass;
    }
  }

  if (sumWeightSq > 0) {
    // Parseval-normalized boost keeps spatial perturbation stealthy and scale-invariant
    const boostScale =
      (s * SPECTRAL_GRID_TARGET_RMS * size) / Math.sqrt(sumWeightSq);
    const { re, im } = shifted;

    for (let p = 0; p < pairs.length; p++) {
      const { idx, conjIdx, highPass } = pairs[p];
      const deltaMag = boostScale * highPass;

      if (idx === conjIdx) {
        // Self-conjugate Nyquist bin: must remain strictly real (Im === 0)
        const reVal = re[idx];
        re[idx] = reVal >= 0 ? reVal + deltaMag : reVal - deltaMag;
        im[idx] = 0;
      } else {
        // Symmetrize pair prior to boost to guarantee exact Hermitian symmetry
        const avgRe = 0.5 * (re[idx] + re[conjIdx]);
        const avgIm = 0.5 * (im[idx] - im[conjIdx]);
        const mag = Math.hypot(avgRe, avgIm);

        let newRe: number;
        let newIm: number;
        if (mag > 1e-12) {
          const scale = (mag + deltaMag) / mag;
          newRe = avgRe * scale;
          newIm = avgIm * scale;
        } else {
          newRe = deltaMag;
          newIm = 0;
        }

        re[idx] = newRe;
        im[idx] = newIm;
        re[conjIdx] = newRe;
        im[conjIdx] = -newIm;
      }
    }
  }

  const unshifted = ifftshiftComplex2d(shifted);
  const spatial = ifft2(unshifted.re, unshifted.im, width, height);

  let maxImagResidual = 0;
  for (let i = 0; i < size; i++) {
    const absIm = Math.abs(spatial.im[i]);
    if (absIm > maxImagResidual) {
      maxImagResidual = absIm;
    }
  }

  return { spatial, shiftedSpectrum: shifted, maxImagResidual };
}

/**
 * Injects a strictly Hermitian conjugate-symmetric high-frequency spectral lattice
 * around DC `(crow, ccol)` across all 3 RGB channels and reconstructs purely real
 * spatial channels via `ifft2(ifftshift(F'))`. Does not mutate `img`.
 */
export function applyHermitianSpectralGrid(
  img: RgbImage,
  strength: number,
): RgbImage {
  validateRgbImage(img, 'applyHermitianSpectralGrid');
  const { data, width, height } = img;
  if (!Number.isFinite(strength) || strength <= 0 || width < 2 || height < 2) {
    return cloneRgbImage(img);
  }

  const pixelCount = width * height;
  const plane = new Float64Array(pixelCount);
  const out = new Uint8ClampedArray(data.length);

  for (let ch = 0; ch < 3; ch++) {
    for (let i = 0, p = ch; i < pixelCount; i++, p += 3) {
      plane[i] = data[p];
    }

    const { spatial } = injectHermitianSpectralGridChannel(
      plane,
      width,
      height,
      strength,
    );

    for (let i = 0, p = ch; i < pixelCount; i++, p += 3) {
      out[p] = Math.round(spatial.re[i]);
    }
  }

  return { data: out, width, height };
}
