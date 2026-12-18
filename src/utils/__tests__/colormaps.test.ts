import { describe, expect, it } from 'vitest';
import {
  computeSpectrumRange,
  INFERNO_LUT,
  infernoColor,
  spectrumToInfernoRgba,
} from '../colormaps.ts';

describe('colormaps (Inferno LUT)', () => {
  it('builds a 256-entry packed RGB lookup table', () => {
    expect(INFERNO_LUT).toBeInstanceOf(Uint8Array);
    expect(INFERNO_LUT.length).toBe(256 * 3);
  });

  it('matches canonical matplotlib inferno dark and bright endpoints', () => {
    expect(infernoColor(0)).toEqual([0, 0, 4]);
    expect(infernoColor(1)).toEqual([252, 255, 164]);
  });

  it('clamps out-of-range and non-finite inputs safely', () => {
    expect(infernoColor(-0.5)).toEqual(infernoColor(0));
    expect(infernoColor(1.5)).toEqual(infernoColor(1));
    expect(infernoColor(Number.NaN)).toEqual([0, 0, 4]);
    expect(infernoColor(Number.POSITIVE_INFINITY)).toEqual([0, 0, 4]);
  });

  it('increases perceptual luminance monotonically across inferno', () => {
    const lum = (rgb: [number, number, number]) =>
      0.299 * rgb[0] + 0.587 * rgb[1] + 0.114 * rgb[2];

    const l0 = lum(infernoColor(0));
    const l25 = lum(infernoColor(0.25));
    const l50 = lum(infernoColor(0.5));
    const l75 = lum(infernoColor(0.75));
    const l100 = lum(infernoColor(1));

    expect(l25).toBeGreaterThan(l0);
    expect(l50).toBeGreaterThan(l25);
    expect(l75).toBeGreaterThan(l50);
    expect(l100).toBeGreaterThan(l75);
  });

  it('computes finite min/max range ignoring NaN/Infinity', () => {
    expect(computeSpectrumRange([Number.NaN, -10, 5, 25, Number.POSITIVE_INFINITY])).toEqual({
      min: -10,
      max: 25,
    });
    expect(computeSpectrumRange([])).toEqual({ min: 0, max: 1 });
  });

  it('maps a magnitude spectrum to RGBA with full alpha and exact endpoints', () => {
    const mag = new Float32Array([0, 50, 100, Number.NaN]);
    const rgba = spectrumToInfernoRgba(mag, 2, 2);

    expect(rgba.length).toBe(16);
    // Pixel 0 (min) -> dark purple-black
    expect([rgba[0], rgba[1], rgba[2], rgba[3]]).toEqual([0, 0, 4, 255]);
    // Pixel 2 (max) -> bright yellow
    expect([rgba[8], rgba[9], rgba[10], rgba[11]]).toEqual([252, 255, 164, 255]);
    // Pixel 3 (NaN) -> fallback to min color with alpha 255
    expect([rgba[12], rgba[13], rgba[14], rgba[15]]).toEqual([0, 0, 4, 255]);
  });

  it('handles constant spectra without NaN division', () => {
    const mag = new Float32Array([42, 42, 42, 42]);
    const rgba = spectrumToInfernoRgba(mag, 2, 2);
    for (let i = 0; i < 4; i++) {
      expect([rgba[i * 4], rgba[i * 4 + 1], rgba[i * 4 + 2], rgba[i * 4 + 3]]).toEqual([
        0, 0, 4, 255,
      ]);
    }
  });

  it('throws on mismatched magnitude length', () => {
    expect(() => spectrumToInfernoRgba(new Float32Array([1, 2, 3]), 2, 2)).toThrow(RangeError);
  });
});
