import type { Complex2D } from './types.ts';

interface Radix2Plan {
  readonly kind: 'radix2';
  readonly n: number;
  readonly bitRev: Uint32Array;
  /** cos(2 * pi * k / n) for k in [0, n / 2) */
  readonly cosTable: Float64Array;
  /** sin(2 * pi * k / n) for k in [0, n / 2) */
  readonly sinTable: Float64Array;
}

interface BluesteinPlan {
  readonly kind: 'bluestein';
  readonly n: number;
  readonly m: number;
  readonly radix2: Radix2Plan;
  /** cos(pi * (k^2 mod 2n) / n) for k in [0, n) */
  readonly cosChirp: Float64Array;
  /** sin(pi * (k^2 mod 2n) / n) for k in [0, n) */
  readonly sinChirp: Float64Array;
  /** Precomputed forward FFT of the circular convolution chirp kernel (length m) */
  readonly bFftRe: Float64Array;
  readonly bFftIm: Float64Array;
}

type FftPlan = Radix2Plan | BluesteinPlan;

interface BluesteinScratch {
  aRe: Float64Array;
  aIm: Float64Array;
}

const MAX_CACHED_PLANS = 32;
const planCache = new Map<number, FftPlan>();

/** Returns true if `n` is a strictly positive integer power of two. */
export function isPowerOfTwo(n: number): boolean {
  return Number.isInteger(n) && n > 0 && (n & (n - 1)) === 0;
}

/** Returns the smallest power of two >= `n` (minimum 1). */
export function nextPowerOfTwo(n: number): number {
  if (n <= 1) return 1;
  let p = 1;
  while (p < n) {
    p *= 2;
  }
  return p;
}

function createRadix2Plan(n: number): Radix2Plan {
  let bits = 0;
  for (let tmp = n; tmp > 1; tmp >>= 1) {
    bits++;
  }

  const bitRev = new Uint32Array(n);
  for (let i = 0; i < n; i++) {
    bitRev[i] = (bitRev[i >> 1] >> 1) | ((i & 1) << (bits - 1));
  }

  const half = n >> 1;
  const cosTable = new Float64Array(half);
  const sinTable = new Float64Array(half);
  const factor = (2 * Math.PI) / n;
  for (let k = 0; k < half; k++) {
    const angle = factor * k;
    cosTable[k] = Math.cos(angle);
    sinTable[k] = Math.sin(angle);
  }

  return { kind: 'radix2', n, bitRev, cosTable, sinTable };
}

function radix2ForwardInPlace(
  re: Float64Array,
  im: Float64Array,
  plan: Radix2Plan,
): void {
  const { n, bitRev, cosTable, sinTable } = plan;

  for (let i = 0; i < n; i++) {
    const j = bitRev[i];
    if (i < j) {
      const tr = re[i];
      re[i] = re[j];
      re[j] = tr;
      const ti = im[i];
      im[i] = im[j];
      im[j] = ti;
    }
  }

  for (let size = 2; size <= n; size <<= 1) {
    const half = size >> 1;
    const tableStep = n / size;

    for (let i = 0; i < n; i += size) {
      for (let j = 0, k = 0; j < half; j++, k += tableStep) {
        const i1 = i + j;
        const i2 = i1 + half;
        const c = cosTable[k];
        const s = sinTable[k];
        const r2 = re[i2];
        const im2 = im[i2];
        // Multiply by W_N^k = cos(theta) - i * sin(theta)
        const tr = r2 * c + im2 * s;
        const ti = im2 * c - r2 * s;

        re[i2] = re[i1] - tr;
        im[i2] = im[i1] - ti;
        re[i1] += tr;
        im[i1] += ti;
      }
    }
  }
}

function createBluesteinPlan(n: number): BluesteinPlan {
  const m = nextPowerOfTwo(2 * n - 1);
  const radix2 = createRadix2Plan(m);

  const cosChirp = new Float64Array(n);
  const sinChirp = new Float64Array(n);
  const twoN = 2 * n;

  for (let k = 0; k < n; k++) {
    // Argument reduction modulo 2*N preserves full IEEE-754 precision for large N.
    const j = (k * k) % twoN;
    const angle = (Math.PI * j) / n;
    cosChirp[k] = Math.cos(angle);
    sinChirp[k] = Math.sin(angle);
  }

  const bFftRe = new Float64Array(m);
  const bFftIm = new Float64Array(m);
  bFftRe[0] = cosChirp[0];
  bFftIm[0] = sinChirp[0];
  for (let k = 1; k < n; k++) {
    const c = cosChirp[k];
    const s = sinChirp[k];
    bFftRe[k] = c;
    bFftIm[k] = s;
    bFftRe[m - k] = c;
    bFftIm[m - k] = s;
  }

  radix2ForwardInPlace(bFftRe, bFftIm, radix2);

  return {
    kind: 'bluestein',
    n,
    m,
    radix2,
    cosChirp,
    sinChirp,
    bFftRe,
    bFftIm,
  };
}

function getPlan(n: number): FftPlan {
  const existing = planCache.get(n);
  if (existing) {
    return existing;
  }

  const plan = isPowerOfTwo(n) ? createRadix2Plan(n) : createBluesteinPlan(n);
  if (planCache.size >= MAX_CACHED_PLANS) {
    const oldestKey = planCache.keys().next().value;
    if (oldestKey !== undefined) {
      planCache.delete(oldestKey);
    }
  }
  planCache.set(n, plan);
  return plan;
}

function createScratch(plan: FftPlan): BluesteinScratch | null {
  if (plan.kind !== 'bluestein') {
    return null;
  }
  return {
    aRe: new Float64Array(plan.m),
    aIm: new Float64Array(plan.m),
  };
}

function bluesteinForwardInPlace(
  re: Float64Array,
  im: Float64Array,
  plan: BluesteinPlan,
  scratch: BluesteinScratch,
): void {
  const { n, m, radix2, cosChirp, sinChirp, bFftRe, bFftIm } = plan;
  const { aRe, aIm } = scratch;

  // Step 1: Multiply input by chirp w[k] = exp(-i * pi * k^2 / n) and zero-pad to m.
  for (let k = 0; k < n; k++) {
    const c = cosChirp[k];
    const s = sinChirp[k];
    const rk = re[k];
    const ik = im[k];
    aRe[k] = rk * c + ik * s;
    aIm[k] = ik * c - rk * s;
  }
  aRe.fill(0, n);
  aIm.fill(0, n);

  // Step 2: Forward radix-2 FFT of a.
  radix2ForwardInPlace(aRe, aIm, radix2);

  // Step 3: Pointwise multiply A * B and store conj(A * B) for inverse via conjugate trick.
  for (let k = 0; k < m; k++) {
    const ar = aRe[k];
    const ai = aIm[k];
    const br = bFftRe[k];
    const bi = bFftIm[k];
    aRe[k] = ar * br - ai * bi;
    aIm[k] = -(ar * bi + ai * br);
  }

  // Step 4: Forward radix-2 FFT on conj(A * B).
  radix2ForwardInPlace(aRe, aIm, radix2);

  // Step 5: Complete IFFT_M via (1 / m) * conj(...) and multiply by chirp w[k].
  const invM = 1 / m;
  for (let k = 0; k < n; k++) {
    const cr = aRe[k] * invM;
    const ci = -aIm[k] * invM;
    const c = cosChirp[k];
    const s = sinChirp[k];
    re[k] = cr * c + ci * s;
    im[k] = ci * c - cr * s;
  }
}

function forward1dWithPlan(
  re: Float64Array,
  im: Float64Array,
  plan: FftPlan,
  scratch: BluesteinScratch | null,
): void {
  if (plan.kind === 'radix2') {
    radix2ForwardInPlace(re, im, plan);
  } else {
    bluesteinForwardInPlace(re, im, plan, scratch!);
  }
}

/**
 * In-place exact 1D forward DFT for arbitrary length `N`:
 * `X[k] = sum_{n=0}^{N-1} x[n] * exp(-i * 2 * pi * k * n / N)`.
 *
 * Uses Cooley-Tukey Radix-2 for powers of two and Bluestein's algorithm otherwise.
 */
export function fft1d(re: Float64Array, im: Float64Array): void {
  const n = re.length;
  if (im.length !== n) {
    throw new RangeError(
      `fft1d: real (${n}) and imaginary (${im.length}) lengths must match`,
    );
  }
  if (n <= 1) {
    return;
  }

  const plan = getPlan(n);
  const scratch = createScratch(plan);
  forward1dWithPlan(re, im, plan, scratch);
}

/**
 * In-place exact 1D inverse DFT for arbitrary length `N`:
 * `x[n] = (1 / N) * sum_{k=0}^{N-1} X[k] * exp(+i * 2 * pi * k * n / N)`.
 */
export function ifft1d(re: Float64Array, im: Float64Array): void {
  const n = re.length;
  if (im.length !== n) {
    throw new RangeError(
      `ifft1d: real (${n}) and imaginary (${im.length}) lengths must match`,
    );
  }
  if (n <= 1) {
    return;
  }

  // IDFT(X) = (1 / N) * conj(DFT(conj(X)))
  for (let i = 0; i < n; i++) {
    im[i] = -im[i];
  }

  const plan = getPlan(n);
  const scratch = createScratch(plan);
  forward1dWithPlan(re, im, plan, scratch);

  const invN = 1 / n;
  for (let i = 0; i < n; i++) {
    re[i] *= invN;
    im[i] = -im[i] * invN;
  }
}

function validate2dInputs(
  reLength: number,
  imLength: number | null,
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
  if (reLength !== expected) {
    throw new RangeError(
      `${fnName}: real buffer length (${reLength}) does not match width * height (${expected})`,
    );
  }
  if (imLength !== null && imLength !== expected) {
    throw new RangeError(
      `${fnName}: imaginary buffer length (${imLength}) does not match width * height (${expected})`,
    );
  }
}

function forward2dInPlace(
  re: Float64Array,
  im: Float64Array,
  width: number,
  height: number,
): void {
  if (width <= 0 || height <= 0) {
    return;
  }

  // Row transforms (length = width)
  if (width > 1) {
    const rowPlan = getPlan(width);
    const rowScratch = createScratch(rowPlan);
    for (let y = 0; y < height; y++) {
      const start = y * width;
      const end = start + width;
      forward1dWithPlan(
        re.subarray(start, end),
        im.subarray(start, end),
        rowPlan,
        rowScratch,
      );
    }
  }

  // Column transforms (length = height)
  if (height > 1) {
    const colPlan = getPlan(height);
    const colScratch = createScratch(colPlan);
    const colRe = new Float64Array(height);
    const colIm = new Float64Array(height);

    for (let x = 0; x < width; x++) {
      for (let y = 0; y < height; y++) {
        const idx = y * width + x;
        colRe[y] = re[idx];
        colIm[y] = im[idx];
      }

      forward1dWithPlan(colRe, colIm, colPlan, colScratch);

      for (let y = 0; y < height; y++) {
        const idx = y * width + x;
        re[idx] = colRe[y];
        im[idx] = colIm[y];
      }
    }
  }
}

/**
 * Separable 2D forward FFT for arbitrary `(width, height)`.
 * Does not mutate input buffers. Pass `im = null` for purely real inputs.
 */
export function fft2(
  re: ArrayLike<number>,
  im: ArrayLike<number> | null,
  width: number,
  height: number,
): Complex2D {
  validate2dInputs(re.length, im ? im.length : null, width, height, 'fft2');

  const size = width * height;
  const outRe = new Float64Array(size);
  const outIm = new Float64Array(size);

  for (let i = 0; i < size; i++) {
    outRe[i] = re[i];
  }
  if (im !== null) {
    for (let i = 0; i < size; i++) {
      outIm[i] = im[i];
    }
  }

  forward2dInPlace(outRe, outIm, width, height);
  return { re: outRe, im: outIm, width, height };
}

/**
 * Separable 2D inverse FFT for arbitrary `(width, height)`.
 * Does not mutate input buffers.
 */
export function ifft2(
  re: ArrayLike<number>,
  im: ArrayLike<number>,
  width: number,
  height: number,
): Complex2D {
  validate2dInputs(re.length, im.length, width, height, 'ifft2');

  const size = width * height;
  const outRe = new Float64Array(size);
  const outIm = new Float64Array(size);

  if (size === 0) {
    return { re: outRe, im: outIm, width, height };
  }

  // 2D conjugate identity: IFFT2(F) = (1 / (W * H)) * conj(FFT2(conj(F)))
  for (let i = 0; i < size; i++) {
    outRe[i] = re[i];
    outIm[i] = -im[i];
  }

  forward2dInPlace(outRe, outIm, width, height);

  const invSize = 1 / size;
  for (let i = 0; i < size; i++) {
    outRe[i] *= invSize;
    outIm[i] = -outIm[i] * invSize;
  }

  return { re: outRe, im: outIm, width, height };
}

/**
 * Shifts the zero-frequency (DC) component from `(0, 0)` to
 * `(Math.floor(height / 2), Math.floor(width / 2))`, matching `numpy.fft.fftshift`.
 * Does not mutate the input array.
 */
export function fftshift2d<T extends Float64Array | Float32Array>(
  data: T,
  width: number,
  height: number,
): T {
  validate2dInputs(data.length, null, width, height, 'fftshift2d');

  const Ctor = data.constructor as { new (length: number): T };
  const out = new Ctor(width * height);
  if (width === 0 || height === 0) {
    return out;
  }

  const shiftY = Math.floor(height / 2);
  const shiftX = Math.floor(width / 2);

  for (let y = 0; y < height; y++) {
    const dstY = (y + shiftY) % height;
    const srcRow = y * width;
    const dstRow = dstY * width;
    for (let x = 0; x < width; x++) {
      const dstX = (x + shiftX) % width;
      out[dstRow + dstX] = data[srcRow + x];
    }
  }

  return out;
}

/**
 * Exact inverse of `fftshift2d` for both even and odd dimensions,
 * matching `numpy.fft.ifftshift`.
 * Does not mutate the input array.
 */
export function ifftshift2d<T extends Float64Array | Float32Array>(
  data: T,
  width: number,
  height: number,
): T {
  validate2dInputs(data.length, null, width, height, 'ifftshift2d');

  const Ctor = data.constructor as { new (length: number): T };
  const out = new Ctor(width * height);
  if (width === 0 || height === 0) {
    return out;
  }

  const shiftY = Math.floor(height / 2);
  const shiftX = Math.floor(width / 2);

  for (let y = 0; y < height; y++) {
    const srcY = (y + shiftY) % height;
    const srcRow = srcY * width;
    const dstRow = y * width;
    for (let x = 0; x < width; x++) {
      const srcX = (x + shiftX) % width;
      out[dstRow + x] = data[srcRow + srcX];
    }
  }

  return out;
}

/** Convenience wrapper applying `fftshift2d` to both real and imaginary planes of a `Complex2D`. */
export function fftshiftComplex2d(spectrum: Complex2D): Complex2D {
  return {
    re: fftshift2d(spectrum.re, spectrum.width, spectrum.height),
    im: fftshift2d(spectrum.im, spectrum.width, spectrum.height),
    width: spectrum.width,
    height: spectrum.height,
  };
}

/** Convenience wrapper applying `ifftshift2d` to both real and imaginary planes of a `Complex2D`. */
export function ifftshiftComplex2d(spectrum: Complex2D): Complex2D {
  return {
    re: ifftshift2d(spectrum.re, spectrum.width, spectrum.height),
    im: ifftshift2d(spectrum.im, spectrum.width, spectrum.height),
    width: spectrum.width,
    height: spectrum.height,
  };
}
