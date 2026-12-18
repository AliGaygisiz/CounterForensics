/**
 * Matplotlib `inferno` colormap (256-entry RGB lookup table) and spectrum
 * RGBA conversion utilities for the 2D Frequency Map canvas.
 */

// 17 evenly spaced control points sampled from matplotlib's canonical inferno colormap.
const INFERNO_STOPS: ReadonlyArray<readonly [number, number, number]> = [
  [0, 0, 4],
  [12, 8, 38],
  [33, 12, 74],
  [60, 9, 102],
  [87, 16, 110],
  [114, 25, 110],
  [141, 35, 105],
  [167, 46, 94],
  [192, 58, 81],
  [214, 74, 64],
  [231, 94, 46],
  [244, 118, 28],
  [251, 145, 12],
  [252, 174, 19],
  [246, 205, 55],
  [241, 234, 105],
  [252, 255, 164],
];

function buildInfernoLut(): Uint8Array {
  const lut = new Uint8Array(256 * 3);
  const maxStop = INFERNO_STOPS.length - 1;

  for (let i = 0; i < 256; i++) {
    const pos = (i / 255) * maxStop;
    const lo = Math.floor(pos);
    const hi = Math.min(maxStop, lo + 1);
    const t = pos - lo;

    const c0 = INFERNO_STOPS[lo];
    const c1 = INFERNO_STOPS[hi];

    const base = i * 3;
    lut[base] = Math.round(c0[0] + (c1[0] - c0[0]) * t);
    lut[base + 1] = Math.round(c0[1] + (c1[1] - c0[1]) * t);
    lut[base + 2] = Math.round(c0[2] + (c1[2] - c0[2]) * t);
  }

  return lut;
}

/** 256-entry packed RGB lookup table (`length === 768`). */
export const INFERNO_LUT: Uint8Array = buildInfernoLut();

/**
 * Returns the `[r, g, b]` tuple in `[0, 255]` from the Inferno LUT for a
 * normalized value `t` clamped to `[0, 1]`.
 */
export function infernoColor(t: number): [number, number, number] {
  const clamped = Number.isFinite(t) ? Math.max(0, Math.min(1, t)) : 0;
  const idx = Math.round(clamped * 255) * 3;
  return [INFERNO_LUT[idx], INFERNO_LUT[idx + 1], INFERNO_LUT[idx + 2]];
}

export interface SpectrumRange {
  min: number;
  max: number;
}

/**
 * Computes finite min/max range of a magnitude spectrum.
 * Falls back to `{ min: 0, max: 1 }` if empty or non-finite.
 */
export function computeSpectrumRange(magnitude: ArrayLike<number>): SpectrumRange {
  let min = Infinity;
  let max = -Infinity;

  for (let i = 0; i < magnitude.length; i++) {
    const v = magnitude[i];
    if (!Number.isFinite(v)) continue;
    if (v < min) min = v;
    if (v > max) max = v;
  }

  if (!Number.isFinite(min) || !Number.isFinite(max)) {
    return { min: 0, max: 1 };
  }
  return { min, max };
}

/**
 * Converts a row-major 2D magnitude spectrum into a tightly packed RGBA buffer
 * (`length === width * height * 4`) using the 256-entry Inferno LUT.
 */
export function spectrumToInfernoRgba(
  magnitude: ArrayLike<number>,
  width: number,
  height: number,
  range?: SpectrumRange,
): Uint8ClampedArray {
  const count = width * height;
  if (magnitude.length !== count) {
    throw new RangeError(
      `spectrumToInfernoRgba: magnitude length (${magnitude.length}) does not match width * height (${count})`,
    );
  }

  const rgba = new Uint8ClampedArray(count * 4);
  if (count === 0) {
    return rgba;
  }

  const { min, max } = range ?? computeSpectrumRange(magnitude);
  const span = max - min;
  const invSpan = span > 1e-12 ? 255 / span : 0;

  for (let i = 0, p = 0; i < count; i++, p += 4) {
    const val = magnitude[i];
    let lutIdx = 0;
    if (Number.isFinite(val) && invSpan > 0) {
      lutIdx = Math.max(0, Math.min(255, Math.round((val - min) * invSpan)));
    }
    const base = lutIdx * 3;
    rgba[p] = INFERNO_LUT[base];
    rgba[p + 1] = INFERNO_LUT[base + 1];
    rgba[p + 2] = INFERNO_LUT[base + 2];
    rgba[p + 3] = 255;
  }

  return rgba;
}
