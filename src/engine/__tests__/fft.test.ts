import { describe, expect, it } from 'vitest';
import {
  computeMagnitudeSpectrum,
  computeRadialProfile,
  downsampleSpectrum,
  extractChannel,
} from '../analyzer.ts';
import {
  fft1d,
  fft2,
  fftshift2d,
  fftshiftComplex2d,
  ifft1d,
  ifft2,
  ifftshift2d,
  ifftshiftComplex2d,
  isPowerOfTwo,
  nextPowerOfTwo,
} from '../fft.ts';
import type { RgbImage } from '../types.ts';

/** Deterministic LCG PRNG for reproducible tests. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Reference O(N^2) exact 1D forward DFT for verifying FFT implementations. */
function naiveDft1d(
  inRe: Float64Array,
  inIm: Float64Array,
): { re: Float64Array; im: Float64Array } {
  const n = inRe.length;
  const outRe = new Float64Array(n);
  const outIm = new Float64Array(n);
  for (let k = 0; k < n; k++) {
    let sumRe = 0;
    let sumIm = 0;
    for (let j = 0; j < n; j++) {
      const angle = (-2 * Math.PI * k * j) / n;
      const c = Math.cos(angle);
      const s = Math.sin(angle);
      sumRe += inRe[j] * c - inIm[j] * s;
      sumIm += inRe[j] * s + inIm[j] * c;
    }
    outRe[k] = sumRe;
    outIm[k] = sumIm;
  }
  return { re: outRe, im: outIm };
}

/** Reference O(W^2 * H^2) exact 2D forward DFT for small matrices. */
function naiveDft2d(
  inRe: Float64Array,
  inIm: Float64Array,
  width: number,
  height: number,
): { re: Float64Array; im: Float64Array } {
  const outRe = new Float64Array(width * height);
  const outIm = new Float64Array(width * height);
  for (let v = 0; v < height; v++) {
    for (let u = 0; u < width; u++) {
      let sumRe = 0;
      let sumIm = 0;
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          const angle = -2 * Math.PI * ((u * x) / width + (v * y) / height);
          const c = Math.cos(angle);
          const s = Math.sin(angle);
          const idx = y * width + x;
          sumRe += inRe[idx] * c - inIm[idx] * s;
          sumIm += inRe[idx] * s + inIm[idx] * c;
        }
      }
      const outIdx = v * width + u;
      outRe[outIdx] = sumRe;
      outIm[outIdx] = sumIm;
    }
  }
  return { re: outRe, im: outIm };
}

function maxComplexError(
  aRe: ArrayLike<number>,
  aIm: ArrayLike<number>,
  bRe: ArrayLike<number>,
  bIm: ArrayLike<number>,
): number {
  let maxErr = 0;
  for (let i = 0; i < aRe.length; i++) {
    const err = Math.hypot(aRe[i] - bRe[i], aIm[i] - bIm[i]);
    if (err > maxErr) maxErr = err;
  }
  return maxErr;
}

function expectTypedArrayExactEqual(
  actual: ArrayLike<number>,
  expected: ArrayLike<number>,
): void {
  expect(actual.length).toBe(expected.length);
  for (let i = 0; i < actual.length; i++) {
    if (actual[i] !== expected[i]) {
      expect(actual[i]).toBe(expected[i]);
    }
  }
}

describe('Power-of-two helpers', () => {
  it('identifies powers of two and computes next power of two accurately', () => {
    expect(isPowerOfTwo(0)).toBe(false);
    expect(isPowerOfTwo(-4)).toBe(false);
    expect(isPowerOfTwo(1)).toBe(true);
    expect(isPowerOfTwo(2)).toBe(true);
    expect(isPowerOfTwo(3)).toBe(false);
    expect(isPowerOfTwo(64)).toBe(true);
    expect(isPowerOfTwo(63)).toBe(false);
    expect(isPowerOfTwo(1024)).toBe(true);

    expect(nextPowerOfTwo(0)).toBe(1);
    expect(nextPowerOfTwo(1)).toBe(1);
    expect(nextPowerOfTwo(2)).toBe(2);
    expect(nextPowerOfTwo(3)).toBe(4);
    expect(nextPowerOfTwo(125)).toBe(128);
    expect(nextPowerOfTwo(128)).toBe(128);
  });
});

describe('1D FFT / IFFT (Radix-2 and Bluestein)', () => {
  it('matches exact naive 1D DFT for power-of-2, prime, composite, and trivial lengths', () => {
    const rng = mulberry32(42);
    const lengths = [1, 2, 3, 4, 5, 6, 7, 8, 12, 13, 16, 31, 47, 63, 64, 75, 97];

    for (const n of lengths) {
      const origRe = new Float64Array(n);
      const origIm = new Float64Array(n);
      for (let i = 0; i < n; i++) {
        origRe[i] = rng() * 200 - 100;
        origIm[i] = rng() * 200 - 100;
      }

      const ref = naiveDft1d(origRe, origIm);
      const re = new Float64Array(origRe);
      const im = new Float64Array(origIm);
      fft1d(re, im);

      expect(maxComplexError(re, im, ref.re, ref.im)).toBeLessThan(1e-9);
    }
  });

  it('satisfies exact round-trip ifft1d(fft1d(x)) ≈ x and Parseval theorem for arbitrary lengths', () => {
    const rng = mulberry32(1337);
    const lengths = [0, 1, 2, 3, 17, 64, 100, 127, 256, 626, 1000, 1023];

    for (const n of lengths) {
      const origRe = new Float64Array(n);
      const origIm = new Float64Array(n);
      let timeEnergy = 0;
      for (let i = 0; i < n; i++) {
        origRe[i] = rng() * 2 - 1;
        origIm[i] = rng() * 2 - 1;
        timeEnergy += origRe[i] * origRe[i] + origIm[i] * origIm[i];
      }

      const re = new Float64Array(origRe);
      const im = new Float64Array(origIm);
      fft1d(re, im);

      if (n > 0) {
        let freqEnergy = 0;
        for (let i = 0; i < n; i++) {
          freqEnergy += re[i] * re[i] + im[i] * im[i];
        }
        expect(Math.abs(timeEnergy - freqEnergy / n)).toBeLessThan(1e-9);
      }

      ifft1d(re, im);
      expect(maxComplexError(re, im, origRe, origIm)).toBeLessThan(1e-10);
    }
  });

  it('satisfies linearity for arbitrary Bluestein length', () => {
    const rng = mulberry32(77);
    const n = 53;
    const a = 2.5;
    const b = -1.75;

    const xRe = new Float64Array(n);
    const xIm = new Float64Array(n);
    const yRe = new Float64Array(n);
    const yIm = new Float64Array(n);
    const combRe = new Float64Array(n);
    const combIm = new Float64Array(n);

    for (let i = 0; i < n; i++) {
      xRe[i] = rng() * 10 - 5;
      xIm[i] = rng() * 10 - 5;
      yRe[i] = rng() * 10 - 5;
      yIm[i] = rng() * 10 - 5;
      combRe[i] = a * xRe[i] + b * yRe[i];
      combIm[i] = a * xIm[i] + b * yIm[i];
    }

    fft1d(xRe, xIm);
    fft1d(yRe, yIm);
    fft1d(combRe, combIm);

    const expectedRe = new Float64Array(n);
    const expectedIm = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      expectedRe[i] = a * xRe[i] + b * yRe[i];
      expectedIm[i] = a * xIm[i] + b * yIm[i];
    }

    expect(maxComplexError(combRe, combIm, expectedRe, expectedIm)).toBeLessThan(1e-10);
  });

  it('throws on mismatched real and imaginary lengths', () => {
    expect(() => fft1d(new Float64Array(4), new Float64Array(5))).toThrow(RangeError);
    expect(() => ifft1d(new Float64Array(4), new Float64Array(3))).toThrow(RangeError);
  });
});

describe('2D FFT / IFFT (fft2, ifft2)', () => {
  it('matches exact naive 2D DFT on small power-of-2 and non-power-of-2 matrices', () => {
    const rng = mulberry32(99);
    const cases: Array<[number, number]> = [
      [8, 8],
      [7, 5],
      [6, 9],
      [1, 7],
      [5, 1],
    ];

    for (const [w, h] of cases) {
      const re = new Float64Array(w * h);
      const im = new Float64Array(w * h);
      for (let i = 0; i < w * h; i++) {
        re[i] = rng() * 20 - 10;
        im[i] = rng() * 20 - 10;
      }

      const ref = naiveDft2d(re, im, w, h);
      const got = fft2(re, im, w, h);

      expect(got.width).toBe(w);
      expect(got.height).toBe(h);
      expect(maxComplexError(got.re, got.im, ref.re, ref.im)).toBeLessThan(1e-9);
    }
  });

  it('verifies ifft2(fft2(x)) ≈ x (maxErr < 1e-6) on power-of-2 (64x64) and non-power-of-2 (63x47, 100x75, 626x626)', () => {
    const rng = mulberry32(2025);
    const dims: Array<[number, number]> = [
      [64, 64],
      [63, 47],
      [100, 75],
      [626, 626],
      [1, 1],
      [1, 19],
      [19, 1],
      [0, 0],
    ];

    for (const [w, h] of dims) {
      const size = w * h;
      const inputRe = new Float64Array(size);
      const inputIm = new Float64Array(size);
      for (let i = 0; i < size; i++) {
        inputRe[i] = rng() * 255;
        inputIm[i] = rng() * 255 - 127.5;
      }

      const inputReSnapshot = new Float64Array(inputRe);
      const inputImSnapshot = new Float64Array(inputIm);

      const freq = fft2(inputRe, inputIm, w, h);
      const recon = ifft2(freq.re, freq.im, w, h);

      // Verify inputs were not mutated
      expectTypedArrayExactEqual(inputRe, inputReSnapshot);
      expectTypedArrayExactEqual(inputIm, inputImSnapshot);

      expect(maxComplexError(recon.re, recon.im, inputRe, inputIm)).toBeLessThan(1e-6);
    }
  });

  it('preserves Parseval energy, DC sum, and Hermitian symmetry for real 2D inputs', () => {
    const rng = mulberry32(31415);
    const cases: Array<[number, number]> = [
      [32, 32],
      [63, 47],
      [100, 75],
    ];

    for (const [w, h] of cases) {
      const size = w * h;
      const input = new Float64Array(size);
      let spatialEnergy = 0;
      let sum = 0;
      for (let i = 0; i < size; i++) {
        const val = rng() * 255;
        input[i] = val;
        spatialEnergy += val * val;
        sum += val;
      }

      const freq = fft2(input, null, w, h);

      // DC component equals exact sum of spatial signal
      expect(Math.abs(freq.re[0] - sum)).toBeLessThan(1e-6);
      expect(Math.abs(freq.im[0])).toBeLessThan(1e-8);

      // Parseval's theorem
      let spectralEnergy = 0;
      for (let i = 0; i < size; i++) {
        spectralEnergy += freq.re[i] * freq.re[i] + freq.im[i] * freq.im[i];
      }
      expect(Math.abs(spatialEnergy - spectralEnergy / size) / spatialEnergy).toBeLessThan(
        1e-11,
      );

      // Conjugate symmetry: F[(-v) mod H, (-u) mod W] = conj(F[v, u])
      let maxSymErr = 0;
      for (let v = 0; v < h; v++) {
        const cv = (h - v) % h;
        for (let u = 0; u < w; u++) {
          const cu = (w - u) % w;
          const idx1 = v * w + u;
          const idx2 = cv * w + cu;
          const err = Math.hypot(
            freq.re[idx1] - freq.re[idx2],
            freq.im[idx1] + freq.im[idx2],
          );
          if (err > maxSymErr) maxSymErr = err;
        }
      }
      expect(maxSymErr).toBeLessThan(1e-7);
    }
  });

  it('produces flat unit spectrum for unit impulse at (0, 0)', () => {
    const w = 15;
    const h = 11;
    const impulse = new Float64Array(w * h);
    impulse[0] = 1;

    const freq = fft2(impulse, null, w, h);
    for (let i = 0; i < w * h; i++) {
      expect(Math.abs(freq.re[i] - 1)).toBeLessThan(1e-12);
      expect(Math.abs(freq.im[i])).toBeLessThan(1e-12);
    }
  });

  it('validates 2D dimensions and buffer lengths', () => {
    expect(() => fft2(new Float64Array(10), null, 3, 4)).toThrow(RangeError);
    expect(() => fft2(new Float64Array(12), new Float64Array(11), 3, 4)).toThrow(RangeError);
    expect(() => ifft2(new Float64Array(12), new Float64Array(12), -3, 4)).toThrow(RangeError);
  });
});

describe('2D fftshift / ifftshift', () => {
  it('is an exact inverse for even, odd, mixed, and edge dimensions', () => {
    const dims: Array<[number, number]> = [
      [8, 8],
      [64, 32],
      [5, 5],
      [63, 47],
      [6, 5],
      [5, 6],
      [100, 75],
      [1, 1],
      [1, 5],
      [5, 1],
      [0, 0],
    ];

    for (const [w, h] of dims) {
      const size = w * h;
      const orig64 = new Float64Array(size);
      const orig32 = new Float32Array(size);
      for (let i = 0; i < size; i++) {
        orig64[i] = i + 1;
        orig32[i] = i + 1;
      }

      const shifted64 = fftshift2d(orig64, w, h);
      expect(shifted64).toBeInstanceOf(Float64Array);
      const restored64 = ifftshift2d(shifted64, w, h);
      expectTypedArrayExactEqual(restored64, orig64);

      // Reverse composition: fftshift2d(ifftshift2d(x)) === x
      expectTypedArrayExactEqual(fftshift2d(ifftshift2d(orig64, w, h), w, h), orig64);

      // Float32Array type preservation & DC placement
      const shifted32 = fftshift2d(orig32, w, h);
      expect(shifted32).toBeInstanceOf(Float32Array);
      expectTypedArrayExactEqual(ifftshift2d(shifted32, w, h), orig32);

      if (size > 0) {
        const cy = Math.floor(h / 2);
        const cx = Math.floor(w / 2);
        // Original DC element at (0, 0) had value 1 and must land at (cy, cx)
        expect(shifted64[cy * w + cx]).toBe(1);
      }
    }
  });

  it('matches numpy.fft.fftshift / ifftshift exact element ordering on 5x3 odd grid', () => {
    // 1D fftshift([0,1,2,3,4]) -> [3,4,0,1,2]; fftshift([0,1,2]) -> [2,0,1]
    const w = 5;
    const h = 3;
    const grid = new Float64Array([
      0, 1, 2, 3, 4,
      10, 11, 12, 13, 14,
      20, 21, 22, 23, 24,
    ]);
    const expectedShifted = new Float64Array([
      23, 24, 20, 21, 22,
      3, 4, 0, 1, 2,
      13, 14, 10, 11, 12,
    ]);

    const shifted = fftshift2d(grid, w, h);
    expect(shifted).toEqual(expectedShifted);
    expect(ifftshift2d(shifted, w, h)).toEqual(grid);
  });

  it('round-trips Complex2D via fftshiftComplex2d and ifftshiftComplex2d', () => {
    const w = 13;
    const h = 10;
    const input = new Float64Array(w * h);
    for (let i = 0; i < input.length; i++) input[i] = Math.sin(i * 0.37);

    const freq = fft2(input, null, w, h);
    const shifted = fftshiftComplex2d(freq);
    const unshifted = ifftshiftComplex2d(shifted);

    expect(unshifted.re).toEqual(freq.re);
    expect(unshifted.im).toEqual(freq.im);
  });
});

describe('Analyzer: channels, magnitude spectrum, radial profile, and downsampling', () => {
  it('extracts green, red, blue, and BT.601 luminance channels accurately without mutating input', () => {
    const rgb: RgbImage = {
      width: 2,
      height: 1,
      data: new Uint8ClampedArray([100, 150, 200, 10, 20, 30]),
    };
    const snapshot = new Uint8ClampedArray(rgb.data);

    expect(Array.from(extractChannel(rgb, 'red'))).toEqual([100, 10]);
    expect(Array.from(extractChannel(rgb, 'green'))).toEqual([150, 20]);
    expect(Array.from(extractChannel(rgb))).toEqual([150, 20]); // default = green
    expect(Array.from(extractChannel(rgb, 'blue'))).toEqual([200, 30]);

    const luma = extractChannel(rgb, 'luminance');
    expect(luma[0]).toBeCloseTo(0.299 * 100 + 0.587 * 150 + 0.114 * 200, 10);
    expect(luma[1]).toBeCloseTo(0.299 * 10 + 0.587 * 20 + 0.114 * 30, 10);
    expect(rgb.data).toEqual(snapshot);
  });

  it('computes exact centered log-magnitude spectrum on uniform and channel-specific images', () => {
    const w = 31;
    const h = 23;
    const data = new Uint8ClampedArray(w * h * 3);
    for (let i = 0; i < w * h; i++) {
      data[i * 3] = 40;
      data[i * 3 + 1] = 120;
      data[i * 3 + 2] = 200;
    }
    const img: RgbImage = { data, width: w, height: h };

    const magG = computeMagnitudeSpectrum(img, 'green');
    const magR = computeMagnitudeSpectrum(img, 'red');
    const magB = computeMagnitudeSpectrum(img, 'blue');
    const magL = computeMagnitudeSpectrum(img, 'luminance');

    const cx = Math.floor(w / 2);
    const cy = Math.floor(h / 2);
    const dcIdx = cy * w + cx;

    expect(magG[dcIdx]).toBeCloseTo(20 * Math.log(w * h * 120 + 1e-9), 3);
    expect(magR[dcIdx]).toBeCloseTo(20 * Math.log(w * h * 40 + 1e-9), 3);
    expect(magB[dcIdx]).toBeCloseTo(20 * Math.log(w * h * 200 + 1e-9), 3);
    const expectedL = 0.299 * 40 + 0.587 * 120 + 0.114 * 200;
    expect(magL[dcIdx]).toBeCloseTo(20 * Math.log(w * h * expectedL + 1e-9), 3);

    // All non-DC bins on a constant image should be at the numerical noise floor (~20 * ln(1e-9))
    const floorDb = 20 * Math.log(1e-9);
    for (let i = 0; i < w * h; i++) {
      if (i === dcIdx) continue;
      expect(magG[i]).toBeLessThan(floorDb + 15);
    }
  });

  it('detects synthetic high-frequency cosine wave peak at the exact radial bin (power-of-2 and non-power-of-2)', () => {
    // Use exact integer-period waves (zero 8-bit quantization harmonics) and a realistic noisy-floor wave
    const exactCases: Array<{ w: number; h: number; fx: number; fy: number; numBins: number }> = [
      { w: 128, h: 128, fx: 32, fy: 32, numBins: 64 }, // diagonal r = 45.25, rNorm ≈ 0.707
      { w: 100, h: 75, fx: 25, fy: 0, numBins: 32 },   // non-power-of-2: r = 25, rMax = 37, rNorm ≈ 0.676
    ];

    for (const { w, h, fx, fy, numBins } of exactCases) {
      const data = new Uint8ClampedArray(w * h * 3);
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const wave = Math.cos(2 * Math.PI * ((fx * x) / w + (fy * y) / h));
          const val = Math.round(128 + 100 * wave);
          const idx = (y * w + x) * 3;
          data[idx] = 128; // flat red
          data[idx + 1] = val; // high-freq wave in green
          data[idx + 2] = 128; // flat blue
        }
      }

      const rgb: RgbImage = { data, width: w, height: h };
      const mag = computeMagnitudeSpectrum(rgb, 'green');
      const profile = computeRadialProfile(mag, w, h, numBins);

      expect(profile.frequencies.length).toBe(numBins);
      expect(profile.magnitudes.length).toBe(numBins);

      let peakBin = 0;
      let peakVal = -Infinity;
      for (let b = 0; b < numBins; b++) {
        expect(Number.isFinite(profile.magnitudes[b])).toBe(true);
        if (profile.magnitudes[b] > peakVal) {
          peakVal = profile.magnitudes[b];
          peakBin = b;
        }
      }

      const rMax = Math.min(Math.floor(w / 2), Math.floor(h / 2));
      const expectedRNorm = Math.hypot(fx, fy) / rMax;
      const expectedBin = Math.min(numBins - 1, Math.floor(expectedRNorm * numBins));

      expect(peakBin).toBe(expectedBin);
      const neighborBin = Math.max(0, peakBin - 5);
      expect(peakVal - profile.magnitudes[neighborBin]).toBeGreaterThan(2);
    }

    // Isotropic high-frequency radial cosine wave (r = 48 on 128x128 => rNorm = 0.75 => bin 48)
    // embedded in broadband noise: elevates the entire azimuthal ring at r = 48.
    const rng = mulberry32(8080);
    const w = 128;
    const h = 128;
    const cx = w / 2;
    const cy = h / 2;
    const targetFreq = 48; // cycles per width -> radial bin 48 of 64
    const data = new Uint8ClampedArray(w * h * 3);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const dist = Math.hypot(x - cx, y - cy);
        const noise = (rng() - 0.5) * 16;
        const wave = Math.cos((2 * Math.PI * targetFreq * dist) / w);
        const val = Math.max(0, Math.min(255, Math.round(128 + 90 * wave + noise)));
        const idx = (y * w + x) * 3;
        data[idx] = val;
        data[idx + 1] = val;
        data[idx + 2] = val;
      }
    }
    const mag = computeMagnitudeSpectrum({ data, width: w, height: h }, 'luminance');
    const profile = computeRadialProfile(mag, w, h, 64);

    let peakBin = 0;
    let peakVal = -Infinity;
    for (let b = 0; b < 64; b++) {
      if (profile.magnitudes[b] > peakVal) {
        peakVal = profile.magnitudes[b];
        peakBin = b;
      }
    }
    expect(peakBin).toBe(48);
    expect(profile.frequencies[peakBin]).toBeCloseTo(48.5 / 64, 5);
    expect(peakVal - profile.magnitudes[32]).toBeGreaterThan(20);
  });

  it('excludes DC and out-of-circle corners in computeRadialProfile and handles small/degenerate images', () => {
    const w = 64;
    const h = 64;
    const mag = new Float32Array(w * h).fill(10);
    const cx = Math.floor(w / 2);
    const cy = Math.floor(h / 2);

    const baseline = computeRadialProfile(mag, w, h, 32);
    for (let b = 0; b < 32; b++) {
      expect(baseline.magnitudes[b]).toBeCloseTo(10, 5);
    }

    // Mutate DC and all four corners (all outside inscribed radius rMax = 32)
    mag[cy * w + cx] = 99999;
    mag[0] = -99999;
    mag[w - 1] = 88888;
    mag[(h - 1) * w] = -77777;
    mag[h * w - 1] = 66666;

    const modified = computeRadialProfile(mag, w, h, 32);
    expect(modified.magnitudes).toEqual(baseline.magnitudes);

    // Small image where rMax < numBins (empty bins interpolated cleanly with no NaN or zero drops)
    const smallMag = new Float32Array(16 * 16).fill(42);
    const smallProfile = computeRadialProfile(smallMag, 16, 16, 64);
    for (let b = 0; b < 64; b++) {
      expect(smallProfile.magnitudes[b]).toBeCloseTo(42, 5);
    }

    // 1x1 degenerate image produces finite zeros
    const tiny = computeRadialProfile(new Float32Array([100]), 1, 1, 8);
    expect(tiny.frequencies.length).toBe(8);
    expect(Array.from(tiny.magnitudes)).toEqual([0, 0, 0, 0, 0, 0, 0, 0]);
  });

  it('downsamples spectrum with exact strided subsampling matching spec', () => {
    // 1024x1024 -> targetRes=128 => scale=8 => 128x128
    const mag1024 = new Float32Array(1024 * 1024);
    for (let y = 0; y < 1024; y++) {
      for (let x = 0; x < 1024; x++) {
        mag1024[y * 1024 + x] = y * 10000 + x;
      }
    }
    const ds128 = downsampleSpectrum(mag1024, 1024, 1024, 128);
    expect(ds128.width).toBe(128);
    expect(ds128.height).toBe(128);
    expect(ds128.data[0]).toBe(0);
    expect(ds128.data[1]).toBe(8);
    expect(ds128.data[128]).toBe(8 * 10000);
    expect(ds128.data[127 * 128 + 127]).toBe(1016 * 10000 + 1016);

    // 626x626 (non-power-of-2) -> scale=4 => 157x157
    const ds626 = downsampleSpectrum(new Float32Array(626 * 626), 626, 626, 128);
    expect(ds626.width).toBe(157);
    expect(ds626.height).toBe(157);

    // Smaller than targetRes: scale=1 => exact dimensions preserved
    const small = new Float32Array(64 * 48).fill(7);
    const dsSmall = downsampleSpectrum(small, 64, 48, 128);
    expect(dsSmall.width).toBe(64);
    expect(dsSmall.height).toBe(48);
    expect(dsSmall.data).toEqual(small);

    // Rectangular non-power-of-2: 100x75 with targetRes=32 => scaleW=3, scaleH=2 => 34x38
    const dsRect = downsampleSpectrum(new Float32Array(100 * 75), 100, 75, 32);
    expect(dsRect.width).toBe(34);
    expect(dsRect.height).toBe(38);

    // Empty spectrum
    const dsEmpty = downsampleSpectrum(new Float32Array(0), 0, 0, 128);
    expect(dsEmpty.width).toBe(0);
    expect(dsEmpty.height).toBe(0);
    expect(dsEmpty.data.length).toBe(0);
  });
});
