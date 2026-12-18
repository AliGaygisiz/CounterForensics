import { describe, expect, it } from 'vitest';
import {
  applyBayerCfaDemosaic,
  applyCrop,
  applyFlip,
  applyLensVignetting,
  applyMicroRescaleGridBreak,
  applyPerspectiveTiltInscribed,
  applyRadialChromaticAberration,
  applySensorIsoGrain,
} from '../humanizerOps.ts';
import {
  applyHomography,
  clampCoordinate,
  clampIndex,
  cubicWeight,
  invertHomography,
  sampleBicubic,
  sampleBilinear,
  solveHomography,
  type Point2D,
} from '../sampling.ts';
import type { CropRatioMode, RgbImage, RngFunction } from '../types.ts';

function createSolidImage(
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

function createGradientImage(width: number, height: number): RgbImage {
  const data = new Uint8ClampedArray(width * height * 3);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 3;
      data[idx] = Math.round((x / Math.max(1, width - 1)) * 220) + 20;
      data[idx + 1] = Math.round((y / Math.max(1, height - 1)) * 220) + 20;
      data[idx + 2] = Math.round(((x + y) / Math.max(1, width + height - 2)) * 200) + 25;
    }
  }
  return { data, width, height };
}

/** Deterministic Mulberry32 uniform [0, 1) PRNG for reproducible tests. */
function createSeededRng(seed: number): RngFunction {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function assertAllFiniteAndInRange(img: RgbImage): void {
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

function computeChannelStats(img: RgbImage, channel: number): { mean: number; variance: number } {
  const count = img.width * img.height;
  let sum = 0;
  for (let i = channel; i < img.data.length; i += 3) {
    sum += img.data[i];
  }
  const mean = sum / count;
  let sqDiff = 0;
  for (let i = channel; i < img.data.length; i += 3) {
    const d = img.data[i] - mean;
    sqDiff += d * d;
  }
  return { mean, variance: sqDiff / count };
}

function computePearsonCorrelation(xs: number[], ys: number[]): number {
  const n = xs.length;
  let mx = 0;
  let my = 0;
  for (let i = 0; i < n; i++) {
    mx += xs[i];
    my += ys[i];
  }
  mx /= n;
  my /= n;

  let cov = 0;
  let vx = 0;
  let vy = 0;
  for (let i = 0; i < n; i++) {
    const dx = xs[i] - mx;
    const dy = ys[i] - my;
    cov += dx * dy;
    vx += dx * dx;
    vy += dy * dy;
  }
  return cov / Math.sqrt(vx * vy);
}

describe('sampling helpers & 3x3 homography solver', () => {
  it('clamps indices and coordinates safely including non-finite inputs', () => {
    expect(clampIndex(-5, 10)).toBe(0);
    expect(clampIndex(0, 10)).toBe(0);
    expect(clampIndex(9, 10)).toBe(9);
    expect(clampIndex(15, 10)).toBe(9);
    expect(clampIndex(3, 1)).toBe(0);

    expect(clampCoordinate(-2.5, 10)).toBe(0);
    expect(clampCoordinate(12.3, 10)).toBe(10);
    expect(clampCoordinate(4.25, 10)).toBe(4.25);
    expect(clampCoordinate(Number.NaN, 10)).toBe(0);
    expect(clampCoordinate(Number.POSITIVE_INFINITY, 10)).toBe(0);
  });

  it('Keys bicubic weights (a = -0.75) satisfy exact partition of unity', () => {
    for (const f of [0, 0.13, 0.25, 0.5, 0.73, 0.99]) {
      const sum =
        cubicWeight(1 + f) +
        cubicWeight(f) +
        cubicWeight(1 - f) +
        cubicWeight(2 - f);
      expect(sum).toBeCloseTo(1, 12);
    }
    expect(cubicWeight(0)).toBe(1);
    expect(cubicWeight(1)).toBe(0);
    expect(cubicWeight(2)).toBe(0);
    expect(cubicWeight(2.5)).toBe(0);
  });

  it('sampleBilinear and sampleBicubic preserve uniform color and exact integer samples with clamped borders', () => {
    const solid = createSolidImage(16, 12, 200, 180, 160);
    for (const [x, y] of [
      [-10, -10],
      [0, 0],
      [5.37, 7.81],
      [15, 11],
      [50, 50],
    ]) {
      const bl = sampleBilinear(solid, x, y);
      const bc = sampleBicubic(solid, x, y);
      expect(bl[0]).toBeCloseTo(200, 10);
      expect(bl[1]).toBeCloseTo(180, 10);
      expect(bl[2]).toBeCloseTo(160, 10);
      expect(bc[0]).toBeCloseTo(200, 10);
      expect(bc[1]).toBeCloseTo(180, 10);
      expect(bc[2]).toBeCloseTo(160, 10);
    }

    const grad = createGradientImage(20, 15);
    const exactBl = sampleBilinear(grad, 7, 9);
    const exactBc = sampleBicubic(grad, 7, 9);
    const idx = (9 * 20 + 7) * 3;
    expect(exactBl[0]).toBeCloseTo(grad.data[idx], 10);
    expect(exactBl[1]).toBeCloseTo(grad.data[idx + 1], 10);
    expect(exactBl[2]).toBeCloseTo(grad.data[idx + 2], 10);
    expect(exactBc[0]).toBeCloseTo(grad.data[idx], 10);
    expect(exactBc[1]).toBeCloseTo(grad.data[idx + 1], 10);
    expect(exactBc[2]).toBeCloseTo(grad.data[idx + 2], 10);
  });

  it('solveHomography maps all 4 corners accurately and inverts cleanly', () => {
    const src: [Point2D, Point2D, Point2D, Point2D] = [
      { x: 0, y: 0 },
      { x: 99, y: 0 },
      { x: 0, y: 79 },
      { x: 99, y: 79 },
    ];
    const dst: [Point2D, Point2D, Point2D, Point2D] = [
      { x: 8, y: 8 },
      { x: 91, y: 8 },
      { x: 0, y: 79 },
      { x: 99, y: 79 },
    ];

    const H = solveHomography(src, dst);
    const Hinv = invertHomography(H);

    for (let i = 0; i < 4; i++) {
      const mapped = applyHomography(H, src[i].x, src[i].y);
      expect(mapped.x).toBeCloseTo(dst[i].x, 9);
      expect(mapped.y).toBeCloseTo(dst[i].y, 9);

      const roundTrip = applyHomography(Hinv, mapped.x, mapped.y);
      expect(roundTrip.x).toBeCloseTo(src[i].x, 9);
      expect(roundTrip.y).toBeCloseTo(src[i].y, 9);
    }

    const collinear: [Point2D, Point2D, Point2D, Point2D] = [
      { x: 0, y: 0 },
      { x: 10, y: 0 },
      { x: 20, y: 0 },
      { x: 30, y: 0 },
    ];
    expect(() => solveHomography(collinear, dst)).toThrow();
  });
});

describe('zero/inactive parameters and immutability', () => {
  it('all kernels treat zero/inactive parameters as non-mutating no-ops', () => {
    const src = createGradientImage(48, 36);
    const snapshot = new Uint8ClampedArray(src.data);

    const results: RgbImage[] = [
      applyFlip(src, false),
      applyCrop(src, 'Original'),
      applyPerspectiveTiltInscribed(src, 0),
      applyPerspectiveTiltInscribed(src, -0.5),
      applyPerspectiveTiltInscribed(src, Number.NaN),
      applyMicroRescaleGridBreak(src, 0),
      applyMicroRescaleGridBreak(src, -0.2),
      applyBayerCfaDemosaic(src, false),
      applyRadialChromaticAberration(src, 0),
      applyRadialChromaticAberration(src, -1),
      applyLensVignetting(src, 0),
      applyLensVignetting(src, -0.3),
      applySensorIsoGrain(src, 0, createSeededRng(1)),
      applySensorIsoGrain(src, -0.1, createSeededRng(1)),
    ];

    for (const res of results) {
      expect(res.width).toBe(src.width);
      expect(res.height).toBe(src.height);
      expect(res.data).not.toBe(src.data);
      expect(res.data).toEqual(snapshot);
    }

    // Input image remains completely untouched
    expect(src.data).toEqual(snapshot);
  });

  it('active operations never mutate the input buffer and always produce finite values', () => {
    const src = createGradientImage(48, 40);
    const snapshot = new Uint8ClampedArray(src.data);

    const outputs = [
      applyFlip(src, true),
      applyCrop(src, '1:1 (Square)'),
      applyPerspectiveTiltInscribed(src, 0.7),
      applyMicroRescaleGridBreak(src, 0.7),
      applyBayerCfaDemosaic(src, true),
      applyRadialChromaticAberration(src, 0.7),
      applyLensVignetting(src, 0.7),
      applySensorIsoGrain(src, 0.5, createSeededRng(42)),
    ];

    for (const out of outputs) {
      assertAllFiniteAndInRange(out);
    }
    expect(src.data).toEqual(snapshot);
  });

  it('rejects malformed RgbImage buffers with RangeError', () => {
    const malformed: RgbImage = {
      data: new Uint8ClampedArray(10),
      width: 4,
      height: 4,
    };
    expect(() => applyFlip(malformed, true)).toThrow(RangeError);
    expect(() => applyCrop(malformed, '1:1 (Square)')).toThrow(RangeError);
    expect(() => applyPerspectiveTiltInscribed(malformed, 0.5)).toThrow(RangeError);
    expect(() => applyMicroRescaleGridBreak(malformed, 0.5)).toThrow(RangeError);
    expect(() => applyBayerCfaDemosaic(malformed, true)).toThrow(RangeError);
    expect(() => applyRadialChromaticAberration(malformed, 0.5)).toThrow(RangeError);
    expect(() => applyLensVignetting(malformed, 0.5)).toThrow(RangeError);
    expect(() => applySensorIsoGrain(malformed, 0.5)).toThrow(RangeError);
  });
});

describe('applyFlip and applyCrop', () => {
  it('applyFlip horizontally mirrors rows and is its own inverse', () => {
    const src = createGradientImage(17, 11);
    const flipped = applyFlip(src, true);

    for (let y = 0; y < src.height; y++) {
      for (let x = 0; x < src.width; x++) {
        const dstIdx = (y * src.width + x) * 3;
        const srcIdx = (y * src.width + (src.width - 1 - x)) * 3;
        expect(flipped.data[dstIdx]).toBe(src.data[srcIdx]);
        expect(flipped.data[dstIdx + 1]).toBe(src.data[srcIdx + 1]);
        expect(flipped.data[dstIdx + 2]).toBe(src.data[srcIdx + 2]);
      }
    }

    const restored = applyFlip(flipped, true);
    expect(restored.data).toEqual(src.data);
  });

  it('applyCrop center-crops cleanly for every supported CropRatioMode', () => {
    const landscape = createGradientImage(160, 100);
    const cases: Array<[CropRatioMode, number, number]> = [
      ['Original', 160, 100],
      ['1:1 (Square)', 100, 100],
      ['4:5 (Portrait)', 80, 100],
      ['16:9 (Landscape)', 160, 90],
      ['9:16 (Story)', 56, 100],
    ];

    for (const [mode, expectedW, expectedH] of cases) {
      const cropped = applyCrop(landscape, mode);
      expect(cropped.width).toBe(expectedW);
      expect(cropped.height).toBe(expectedH);
      assertAllFiniteAndInRange(cropped);

      // Verify exact centered pixel alignment
      const startX = Math.floor((landscape.width - expectedW) / 2);
      const startY = Math.floor((landscape.height - expectedH) / 2);
      const centerOutX = Math.floor(expectedW / 2);
      const centerOutY = Math.floor(expectedH / 2);
      const outIdx = (centerOutY * expectedW + centerOutX) * 3;
      const srcIdx = ((startY + centerOutY) * landscape.width + (startX + centerOutX)) * 3;
      expect(cropped.data[outIdx]).toBe(landscape.data[srcIdx]);
      expect(cropped.data[outIdx + 1]).toBe(landscape.data[srcIdx + 1]);
      expect(cropped.data[outIdx + 2]).toBe(landscape.data[srcIdx + 2]);
    }
  });
});

describe('zero black or mirrored border artifacts (Perspective Tilt, Micro-Rescale, Radial CA)', () => {
  it('preserves uniform bright color (200, 180, 160) with zero black border pixels on square & rectangular images', () => {
    const shapes: Array<[number, number]> = [
      [64, 64],
      [96, 54], // 16:9 landscape
      [54, 96], // 9:16 portrait
    ];

    for (const [w, h] of shapes) {
      const solid = createSolidImage(w, h, 200, 180, 160);
      const outputs = [
        applyPerspectiveTiltInscribed(solid, 1.0),
        applyMicroRescaleGridBreak(solid, 1.0),
        applyRadialChromaticAberration(solid, 1.0),
      ];

      for (const out of outputs) {
        expect(out.width).toBe(w);
        expect(out.height).toBe(h);
        let mismatchCount = 0;
        let blackPixelCount = 0;
        for (let i = 0; i < out.data.length; i += 3) {
          const r = out.data[i];
          const g = out.data[i + 1];
          const b = out.data[i + 2];
          if (r === 0 && g === 0 && b === 0) blackPixelCount++;
          if (r !== 200 || g !== 180 || b !== 160) mismatchCount++;
        }
        expect(blackPixelCount).toBe(0);
        expect(mismatchCount).toBe(0);
      }
    }
  });

  it('applyPerspectiveTiltInscribed produces monotonic gradients without mirrored border reversals', () => {
    const w = 80;
    const h = 64;
    // Pure linear horizontal R ramp and vertical G ramp
    const ramp = createGradientImage(w, h);
    const warped = applyPerspectiveTiltInscribed(ramp, 1.0);
    assertAllFiniteAndInRange(warped);

    // Every row in R must stay monotonically non-decreasing (no reflected/mirrored border edge)
    let rowViolations = 0;
    for (let y = 0; y < h; y++) {
      for (let x = 1; x < w; x++) {
        const prev = warped.data[(y * w + x - 1) * 3];
        const curr = warped.data[(y * w + x) * 3];
        if (curr < prev - 1) rowViolations++;
      }
    }
    expect(rowViolations).toBe(0);

    // Every column in G must stay monotonically non-decreasing (no reflected top border)
    let colViolations = 0;
    for (let x = 0; x < w; x++) {
      for (let y = 1; y < h; y++) {
        const prev = warped.data[((y - 1) * w + x) * 3 + 1];
        const curr = warped.data[(y * w + x) * 3 + 1];
        if (curr < prev - 1) colViolations++;
      }
    }
    expect(colViolations).toBe(0);

    // Verify genuine perspective effect: top row spans a wider source R range than bottom row
    const topSpan = warped.data[(w - 1) * 3] - warped.data[0];
    const bottomSpan = warped.data[((h - 1) * w + (w - 1)) * 3] - warped.data[(h - 1) * w * 3];
    expect(topSpan).toBeGreaterThan(bottomSpan + 5);
  });

  it('applyMicroRescaleGridBreak introduces slight rotation and inscribed zoom without border reflection', () => {
    const w = 96;
    const h = 64;
    const ramp = createGradientImage(w, h);
    const mild = applyMicroRescaleGridBreak(ramp, 0.25);
    const strong = applyMicroRescaleGridBreak(ramp, 1.0);
    assertAllFiniteAndInRange(mild);
    assertAllFiniteAndInRange(strong);

    // Must not introduce black pixels anywhere (input min is >= 20)
    let minVal = 255;
    for (let i = 0; i < strong.data.length; i++) {
      if (strong.data[i] < minVal) minVal = strong.data[i];
    }
    expect(minVal).toBeGreaterThanOrEqual(18);

    // Horizontal ramp R should remain monotonically non-decreasing left-to-right across every row
    let rowViolations = 0;
    for (let y = 0; y < h; y++) {
      for (let x = 1; x < w; x++) {
        const prev = strong.data[(y * w + x - 1) * 3];
        const curr = strong.data[(y * w + x) * 3];
        if (curr < prev - 1) rowViolations++;
      }
    }
    expect(rowViolations).toBe(0);

    // Higher strength produces greater displacement from original
    let diffMild = 0;
    let diffStrong = 0;
    for (let i = 0; i < ramp.data.length; i++) {
      diffMild += Math.abs(mild.data[i] - ramp.data[i]);
      diffStrong += Math.abs(strong.data[i] - ramp.data[i]);
    }
    expect(diffMild).toBeGreaterThan(0);
    expect(diffStrong).toBeGreaterThan(diffMild);
  });
});

describe('applyBayerCfaDemosaic (RGGB + Malvar-He-Cutler 5x5)', () => {
  it('preserves flat uniform colors within +/-1 (exact across borders and corners)', () => {
    for (const [w, h] of [
      [32, 32],
      [31, 27], // odd dimensions
      [4, 4],
    ]) {
      const solid = createSolidImage(w, h, 200, 180, 160);
      const out = applyBayerCfaDemosaic(solid, true);
      assertAllFiniteAndInRange(out);

      let maxErr = 0;
      for (let i = 0; i < out.data.length; i += 3) {
        maxErr = Math.max(
          maxErr,
          Math.abs(out.data[i] - 200),
          Math.abs(out.data[i + 1] - 180),
          Math.abs(out.data[i + 2] - 160),
        );
      }
      expect(maxErr).toBeLessThanOrEqual(1);
    }
  });

  it('preserves exact sampled RGGB channel values at their native CFA sites', () => {
    const src = createGradientImage(24, 24);
    const out = applyBayerCfaDemosaic(src, true);

    for (let y = 0; y < src.height; y++) {
      for (let x = 0; x < src.width; x++) {
        const idx = (y * src.width + x) * 3;
        const oddY = (y & 1) === 1;
        const oddX = (x & 1) === 1;
        const nativeCh = oddY ? (oddX ? 2 : 1) : oddX ? 1 : 0;
        expect(out.data[idx + nativeCh]).toBe(src.data[idx + nativeCh]);
      }
    }
  });

  it('introduces realistic 2x2 Bayer inter-channel structure on high-frequency edges without heavy blur', () => {
    const w = 64;
    const h = 64;
    // High-frequency vertical edge + colored high-frequency stripes in R only (G and B flat)
    const data = new Uint8ClampedArray(w * h * 3);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const idx = (y * w + x) * 3;
        // Sharp step at x = 32 plus 2-pixel alternating red detail on left half
        const rVal = x < 32 ? (x % 2 === 0 ? 220 : 60) : 200;
        const gVal = x < 32 ? 120 : 200;
        const bVal = x < 32 ? 120 : 200;
        data[idx] = rVal;
        data[idx + 1] = gVal;
        data[idx + 2] = bVal;
      }
    }
    const img: RgbImage = { data, width: w, height: h };
    const out = applyBayerCfaDemosaic(img, true);
    assertAllFiniteAndInRange(out);

    // 1. Because Malvar-He-Cutler uses R gradient correction to reconstruct G at R sites,
    //    the sharp edge at x = 32 creates measurable cross-channel 2x2 Bayer correlation
    //    between even/odd parity sites near the high-frequency transition.
    let gDiffAtRSites = 0;
    let gDiffAtGSites = 0;
    for (let y = 4; y < h - 4; y++) {
      for (let x = 28; x <= 36; x++) {
        const idx = (y * w + x) * 3;
        const diff = Math.abs(out.data[idx + 1] - img.data[idx + 1]);
        if ((y & 1) === 0 && (x & 1) === 0) {
          gDiffAtRSites += diff;
        } else if (((y & 1) ^ (x & 1)) === 1) {
          gDiffAtGSites += diff;
        }
      }
    }
    expect(gDiffAtGSites).toBe(0); // Native G sites untouched
    expect(gDiffAtRSites).toBeGreaterThan(0); // Demosaiced G at R sites carries CFA structure

    // 2. Sharp step edge across x=32 remains crisp (unlike 0.5x downscale blur)
    const leftAvgG = out.data[(32 * w + 30) * 3 + 1];
    const rightAvgG = out.data[(32 * w + 34) * 3 + 1];
    expect(rightAvgG - leftAvgG).toBeGreaterThan(70);
  });
});

describe('applyRadialChromaticAberration (quadratic r^2 dispersion)', () => {
  it('keeps Green channel completely unchanged and center pixel R/B unchanged', () => {
    const img = createGradientImage(65, 65); // odd dims so exact integer center exists at (32, 32)
    const out = applyRadialChromaticAberration(img, 0.8);
    assertAllFiniteAndInRange(out);

    let greenDiffCount = 0;
    for (let i = 0; i < img.data.length; i += 3) {
      if (out.data[i + 1] !== img.data[i + 1]) greenDiffCount++;
    }
    expect(greenDiffCount).toBe(0);

    const centerIdx = (32 * 65 + 32) * 3;
    expect(out.data[centerIdx]).toBe(img.data[centerIdx]);
    expect(out.data[centerIdx + 2]).toBe(img.data[centerIdx + 2]);
  });

  it('shifts Red and Blue in opposite radial directions with shift growing with r^2 and strength', () => {
    const w = 241;
    const h = 241;
    const cx = 120;
    const cy = 120;
    const rMax = Math.hypot(cx, cy);

    // Smooth radial ramp: intensity increases monotonically with distance from center
    const data = new Uint8ClampedArray(w * h * 3);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const rNorm = Math.hypot(x - cx, y - cy) / rMax;
        const val = Math.round(20 + rNorm * 215);
        const idx = (y * w + x) * 3;
        data[idx] = val;
        data[idx + 1] = val;
        data[idx + 2] = val;
      }
    }
    const img: RgbImage = { data, width: w, height: h };
    const half = applyRadialChromaticAberration(img, 0.5);
    const full = applyRadialChromaticAberration(img, 1.0);
    assertAllFiniteAndInRange(half);
    assertAllFiniteAndInRange(full);

    // Along the diagonal: Red samples inward (smaller radius -> smaller value),
    // Blue samples outward (larger radius -> larger value).
    const midCoord = cx + 60; // r = 0.5 * rMax, r^2 = 0.25
    const outerCoord = cx + 114; // r = 0.95 * rMax, r^2 = 0.9025 (unclamped: 120 + 114*1.0108 = 235.2 < 240)
    const midIdx = (midCoord * w + midCoord) * 3;
    const outerIdx = (outerCoord * w + outerCoord) * 3;

    const rShiftOuter = img.data[outerIdx] - full.data[outerIdx];
    const bShiftOuter = full.data[outerIdx + 2] - img.data[outerIdx + 2];
    expect(rShiftOuter).toBeGreaterThan(0);
    expect(bShiftOuter).toBeGreaterThan(0);

    // Shift near outer radius must strictly exceed shift at mid radius (quadratic r^2 growth)
    const rShiftMid = Math.abs(img.data[midIdx] - full.data[midIdx]);
    const bShiftMid = Math.abs(full.data[midIdx + 2] - img.data[midIdx + 2]);
    expect(rShiftOuter + bShiftOuter).toBeGreaterThan(rShiftMid + bShiftMid);

    // Mean shift across the entire image grows monotonically with strength
    let halfTotalDiff = 0;
    let fullTotalDiff = 0;
    for (let i = 0; i < img.data.length; i += 3) {
      halfTotalDiff +=
        Math.abs(img.data[i] - half.data[i]) + Math.abs(img.data[i + 2] - half.data[i + 2]);
      fullTotalDiff +=
        Math.abs(img.data[i] - full.data[i]) + Math.abs(img.data[i + 2] - full.data[i + 2]);
    }
    expect(halfTotalDiff).toBeGreaterThan(0);
    expect(fullTotalDiff).toBeGreaterThan(halfTotalDiff);
  });
});

describe('applyLensVignetting', () => {
  it('keeps center pixel unchanged while darkening corners monotonically with radius and strength', () => {
    const w = 65;
    const h = 65;
    const solid = createSolidImage(w, h, 200, 180, 160);

    const mild = applyLensVignetting(solid, 0.3);
    const strong = applyLensVignetting(solid, 1.0);
    assertAllFiniteAndInRange(mild);
    assertAllFiniteAndInRange(strong);

    const centerIdx = (32 * w + 32) * 3;
    expect(mild.data[centerIdx]).toBe(200);
    expect(mild.data[centerIdx + 1]).toBe(180);
    expect(mild.data[centerIdx + 2]).toBe(160);
    expect(strong.data[centerIdx]).toBe(200);
    expect(strong.data[centerIdx + 1]).toBe(180);
    expect(strong.data[centerIdx + 2]).toBe(160);

    // Monotonic darkening along the diagonal from center (32, 32) to corner (0, 0)
    let prevR = strong.data[centerIdx];
    for (let step = 1; step <= 32; step++) {
      const idx = ((32 - step) * w + (32 - step)) * 3;
      expect(strong.data[idx]).toBeLessThanOrEqual(prevR);
      prevR = strong.data[idx];
    }

    // Corner at strength = 1.0 matches g(1) = 1 - 0.45 * 1.35 = 0.3925
    const cornerIdx = 0;
    expect(strong.data[cornerIdx]).toBe(Math.round(200 * (1 - 0.45 * 1.35)));
    expect(strong.data[cornerIdx + 1]).toBe(Math.round(180 * (1 - 0.45 * 1.35)));
    expect(strong.data[cornerIdx + 2]).toBe(Math.round(160 * (1 - 0.45 * 1.35)));

    // Stronger vignetting darkens corners more than milder vignetting
    expect(strong.data[cornerIdx]).toBeLessThan(mild.data[cornerIdx]);
    expect(mild.data[cornerIdx]).toBeLessThan(200);
  });
});

describe('applySensorIsoGrain (heteroscedastic correlated Poisson-Gaussian)', () => {
  it('is deterministic with an injected PRNG and handles extreme RNG edge values cleanly', () => {
    const base = createSolidImage(48, 48, 128, 128, 128);
    const run1 = applySensorIsoGrain(base, 0.4, createSeededRng(1337));
    const run2 = applySensorIsoGrain(base, 0.4, createSeededRng(1337));
    const runOther = applySensorIsoGrain(base, 0.4, createSeededRng(7331));

    expect(run1.data).toEqual(run2.data);
    expect(run1.data).not.toEqual(runOther.data);
    assertAllFiniteAndInRange(run1);

    // Pathological RNG outputs (0, 1, NaN) must still yield finite clamped RGB bytes
    const edgeVals = [0, 1, Number.NaN, -0.5, 1.5, 0.5];
    let idx = 0;
    const pathologicalRng: RngFunction = () => edgeVals[idx++ % edgeVals.length];
    const safeOut = applySensorIsoGrain(base, 0.5, pathologicalRng);
    assertAllFiniteAndInRange(safeOut);
  });

  it('produces higher variance in bright patches than dark patches (heteroscedastic shot + read floor)', () => {
    const dark = createSolidImage(96, 96, 35, 35, 35);
    const bright = createSolidImage(96, 96, 195, 195, 195);

    const noisyDark = applySensorIsoGrain(dark, 0.25, createSeededRng(101));
    const noisyBright = applySensorIsoGrain(bright, 0.25, createSeededRng(101));

    const darkStats = computeChannelStats(noisyDark, 1);
    const brightStats = computeChannelStats(noisyBright, 1);

    expect(darkStats.variance).toBeGreaterThan(2); // read noise floor is active
    expect(brightStats.variance).toBeGreaterThan(darkStats.variance * 2.0);
  });

  it('exhibits positive spatial neighbor correlation and strong luminance-weighted inter-channel correlation', () => {
    const w = 96;
    const h = 96;
    const mid = createSolidImage(w, h, 128, 128, 128);
    const noisy = applySensorIsoGrain(mid, 0.3, createSeededRng(2025));

    // Horizontal lag-1 spatial autocorrelation on Green channel (interior pixels)
    const left: number[] = [];
    const right: number[] = [];
    const rVals: number[] = [];
    const gVals: number[] = [];
    const bVals: number[] = [];
    let chromaDiffCount = 0;

    for (let y = 2; y < h - 2; y++) {
      for (let x = 2; x < w - 3; x++) {
        const i0 = (y * w + x) * 3;
        const i1 = (y * w + x + 1) * 3;
        left.push(noisy.data[i0 + 1]);
        right.push(noisy.data[i1 + 1]);

        const r = noisy.data[i0];
        const g = noisy.data[i0 + 1];
        const b = noisy.data[i0 + 2];
        rVals.push(r);
        gVals.push(g);
        bVals.push(b);
        if (r !== g || g !== b) {
          chromaDiffCount++;
        }
      }
    }

    const spatialCorr = computePearsonCorrelation(left, right);
    // Theoretical 3x3 luma kernel lag-1 correlation is ~0.476 (far above 0 for i.i.d. confetti)
    expect(spatialCorr).toBeGreaterThan(0.3);

    // Luminance-weighted (80% Y / 20% chroma) makes R, G, B strongly positively correlated
    // yet not identical (subtle chroma noise component exists).
    const rgCorr = computePearsonCorrelation(rVals, gVals);
    const gbCorr = computePearsonCorrelation(gVals, bVals);
    expect(rgCorr).toBeGreaterThan(0.6);
    expect(gbCorr).toBeGreaterThan(0.6);
    expect(chromaDiffCount).toBeGreaterThan(rVals.length * 0.5);
  });

  it('scales noise variance monotonically with strength', () => {
    const mid = createSolidImage(80, 80, 128, 128, 128);
    const low = applySensorIsoGrain(mid, 0.1, createSeededRng(77));
    const high = applySensorIsoGrain(mid, 0.6, createSeededRng(77));

    const lowVar = computeChannelStats(low, 1).variance;
    const highVar = computeChannelStats(high, 1).variance;
    expect(lowVar).toBeGreaterThan(0);
    expect(highVar).toBeGreaterThan(lowVar * 3);
  });
});
