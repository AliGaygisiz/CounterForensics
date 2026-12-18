import { describe, expect, it } from 'vitest';
import { computeMagnitudeSpectrum } from '../analyzer.ts';
import {
  applyChromaSmoothing,
  applyHermitianSpectralGrid,
  applyPlasticityBilateral,
  applyUnsharpMask,
  injectHermitianSpectralGridChannel,
} from '../fakerOps.ts';
import {
  createGaussianKernel1D,
  gaussianBlurChannel,
  gaussianBlurRgb,
} from '../filters.ts';
import { computeNoiseResidual, median9 } from '../forensics.ts';
import type { RgbImage } from '../types.ts';

function createPrng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makeSolidImage(
  width: number,
  height: number,
  r: number,
  g: number,
  b: number,
): RgbImage {
  const data = new Uint8ClampedArray(width * height * 3);
  for (let i = 0; i < data.length; i += 3) {
    data[i] = r;
    data[i + 1] = g;
    data[i + 2] = b;
  }
  return { data, width, height };
}

function makeTexturedImage(width: number, height: number, seed = 42): RgbImage {
  const rng = createPrng(seed);
  const data = new Uint8ClampedArray(width * height * 3);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 3;
      const wave =
        40 * Math.sin((2 * Math.PI * 3 * x) / width) +
        30 * Math.cos((2 * Math.PI * 5 * y) / height);
      const jitter = (rng() - 0.5) * 24;
      data[idx] = Math.round(128 + wave + jitter);
      data[idx + 1] = Math.round(120 + 0.8 * wave + (rng() - 0.5) * 20);
      data[idx + 2] = Math.round(135 - 0.6 * wave + (rng() - 0.5) * 22);
    }
  }
  return { data, width, height };
}

function assertAllFiniteBytes(img: RgbImage): void {
  expect(img.data.length).toBe(img.width * img.height * 3);
  let invalidCount = 0;
  for (let i = 0; i < img.data.length; i++) {
    const v = img.data[i];
    if (!Number.isFinite(v) || v < 0 || v > 255) {
      invalidCount++;
    }
  }
  expect(invalidCount).toBe(0);
}

function channelVariance(
  img: RgbImage,
  xStart: number,
  xEnd: number,
  yStart: number,
  yEnd: number,
  channel = 0,
): number {
  let sum = 0;
  let sumSq = 0;
  let count = 0;
  for (let y = yStart; y < yEnd; y++) {
    for (let x = xStart; x < xEnd; x++) {
      const v = img.data[(y * img.width + x) * 3 + channel];
      sum += v;
      sumSq += v * v;
      count++;
    }
  }
  const mean = sum / count;
  return sumSq / count - mean * mean;
}

describe('filters (separable 1D Gaussian blur)', () => {
  it('builds normalized symmetric 1D Gaussian kernels', () => {
    const kSigma = createGaussianKernel1D(2.0);
    expect(kSigma.length).toBe(13);
    let sum = 0;
    for (let i = 0; i < kSigma.length; i++) {
      expect(Number.isFinite(kSigma[i])).toBe(true);
      expect(kSigma[i]).toBeGreaterThan(0);
      expect(kSigma[i]).toBeCloseTo(kSigma[kSigma.length - 1 - i], 12);
      sum += kSigma[i];
    }
    expect(sum).toBeCloseTo(1, 12);

    const kAuto = createGaussianKernel1D(0, 5);
    expect(kAuto.length).toBe(5);
    expect(Array.from(kAuto).reduce((a, b) => a + b, 0)).toBeCloseTo(1, 12);

    const kIdentity = createGaussianKernel1D(0);
    expect(Array.from(kIdentity)).toEqual([1]);
  });

  it('preserves constant planes and reduces variance on noisy images without mutating input', () => {
    const flat = makeSolidImage(24, 20, 145, 92, 210);
    const flatCopy = new Uint8ClampedArray(flat.data);
    const blurredFlat = gaussianBlurRgb(flat, 2.0);
    expect(flat.data).toEqual(flatCopy);
    expect(blurredFlat.data).toEqual(flat.data);

    const noisy = makeTexturedImage(48, 48, 7);
    const blurredWeak = gaussianBlurRgb(noisy, 1.0);
    const blurredStrong = gaussianBlurRgb(noisy, 3.0);
    assertAllFiniteBytes(blurredWeak);
    assertAllFiniteBytes(blurredStrong);

    const vOrig = channelVariance(noisy, 4, 44, 4, 44, 0);
    const vWeak = channelVariance(blurredWeak, 4, 44, 4, 44, 0);
    const vStrong = channelVariance(blurredStrong, 4, 44, 4, 44, 0);
    expect(vWeak).toBeLessThan(vOrig);
    expect(vStrong).toBeLessThan(vWeak);

    // Determinism check on single-channel blur
    const plane = new Float32Array(32 * 24);
    for (let i = 0; i < plane.length; i++) plane[i] = (i * 37) % 256;
    const outA = gaussianBlurChannel(plane, 32, 24, 1.5);
    const outB = gaussianBlurChannel(plane, 32, 24, 1.5);
    expect(outA).toEqual(outB);
  });

  it('validates dimensions and handles empty images cleanly', () => {
    const empty: RgbImage = { data: new Uint8ClampedArray(0), width: 0, height: 0 };
    expect(gaussianBlurRgb(empty, 2.0).data.length).toBe(0);
    expect(gaussianBlurChannel(new Float32Array(0), 0, 0, 2.0).length).toBe(0);
    expect(() => gaussianBlurChannel(new Float32Array(10), 4, 4, 1.0)).toThrow(RangeError);
  });
});

describe('applyPlasticityBilateral', () => {
  it('is a non-mutating no-op for strength <= 0 or NaN and preserves solid images', () => {
    const src = makeTexturedImage(32, 32, 11);
    const snapshot = new Uint8ClampedArray(src.data);

    for (const strength of [0, -0.5, Number.NaN]) {
      const out = applyPlasticityBilateral(src, strength);
      expect(out.data).toEqual(snapshot);
      expect(out.data).not.toBe(src.data);
    }
    expect(src.data).toEqual(snapshot);

    const solid = makeSolidImage(24, 24, 100, 150, 200);
    const smoothedSolid = applyPlasticityBilateral(solid, 1.0);
    expect(smoothedSolid.data).toEqual(solid.data);
  });

  it('smooths noisy flat regions while preserving a sharp high-contrast step edge even at strength = 1.0', () => {
    const width = 64;
    const height = 40;
    const rng = createPrng(2026);
    const data = new Uint8ClampedArray(width * height * 3);

    // Left half: dark gray (25) + mild grain; right half: bright gray (230) + mild grain
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const base = x < 32 ? 25 : 230;
        const n = Math.round((rng() - 0.5) * 18); // +/-9 grain
        const idx = (y * width + x) * 3;
        data[idx] = base + n;
        data[idx + 1] = base + n;
        data[idx + 2] = base + n;
      }
    }

    const src: RgbImage = { data, width, height };
    const snapshot = new Uint8ClampedArray(data);
    const out = applyPlasticityBilateral(src, 1.0);

    expect(src.data).toEqual(snapshot);
    assertAllFiniteBytes(out);

    // 1. Flat noisy interior regions should be significantly smoothed
    const leftVarBefore = channelVariance(src, 6, 26, 6, 34, 0);
    const leftVarAfter = channelVariance(out, 6, 26, 6, 34, 0);
    const rightVarBefore = channelVariance(src, 38, 58, 6, 34, 0);
    const rightVarAfter = channelVariance(out, 38, 58, 6, 34, 0);
    expect(leftVarAfter).toBeLessThan(leftVarBefore * 0.25);
    expect(rightVarAfter).toBeLessThan(rightVarBefore * 0.25);

    // 2. Step edge across x = 31 -> x = 32 must stay sharp (no bleeding across high contrast)
    let edgeJumpSum = 0;
    let count = 0;
    for (let y = 6; y < height - 6; y++) {
      const leftPx = out.data[(y * width + 31) * 3];
      const rightPx = out.data[(y * width + 32) * 3];
      expect(leftPx).toBeLessThan(40);
      expect(rightPx).toBeGreaterThan(215);
      edgeJumpSum += rightPx - leftPx;
      count++;
    }
    expect(edgeJumpSum / count).toBeGreaterThan(195);

    // 3. Deterministic output
    const out2 = applyPlasticityBilateral(src, 1.0);
    expect(out2.data).toEqual(out.data);
  });
});

describe('applyUnsharpMask', () => {
  it('is a non-mutating no-op at strength <= 0 and preserves uniform images', () => {
    const src = makeTexturedImage(32, 32, 19);
    const snapshot = new Uint8ClampedArray(src.data);
    const noop = applyUnsharpMask(src, 0);
    expect(noop.data).toEqual(snapshot);
    expect(noop.data).not.toBe(src.data);

    const solid = makeSolidImage(24, 24, 80, 120, 160);
    expect(applyUnsharpMask(solid, 0.75).data).toEqual(solid.data);
  });

  it('increases edge contrast monotonically with strength and is deterministic', () => {
    const width = 48;
    const height = 32;
    const data = new Uint8ClampedArray(width * height * 3);
    // Soft ramp edge across x = 22..25
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const t = Math.max(0, Math.min(1, (x - 21) / 5));
        const v = Math.round(70 + t * 110);
        const idx = (y * width + x) * 3;
        data[idx] = v;
        data[idx + 1] = v;
        data[idx + 2] = v;
      }
    }
    const src: RgbImage = { data, width, height };
    const mild = applyUnsharpMask(src, 0.35);
    const strong = applyUnsharpMask(src, 0.9);
    assertAllFiniteBytes(mild);
    assertAllFiniteBytes(strong);

    const midRow = 16;
    const grad = (img: RgbImage) =>
      img.data[(midRow * width + 26) * 3] - img.data[(midRow * width + 21) * 3];

    expect(grad(mild)).toBeGreaterThan(grad(src));
    expect(grad(strong)).toBeGreaterThan(grad(mild));

    expect(applyUnsharpMask(src, 0.5).data).toEqual(applyUnsharpMask(src, 0.5).data);
  });
});

describe('applyChromaSmoothing (BT.601 YCrCb)', () => {
  it('is a non-mutating no-op at strength <= 0 and leaves pure grayscale images unchanged', () => {
    const width = 64;
    const height = 40;
    const grayData = new Uint8ClampedArray(width * height * 3);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const v = (x * 4 + y * 3) % 256;
        const idx = (y * width + x) * 3;
        grayData[idx] = v;
        grayData[idx + 1] = v;
        grayData[idx + 2] = v;
      }
    }
    const gray: RgbImage = { data: grayData, width, height };
    const snapshot = new Uint8ClampedArray(grayData);

    const smoothedGray = applyChromaSmoothing(gray, 0.8);
    expect(gray.data).toEqual(snapshot);
    expect(smoothedGray.data).toEqual(grayData);

    const textured = makeTexturedImage(64, 40, 31);
    const noop = applyChromaSmoothing(textured, 0);
    expect(noop.data).toEqual(textured.data);
    expect(noop.data).not.toBe(textured.data);
  });

  it('blurs Cr/Cb chroma transitions while preserving BT.601 luminance Y', () => {
    const width = 160;
    const height = 40;
    const data = new Uint8ClampedArray(width * height * 3);

    // Two distinct colors with nearly identical BT.601 luminance Y ~= 128:
    // Left:  warm magenta-ish (R=184, G=100, B=125) -> Y = 0.299*184 + 0.587*100 + 0.114*125 = 127.966
    // Right: cool cyan-ish    (R=72,  G=156, B=130) -> Y = 0.299*72  + 0.587*156 + 0.114*130 = 127.920
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const idx = (y * width + x) * 3;
        if (x < width / 2) {
          data[idx] = 184;
          data[idx + 1] = 100;
          data[idx + 2] = 125;
        } else {
          data[idx] = 72;
          data[idx + 1] = 156;
          data[idx + 2] = 130;
        }
      }
    }

    const src: RgbImage = { data, width, height };
    const out = applyChromaSmoothing(src, 1.0);
    assertAllFiniteBytes(out);

    const lumaAt = (img: RgbImage, x: number, y: number) => {
      const idx = (y * img.width + x) * 3;
      return (
        0.299 * img.data[idx] +
        0.587 * img.data[idx + 1] +
        0.114 * img.data[idx + 2]
      );
    };

    const crAt = (img: RgbImage, x: number, y: number) => {
      const idx = (y * img.width + x) * 3;
      const yVal = lumaAt(img, x, y);
      return (img.data[idx] - yVal) / 1.402 + 128;
    };

    // 1. Luminance Y must remain virtually unchanged everywhere (within uint8 rounding <= 1.0)
    let maxLumaDelta = 0;
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const delta = Math.abs(lumaAt(out, x, y) - lumaAt(src, x, y));
        if (delta > maxLumaDelta) maxLumaDelta = delta;
      }
    }
    expect(maxLumaDelta).toBeLessThanOrEqual(1.0);

    // 2. Chroma step at the boundary (x = 79 -> x = 80) must be smoothed significantly
    const midY = Math.floor(height / 2);
    const srcCrStep = Math.abs(crAt(src, 79, midY) - crAt(src, 80, midY));
    const outCrStep = Math.abs(crAt(out, 79, midY) - crAt(out, 80, midY));
    expect(outCrStep).toBeLessThan(srcCrStep * 0.7);

    // 3. Deterministic behavior
    expect(applyChromaSmoothing(src, 1.0).data).toEqual(out.data);
  });
});

describe('applyHermitianSpectralGrid & injectHermitianSpectralGridChannel', () => {
  it('enforces exact Hermitian conjugate symmetry and real-valued IFFT (max |Im| < 1e-4) across even, odd, and power-of-2 sizes', () => {
    const dims: Array<[number, number]> = [
      [64, 64],
      [128, 128],
      [100, 80],
      [97, 73],
      [129, 129],
    ];

    for (const [width, height] of dims) {
      const img = makeTexturedImage(width, height, width * 31 + height);
      const plane = new Float64Array(width * height);
      for (let i = 0; i < plane.length; i++) {
        plane[i] = img.data[i * 3 + 1];
      }

      const result = injectHermitianSpectralGridChannel(plane, width, height, 0.75);

      // Purely real IFFT output
      expect(result.maxImagResidual).toBeLessThan(1e-4);
      expect(result.maxImagResidual).toBeLessThan(1e-9);

      // Verify all reconstructed values are finite
      let nonFinite = 0;
      for (let i = 0; i < result.spatial.re.length; i++) {
        if (!Number.isFinite(result.spatial.re[i]) || !Number.isFinite(result.spatial.im[i])) {
          nonFinite++;
        }
      }
      expect(nonFinite).toBe(0);

      // Verify strict Hermitian symmetry across the entire shifted spectrum:
      // F[rConj, cConj] = conj(F[r, c])
      const { re, im } = result.shiftedSpectrum;
      const crow = Math.floor(height / 2);
      const ccol = Math.floor(width / 2);
      const twoCrowPlus2H = 2 * crow + 2 * height;
      const twoCcolPlus2W = 2 * ccol + 2 * width;

      let maxSymErr = 0;
      for (let r = 0; r < height; r++) {
        const rConj = (twoCrowPlus2H - r) % height;
        for (let c = 0; c < width; c++) {
          const cConj = (twoCcolPlus2W - c) % width;
          const idx = r * width + c;
          const conjIdx = rConj * width + cConj;

          const errRe = Math.abs(re[idx] - re[conjIdx]);
          const errIm = Math.abs(im[idx] + im[conjIdx]);
          if (errRe > maxSymErr) maxSymErr = errRe;
          if (errIm > maxSymErr) maxSymErr = errIm;
        }
      }
      expect(maxSymErr).toBeLessThan(1e-8);
    }
  });

  it('leaves DC and all low frequencies (r < 0.3 * maxRadius) strictly intact and creates symmetric lattice peaks', () => {
    const width = 128;
    const height = 128;
    const img = makeTexturedImage(width, height, 77);
    const plane = new Float64Array(width * height);
    for (let i = 0; i < plane.length; i++) {
      plane[i] = img.data[i * 3 + 1];
    }

    const baseline = injectHermitianSpectralGridChannel(plane, width, height, 0);
    const injected = injectHermitianSpectralGridChannel(plane, width, height, 0.6);

    const crow = Math.floor(height / 2);
    const ccol = Math.floor(width / 2);
    const maxRadius = Math.hypot(ccol, crow);
    const rLow = 0.3 * maxRadius;

    // 1. DC and every frequency bin with r < 0.3 * maxRadius must be untouched
    let maxLowFreqErr = 0;
    for (let r = 0; r < height; r++) {
      for (let c = 0; c < width; c++) {
        const dist = Math.hypot(c - ccol, r - crow);
        if (dist < rLow) {
          const idx = r * width + c;
          const errRe = Math.abs(
            injected.shiftedSpectrum.re[idx] - baseline.shiftedSpectrum.re[idx],
          );
          const errIm = Math.abs(
            injected.shiftedSpectrum.im[idx] - baseline.shiftedSpectrum.im[idx],
          );
          if (errRe > maxLowFreqErr) maxLowFreqErr = errRe;
          if (errIm > maxLowFreqErr) maxLowFreqErr = errIm;
        }
      }
    }
    expect(maxLowFreqErr).toBeLessThan(1e-9);

    // 2. Symmetric lattice points (crow +/- 32, ccol +/- 32) have strongly boosted, equal magnitudes
    const magOf = (spec: { re: Float64Array; im: Float64Array }, r: number, c: number) =>
      Math.hypot(spec.re[r * width + c], spec.im[r * width + c]);

    const pairs: Array<[[number, number], [number, number]]> = [
      [[crow - 32, ccol - 32], [crow + 32, ccol + 32]],
      [[crow - 32, ccol + 32], [crow + 32, ccol - 32]],
      [[crow - 32, ccol], [crow + 32, ccol]],
      [[crow, ccol - 32], [crow, ccol + 32]],
    ];

    for (const [[r1, c1], [r2, c2]] of pairs) {
      const baseMag1 = magOf(baseline.shiftedSpectrum, r1, c1);
      const injMag1 = magOf(injected.shiftedSpectrum, r1, c1);
      const injMag2 = magOf(injected.shiftedSpectrum, r2, c2);

      expect(injMag1).toBeGreaterThan(baseMag1 * 2);
      expect(injMag1).toBeCloseTo(injMag2, 6);
    }

    // 3. End-to-end quantized RGB image preserves symmetric peaks in computeMagnitudeSpectrum
    const snapshot = new Uint8ClampedArray(img.data);
    const outImg = applyHermitianSpectralGrid(img, 0.6);
    expect(img.data).toEqual(snapshot);
    assertAllFiniteBytes(outImg);

    const specBefore = computeMagnitudeSpectrum(img, 'green');
    const specAfter = computeMagnitudeSpectrum(outImg, 'green');
    const peakA = specAfter[(crow - 32) * width + (ccol - 32)];
    const peakB = specAfter[(crow + 32) * width + (ccol + 32)];
    const baseA = specBefore[(crow - 32) * width + (ccol - 32)];
    const neighbor = specAfter[(crow - 31) * width + (ccol - 32)];

    expect(peakA).toBeGreaterThan(baseA + 15);
    expect(peakA).toBeGreaterThan(neighbor + 15);
    expect(Math.abs(peakA - peakB)).toBeLessThan(1e-3);

    // 4. Deterministic and no-op at strength <= 0
    expect(applyHermitianSpectralGrid(img, 0.6).data).toEqual(outImg.data);
    expect(applyHermitianSpectralGrid(img, 0).data).toEqual(snapshot);
  });

  it('handles flat images and tiny dimensions safely without NaN', () => {
    const flat = makeSolidImage(128, 128, 128, 128, 128);
    const flatOut = applyHermitianSpectralGrid(flat, 0.5);
    assertAllFiniteBytes(flatOut);

    const spec = computeMagnitudeSpectrum(flatOut, 'green');
    const crow = 64;
    const ccol = 64;
    const peak = spec[(crow - 32) * 128 + (ccol - 32)];
    const neighbor = spec[(crow - 31) * 128 + (ccol - 32)];
    expect(peak).toBeGreaterThan(neighbor + 20);

    // Tiny image where no 32-step lattice points exist beyond 0.3 * maxRadius
    const tiny = makeTexturedImage(16, 16, 3);
    const tinyOut = applyHermitianSpectralGrid(tiny, 0.8);
    assertAllFiniteBytes(tinyOut);
    expect(tinyOut.data).toEqual(tiny.data);
  });
});

describe('forensics (median9 & computeNoiseResidual)', () => {
  it('median9 matches exact sorted middle element across 2000 random 9-tuples', () => {
    const rng = createPrng(999);
    for (let t = 0; t < 2000; t++) {
      const vals = Array.from({ length: 9 }, () => Math.floor(rng() * 256));
      const expected = [...vals].sort((a, b) => a - b)[4];
      const actual = median9(
        vals[0], vals[1], vals[2],
        vals[3], vals[4], vals[5],
        vals[6], vals[7], vals[8],
      );
      expect(actual).toBe(expected);
    }
  });

  it('outputs zero residual on flat patches and clean straight edges, and high energy on grainy patches', () => {
    const width = 48;
    const height = 48;

    // 1. Flat synthetic patch -> exact 0 residual energy
    const flat = makeSolidImage(width, height, 110, 140, 170);
    const flatResidual = computeNoiseResidual(flat, 12);
    assertAllFiniteBytes(flatResidual);
    const flatEnergy = flatResidual.data.reduce((acc, v) => acc + v, 0);
    expect(flatEnergy).toBe(0);

    // 2. Clean straight vertical step edge -> 3x3 median preserves step edges (zero residual)
    const stepData = new Uint8ClampedArray(width * height * 3);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const v = x < 24 ? 30 : 220;
        const idx = (y * width + x) * 3;
        stepData[idx] = v;
        stepData[idx + 1] = v;
        stepData[idx + 2] = v;
      }
    }
    const stepResidual = computeNoiseResidual({ data: stepData, width, height }, 12);
    expect(stepResidual.data.reduce((acc, v) => acc + v, 0)).toBe(0);

    // 3. Grainy patch -> high residual energy
    const rng = createPrng(5150);
    const grainyData = new Uint8ClampedArray(width * height * 3);
    for (let i = 0; i < grainyData.length; i++) {
      grainyData[i] = Math.round(128 + (rng() - 0.5) * 40);
    }
    const grainy: RgbImage = { data: grainyData, width, height };
    const snapshot = new Uint8ClampedArray(grainyData);

    const grainyResidual = computeNoiseResidual(grainy, 12);
    expect(grainy.data).toEqual(snapshot);
    assertAllFiniteBytes(grainyResidual);

    const meanResidual =
      grainyResidual.data.reduce((acc, v) => acc + v, 0) / grainyResidual.data.length;
    expect(meanResidual).toBeGreaterThan(60);

    // 4. Grayscale mode sets R === G === B
    const grayRes = computeNoiseResidual(grainy, 12, true);
    assertAllFiniteBytes(grayRes);
    let nonGrayPixels = 0;
    for (let i = 0; i < grayRes.data.length; i += 3) {
      if (grayRes.data[i] !== grayRes.data[i + 1] || grayRes.data[i + 1] !== grayRes.data[i + 2]) {
        nonGrayPixels++;
      }
    }
    expect(nonGrayPixels).toBe(0);

    // 5. Non-positive gain yields zero image; deterministic output
    const zeroGain = computeNoiseResidual(grainy, 0);
    expect(zeroGain.data.reduce((acc, v) => acc + v, 0)).toBe(0);
    expect(computeNoiseResidual(grainy, 12).data).toEqual(grainyResidual.data);
  });
});
