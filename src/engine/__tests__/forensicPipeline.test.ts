import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  computeMagnitudeSpectrum,
  computeRadialProfile,
  downsampleSpectrum,
  extractChannel,
} from '../analyzer.ts';
import { detectC2pa } from '../c2paDetector.ts';
import {
  applyChromaSmoothing,
  applyHermitianSpectralGrid,
  applyPlasticityBilateral,
  applyUnsharpMask,
  injectHermitianSpectralGridChannel,
} from '../fakerOps.ts';
import { fft2, ifft2 } from '../fft.ts';
import { computeNoiseResidual } from '../forensics.ts';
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
import { extractMetadata, type MetadataEntry } from '../metadataReader.ts';
import {
  crc32,
  injectJpegMetadata,
  injectPngMetadata,
} from '../metadataWriter.ts';
import { isPng, parsePngTextChunks } from '../pngChunks.ts';
import type {
  FakerParams,
  FftChannel,
  HumanizerParams,
  RgbImage,
  RngFunction,
} from '../types.ts';
import { FAKER_PRESETS, HUMANIZER_PRESETS, DEFAULT_FAKER_PARAMS } from '../../data/presets.ts';
import { SAMPLE_ASSETS } from '../../data/samples.ts';
import { applyGeminiWatermark } from '../../utils/watermark.ts';
import {
  DspCancelledError,
  DspWorkerClient,
  isDspCancelledError,
  type DspWorkerLike,
} from '../../worker/dspClient.ts';
import {
  collectTransferableBuffers,
  type DspWorkerRequest,
  type DspWorkerResponse,
  type FakerPixelParams,
  type HumanizerPixelParams,
} from '../../worker/protocol.ts';
import { ImageSessionController } from '../../context/ImageSessionContext.tsx';

// ---------------------------------------------------------------------------
// Fixture & Synthetic Image Helpers
// ---------------------------------------------------------------------------

const FIXTURE_PATHS = {
  couple: resolve(process.cwd(), 'public/assets/ai/couple.jpg'),
  road: resolve(process.cwd(), 'public/assets/ai/road.jpg'),
  bird: resolve(process.cwd(), 'public/assets/real/bird.jpg'),
  house: resolve(process.cwd(), 'public/assets/real/house.jpg'),
} as const;

const PNG_SIG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const textEncoder = new TextEncoder();

function readFixtureBytes(path: string): Uint8Array {
  const buf = readFileSync(path);
  return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
}

/**
 * Parses JPEG SOF0/SOF1/SOF2 markers to extract exact image dimensions from real JPEG fixtures.
 */
function readJpegDimensions(bytes: Uint8Array): { width: number; height: number } {
  if (bytes.byteLength < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) {
    throw new Error('Not a valid JPEG buffer');
  }
  let offset = 2;
  while (offset + 4 <= bytes.byteLength) {
    if (bytes[offset] !== 0xff) {
      break;
    }
    while (offset < bytes.byteLength && bytes[offset] === 0xff) {
      offset++;
    }
    if (offset >= bytes.byteLength) break;
    const marker = bytes[offset++];
    if (marker === 0xd9 || marker === 0xda) break;
    if ((marker >= 0xd0 && marker <= 0xd8) || marker === 0x01) continue;
    if (offset + 2 > bytes.byteLength) break;
    const segLen = (bytes[offset] << 8) | bytes[offset + 1];
    if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2) {
      const height = (bytes[offset + 3] << 8) | bytes[offset + 4];
      const width = (bytes[offset + 5] << 8) | bytes[offset + 6];
      return { width, height };
    }
    offset += segLen;
  }
  throw new Error('JPEG SOF marker not found');
}

function makeSeededRng(seed: number): RngFunction {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Creates a smooth, natural-looking multi-frequency photographic RGB image of size `(width, height)`
 * seeded deterministically so high-frequency lattice spikes and Bayer correlations are cleanly measurable.
 */
function makeNaturalSceneRgb(width: number, height: number, seed = 1337): RgbImage {
  const data = new Uint8ClampedArray(width * height * 3);
  const rng = makeSeededRng(seed);
  const phase1 = rng() * Math.PI * 2;
  const phase2 = rng() * Math.PI * 2;

  for (let y = 0; y < height; y++) {
    const ny = y / Math.max(1, height - 1);
    const rowOff = y * width * 3;
    for (let x = 0; x < width; x++) {
      const nx = x / Math.max(1, width - 1);
      const base =
        118 +
        38 * Math.sin(2 * Math.PI * (1.5 * nx + 0.5 * ny) + phase1) +
        24 * Math.cos(2 * Math.PI * (2.0 * ny - 1.0 * nx) + phase2);
      const r = base + 22 * (nx - 0.5) + 12 * Math.sin(4 * Math.PI * nx);
      const g = base + 14 * (ny - 0.5) + 10 * Math.cos(3 * Math.PI * ny);
      const b = base - 18 * (nx - ny) + 8 * Math.sin(3 * Math.PI * (nx + ny));

      const idx = rowOff + x * 3;
      data[idx] = Math.round(r);
      data[idx + 1] = Math.round(g);
      data[idx + 2] = Math.round(b);
    }
  }

  return { data, width, height };
}

function makeSolidRgb(width: number, height: number, r: number, g: number, b: number): RgbImage {
  const data = new Uint8ClampedArray(width * height * 3);
  for (let i = 0; i < data.length; i += 3) {
    data[i] = r;
    data[i + 1] = g;
    data[i + 2] = b;
  }
  return { data, width, height };
}

function makeLinearGradientRgb(width: number, height: number): RgbImage {
  const data = new Uint8ClampedArray(width * height * 3);
  for (let y = 0; y < height; y++) {
    const gVal = Math.round(50 + (150 * y) / Math.max(1, height - 1));
    const rowOff = y * width * 3;
    for (let x = 0; x < width; x++) {
      const rVal = Math.round(50 + (150 * x) / Math.max(1, width - 1));
      const bVal = Math.round(180 - (80 * x) / Math.max(1, width - 1));
      const idx = rowOff + x * 3;
      data[idx] = rVal;
      data[idx + 1] = gVal;
      data[idx + 2] = bVal;
    }
  }
  return { data, width, height };
}

function concatBytes(...parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, p) => sum + p.byteLength, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.byteLength;
  }
  return out;
}

function makePngChunk(type: string, payload: Uint8Array): Uint8Array {
  const chunk = new Uint8Array(12 + payload.byteLength);
  const view = new DataView(chunk.buffer);
  view.setUint32(0, payload.byteLength, false);
  for (let i = 0; i < 4; i++) {
    chunk[4 + i] = type.charCodeAt(i);
  }
  chunk.set(payload, 8);
  view.setUint32(8 + payload.byteLength, crc32(chunk.subarray(4, 8 + payload.byteLength)), false);
  return chunk;
}

function makeValidPng(width: number, height: number, extraChunks: Uint8Array[] = []): Uint8Array {
  const ihdr = new Uint8Array(13);
  const view = new DataView(ihdr.buffer);
  view.setUint32(0, width, false);
  view.setUint32(4, height, false);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  const idat = new Uint8Array([0x78, 0x9c, 0x63, 0x00, 0x00, 0x00, 0x02, 0x00, 0x01]);
  return concatBytes(
    PNG_SIG,
    makePngChunk('IHDR', ihdr),
    ...extraChunks,
    makePngChunk('IDAT', idat),
    makePngChunk('IEND', new Uint8Array(0)),
  );
}

/**
 * Injects a synthetic JPEG APP11 (0xFF 0xEB) JUMBF/C2PA segment right after SOI
 * onto a real JPEG byte stream without mutating the input.
 */
function injectSyntheticJpegApp11C2pa(jpegBytes: Uint8Array): Uint8Array {
  const payload = concatBytes(
    new Uint8Array([0x4a, 0x50, 0x00, 0x01]), // JPEG XT / JUMBF header bytes
    textEncoder.encode('jumb'),
    new Uint8Array([0x00, 0x00, 0x00, 0x10]),
    textEncoder.encode('jumd'),
    textEncoder.encode('c2pa'),
    textEncoder.encode('c2pa.assertions'),
  );
  const segLen = payload.byteLength + 2;
  const app11 = new Uint8Array(2 + segLen);
  app11[0] = 0xff;
  app11[1] = 0xeb;
  app11[2] = (segLen >>> 8) & 0xff;
  app11[3] = segLen & 0xff;
  app11.set(payload, 4);
  return concatBytes(jpegBytes.subarray(0, 2), app11, jpegBytes.subarray(2));
}

function runHumanizerPixelPipeline(
  img: RgbImage,
  params: HumanizerPixelParams,
  rng?: RngFunction,
): RgbImage {
  let current = applyFlip(img, params.flip);
  current = applyCrop(current, params.cropRatio);
  current = applyPerspectiveTiltInscribed(current, params.perspectiveTilt);
  current = applyMicroRescaleGridBreak(current, params.microRescale);
  current = applyBayerCfaDemosaic(current, params.bayerCfa);
  current = applyRadialChromaticAberration(current, params.chromaticAberration);
  current = applyLensVignetting(current, params.vignetting);
  current = applySensorIsoGrain(current, params.isoGrain, rng);
  return current;
}

function runFakerPixelPipeline(
  img: RgbImage,
  params: FakerPixelParams,
  watermarkMask?: { mask: Uint8ClampedArray; logoSize: number; padding: number } | null,
): RgbImage {
  let current = applyCrop(img, params.cropRatio);
  current = applyPlasticityBilateral(current, params.plasticity);
  current = applyUnsharpMask(current, params.unsharpMask);
  current = applyChromaSmoothing(current, params.chromaBlur);
  current = applyHermitianSpectralGrid(current, params.spectralGrid);
  if (params.addGeminiWatermark && watermarkMask && watermarkMask.mask.length > 0) {
    current = applyGeminiWatermark(
      current,
      watermarkMask.mask,
      watermarkMask.logoSize,
      watermarkMask.padding,
    );
  }
  return current;
}

function findMetadata(entries: MetadataEntry[], group: MetadataEntry['group'], tag: string): string | undefined {
  return entries.find((e) => e.group === group && e.tag === tag)?.value;
}

/**
 * Measures the mean prominence (peak minus local 3x3 ring background) at the
 * Hermitian spectral lattice coordinates `(crow + 32k, ccol + 32m)` in the high-frequency zone.
 */
function measureSpectralLatticeProminence(
  magnitude: Float32Array,
  width: number,
  height: number,
  step = 32,
): { meanPeak: number; meanProminence: number; count: number } {
  const crow = Math.floor(height / 2);
  const ccol = Math.floor(width / 2);
  const maxRadius = Math.hypot(ccol, crow);
  const rThreshold = 0.5 * maxRadius;

  let peakSum = 0;
  let promSum = 0;
  let count = 0;

  for (let k = -Math.floor(crow / step); k <= Math.floor((height - 1 - crow) / step); k++) {
    const r = crow + k * step;
    if (r < 2 || r >= height - 2) continue;
    for (let m = -Math.floor(ccol / step); m <= Math.floor((width - 1 - ccol) / step); m++) {
      const c = ccol + m * step;
      if (c < 2 || c >= width - 2) continue;
      const dist = Math.hypot(c - ccol, r - crow);
      if (dist < rThreshold) continue;

      const peakVal = magnitude[r * width + c];
      let bgSum = 0;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          if (dx === 0 && dy === 0) continue;
          bgSum += magnitude[(r + dy) * width + (c + dx)];
        }
      }
      const bgMean = bgSum / 8;
      peakSum += peakVal;
      promSum += peakVal - bgMean;
      count++;
    }
  }

  return {
    meanPeak: count > 0 ? peakSum / count : 0,
    meanProminence: count > 0 ? promSum / count : 0,
    count,
  };
}

/**
 * In-process worker harness executing the exact DSP worker protocol & kernels,
 * allowing deterministic testing of `DspWorkerClient` cancellation, transfer safety,
 * and staleness guards in Node Vitest.
 */
function createInProcessDspWorker(options: { delayMs?: number; dropResponses?: boolean } = {}) {
  const terminated = { value: false };
  const postedRequests: Array<{ request: DspWorkerRequest; transfer?: Transferable[] }> = [];

  const worker: DspWorkerLike = {
    onmessage: null,
    onerror: null,
    postMessage(request: DspWorkerRequest, transfer?: Transferable[]) {
      postedRequests.push({ request, transfer });
      if (options.dropResponses) {
        return;
      }

      const execute = () => {
        if (terminated.value || !worker.onmessage) {
          return;
        }
        try {
          let response: DspWorkerResponse;
          if (request.type === 'ANALYZE_IMAGE') {
            const rgb: RgbImage = {
              data: request.rgbData,
              width: request.width,
              height: request.height,
            };
            const fftMagnitude = computeMagnitudeSpectrum(rgb, request.channel);
            const radialProfile = computeRadialProfile(fftMagnitude, request.width, request.height);
            const noiseResidual =
              request.includeNoiseResidual !== false
                ? computeNoiseResidual(
                    rgb,
                    request.noiseResidualGain ?? 12,
                    request.noiseResidualGrayscale ?? false,
                  )
                : null;
            response = {
              type: 'ANALYZE_IMAGE_RESULT',
              requestId: request.requestId,
              fftMagnitude,
              width: request.width,
              height: request.height,
              channel: request.channel,
              radialProfile,
              noiseResidual,
            };
          } else if (request.type === 'RUN_HUMANIZER') {
            const rgb = runHumanizerPixelPipeline(
              { data: request.rgbData, width: request.width, height: request.height },
              request.params,
              makeSeededRng(42),
            );
            response = {
              type: 'RUN_HUMANIZER_RESULT',
              requestId: request.requestId,
              rgb,
            };
          } else {
            const rgb = runFakerPixelPipeline(
              { data: request.rgbData, width: request.width, height: request.height },
              request.params,
              request.watermark,
            );
            response = {
              type: 'RUN_FAKER_RESULT',
              requestId: request.requestId,
              rgb,
            };
          }
          worker.onmessage({ data: response } as MessageEvent<DspWorkerResponse>);
        } catch (err) {
          worker.onmessage?.({
            data: {
              type: 'ERROR',
              requestId: request.requestId,
              message: err instanceof Error ? err.message : String(err),
            },
          } as MessageEvent<DspWorkerResponse>);
        }
      };

      if (options.delayMs && options.delayMs > 0) {
        setTimeout(execute, options.delayMs);
      } else {
        queueMicrotask(execute);
      }
    },
    terminate() {
      terminated.value = true;
    },
  };

  return { worker, terminated, postedRequests };
}

function flushAsync(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 15));
}

// ---------------------------------------------------------------------------
// 1. Real Sample Fixture Verification & Arbitrary-Size 2D FFT/IFFT Invariants
// ---------------------------------------------------------------------------

describe('Phase 7 Forensic Verification — DSP Invariants on Sample Fixture Dimensions', () => {
  it('confirms bundled sample fixtures match expected dimensions (couple.jpg 626x626, bird.jpg 1024x1024)', () => {
    const coupleBytes = readFixtureBytes(FIXTURE_PATHS.couple);
    const birdBytes = readFixtureBytes(FIXTURE_PATHS.bird);

    const coupleDims = readJpegDimensions(coupleBytes);
    const birdDims = readJpegDimensions(birdBytes);

    expect(coupleDims).toEqual({ width: 626, height: 626 });
    expect(birdDims).toEqual({ width: 1024, height: 1024 });
  });

  it(
    'verifies exact 2D FFT/IFFT round-trip (maxErr < 1e-6) on 1024x1024 (power-of-2), 626x626 (non-power-of-2), and cropped 4:5 dimensions',
    { timeout: 25_000 },
    () => {
      const coupleDims = readJpegDimensions(readFixtureBytes(FIXTURE_PATHS.couple));
      const birdDims = readJpegDimensions(readFixtureBytes(FIXTURE_PATHS.bird));

      const coupleImg = makeNaturalSceneRgb(coupleDims.width, coupleDims.height, 101);
      const croppedCouple = applyCrop(coupleImg, '4:5 (Portrait)');
      const birdImg = makeNaturalSceneRgb(birdDims.width, birdDims.height, 202);

      expect(croppedCouple.width).toBe(500);
      expect(croppedCouple.height).toBe(626);

      for (const sample of [birdImg, coupleImg, croppedCouple]) {
        const plane = extractChannel(sample, 'green');
        const freq = fft2(plane, null, sample.width, sample.height);
        const recon = ifft2(freq.re, freq.im, sample.width, sample.height);

        let maxRealErr = 0;
        let maxImagErr = 0;
        for (let i = 0; i < plane.length; i++) {
          const rErr = Math.abs(recon.re[i] - plane[i]);
          const iErr = Math.abs(recon.im[i]);
          if (rErr > maxRealErr) maxRealErr = rErr;
          if (iErr > maxImagErr) maxImagErr = iErr;
        }

        expect(maxRealErr).toBeLessThan(1e-6);
        expect(maxImagErr).toBeLessThan(1e-6);

        // Downsampled 3D topology grid stays bounded near 128x128
        const mag = computeMagnitudeSpectrum(sample, 'green');
        const down = downsampleSpectrum(mag, sample.width, sample.height, 128);
        expect(down.width).toBeGreaterThan(0);
        expect(down.height).toBeGreaterThan(0);
        expect(down.data.length).toBe(down.width * down.height);
      }
    },
  );

  it(
    'Hermitian Spectral Grid produces exact conjugate-symmetric peaks, measurable high-frequency radial uplift, and imaginary IFFT error < 1e-4 on 626x626 and 1024x1024',
    { timeout: 25_000 },
    () => {
      const coupleDims = readJpegDimensions(readFixtureBytes(FIXTURE_PATHS.couple));
      const birdDims = readJpegDimensions(readFixtureBytes(FIXTURE_PATHS.bird));

      for (const { width, height, seed } of [
        { ...coupleDims, seed: 303 },
        { ...birdDims, seed: 404 },
      ]) {
        const img = makeNaturalSceneRgb(width, height, seed);
        const greenBefore = extractChannel(img, 'green');
        const magBefore = computeMagnitudeSpectrum(img, 'green');
        const radialBefore = computeRadialProfile(magBefore, width, height, 64);
        const promBefore = measureSpectralLatticeProminence(magBefore, width, height, 32);

        // Single-channel exact Hermitian symmetry & imaginary residual verification
        const channelResult = injectHermitianSpectralGridChannel(greenBefore, width, height, 0.75);
        expect(channelResult.maxImagResidual).toBeLessThan(1e-4);

        const crow = Math.floor(height / 2);
        const ccol = Math.floor(width / 2);
        const { re, im } = channelResult.shiftedSpectrum;
        const twoCrowPlus2H = 2 * crow + 2 * height;
        const twoCcolPlus2W = 2 * ccol + 2 * width;

        // Verify conjugate symmetry F(-u, -v) = conj(F(u, v)) on boosted lattice points
        for (let k = -Math.floor(crow / 32); k <= Math.floor((height - 1 - crow) / 32); k++) {
          const r = crow + k * 32;
          const rConj = (twoCrowPlus2H - r) % height;
          for (let m = -Math.floor(ccol / 32); m <= Math.floor((width - 1 - ccol) / 32); m++) {
            const c = ccol + m * 32;
            const cConj = (twoCcolPlus2W - c) % width;
            const idx = r * width + c;
            const conjIdx = rConj * width + cConj;
            expect(Math.abs(re[idx] - re[conjIdx])).toBeLessThan(1e-6);
            expect(Math.abs(im[idx] + im[conjIdx])).toBeLessThan(1e-6);
          }
        }

        // Full RGB Hermitian grid injection -> quantized 8-bit image -> 2D & 1D radial spectrum
        const gridded = applyHermitianSpectralGrid(img, 0.75);
        const magAfter = computeMagnitudeSpectrum(gridded, 'green');
        const radialAfter = computeRadialProfile(magAfter, width, height, 64);
        const promAfter = measureSpectralLatticeProminence(magAfter, width, height, 32);

        expect(promAfter.count).toBeGreaterThan(0);
        expect(promAfter.meanProminence).toBeGreaterThan(promBefore.meanProminence + 15);

        // High-frequency radial bins (f >= 0.5) must show measurable spectral uplift
        // (isolated 1px lattice spikes averaged across ~17k-pixel concentric rings at 1024x1024)
        let highFreqDeltaMax = -Infinity;
        for (let b = 32; b < 64; b++) {
          const delta = radialAfter.magnitudes[b] - radialBefore.magnitudes[b];
          if (delta > highFreqDeltaMax) highFreqDeltaMax = delta;
        }
        expect(highFreqDeltaMax).toBeGreaterThan(0.1);
      }
    },
  );

  it(
    'full Humanizer pipeline attenuates artificial high-frequency spectral grid peaks without introducing black or mirrored borders',
    { timeout: 20_000 },
    () => {
      // 1. Start with a smooth scene (256x256) and inject a strong artificial spectral grid
      const base = makeNaturalSceneRgb(256, 256, 505);
      const syntheticAi = applyHermitianSpectralGrid(base, 0.9);
      const aiMag = computeMagnitudeSpectrum(syntheticAi, 'green');
      const aiProm = measureSpectralLatticeProminence(aiMag, 256, 256, 32);
      expect(aiProm.meanProminence).toBeGreaterThan(20);

      // 2. Run the full 8-step Humanizer pipeline ('subtle-mobile' + perspective tilt)
      const humanizerPreset: HumanizerParams = {
        ...HUMANIZER_PRESETS['subtle-mobile'],
        perspectiveTilt: 0.2,
      };
      const humanized = runHumanizerPixelPipeline(
        syntheticAi,
        humanizerPreset,
        makeSeededRng(777),
      );
      const humMag = computeMagnitudeSpectrum(humanized, 'green');
      const humProm = measureSpectralLatticeProminence(humMag, humanized.width, humanized.height, 32);

      // Grid lattice peaks must be strongly suppressed by micro-rescale + tilt + CFA + grain
      expect(humProm.meanProminence).toBeLessThan(aiProm.meanProminence * 0.35);

      // 3. Zero black borders invariant on uniform bright image (solid RGB 200, 180, 160)
      const solid = makeSolidRgb(160, 160, 200, 180, 160);
      const noBlackGeom = applyRadialChromaticAberration(
        applyMicroRescaleGridBreak(applyPerspectiveTiltInscribed(solid, 0.8), 0.8),
        0.8,
      );
      for (let i = 0; i < noBlackGeom.data.length; i += 3) {
        expect(noBlackGeom.data[i]).toBeGreaterThanOrEqual(198);
        expect(noBlackGeom.data[i + 1]).toBeGreaterThanOrEqual(178);
        expect(noBlackGeom.data[i + 2]).toBeGreaterThanOrEqual(158);
      }

      // Even with full Humanizer preset (including vignetting & grain), zero pure-black (0,0,0) border pixels exist
      const solidHumanized = runHumanizerPixelPipeline(
        solid,
        humanizerPreset,
        makeSeededRng(888),
      );
      for (let x = 0; x < solidHumanized.width; x++) {
        for (const y of [0, solidHumanized.height - 1]) {
          const idx = (y * solidHumanized.width + x) * 3;
          expect(solidHumanized.data[idx]).toBeGreaterThan(40);
          expect(solidHumanized.data[idx + 1]).toBeGreaterThan(40);
          expect(solidHumanized.data[idx + 2]).toBeGreaterThan(40);
        }
      }

      // 4. Zero mirrored borders invariant on a strictly monotonic linear gradient image
      const grad = makeLinearGradientRgb(160, 160);
      const tiltedGrad = applyPerspectiveTiltInscribed(grad, 0.75);
      const rescaledGrad = applyMicroRescaleGridBreak(grad, 0.75);
      const caGrad = applyRadialChromaticAberration(grad, 0.75);

      for (const warped of [tiltedGrad, rescaledGrad, caGrad]) {
        // Along the top and bottom rows, R must remain monotonically non-decreasing left->right
        // (a mirrored border like OpenCV BORDER_REFLECT would reverse slope at the edges)
        for (const y of [0, 1, warped.height - 2, warped.height - 1]) {
          let inversions = 0;
          for (let x = 1; x < warped.width; x++) {
            const prevR = warped.data[(y * warped.width + (x - 1)) * 3];
            const currR = warped.data[(y * warped.width + x) * 3];
            if (currR < prevR - 2) inversions++;
          }
          expect(inversions).toBe(0);
        }
      }
    },
  );

  it('RGGB Bayer CFA demosaicing preserves flat/edge detail while introducing measurable 2x2 Bayer spectral correlation', () => {
    // 1. Flat region accuracy
    const flat = makeSolidRgb(64, 64, 145, 110, 82);
    const flatDemosaiced = applyBayerCfaDemosaic(flat, true);
    for (let i = 0; i < flat.data.length; i++) {
      expect(Math.abs(flatDemosaiced.data[i] - flat.data[i])).toBeLessThanOrEqual(1);
    }

    // 2. High-frequency scene: Bayer CFA preserves overall signal while introducing 2x2 Nyquist CFA correlation
    const width = 128;
    const height = 128;
    const rng = makeSeededRng(909);
    const noisy = new Uint8ClampedArray(width * height * 3);
    for (let i = 0; i < noisy.length; i += 3) {
      // Independent R, G, B micro-texture (zero inter-channel correlation initially)
      noisy[i] = Math.round(128 + (rng() - 0.5) * 60);
      noisy[i + 1] = Math.round(128 + (rng() - 0.5) * 60);
      noisy[i + 2] = Math.round(128 + (rng() - 0.5) * 60);
    }
    const srcImg: RgbImage = { data: noisy, width, height };
    const demosaiced = applyBayerCfaDemosaic(srcImg, true);

    // Measure Pearson correlation between adjacent R-G residual differences on Bayer 2x2 structure
    const corrBetweenRG = (img: RgbImage): number => {
      const n = img.width * img.height;
      let sumR = 0;
      let sumG = 0;
      for (let i = 0; i < img.data.length; i += 3) {
        sumR += img.data[i];
        sumG += img.data[i + 1];
      }
      const meanR = sumR / n;
      const meanG = sumG / n;
      let cov = 0;
      let varR = 0;
      let varG = 0;
      for (let i = 0; i < img.data.length; i += 3) {
        const dr = img.data[i] - meanR;
        const dg = img.data[i + 1] - meanG;
        cov += dr * dg;
        varR += dr * dr;
        varG += dg * dg;
      }
      return cov / Math.sqrt(varR * varG + 1e-12);
    };

    const corrBefore = Math.abs(corrBetweenRG(srcImg));
    const corrAfter = Math.abs(corrBetweenRG(demosaiced));
    // Malvar-He-Cutler gradient-corrected demosaicing couples R/G/B across the 2x2 RGGB mosaic
    expect(corrBefore).toBeLessThan(0.05);
    expect(corrAfter).toBeGreaterThan(0.15);
  });

  it('full Faker pipeline (presets + Gemini watermark) executes cleanly without mutating input buffers', () => {
    const src = makeNaturalSceneRgb(128, 128, 606);
    const snapshot = new Uint8ClampedArray(src.data);

    // Synthetic 16x16 white 50% alpha watermark mask
    const logoSize = 16;
    const mask = new Uint8ClampedArray(logoSize * logoSize * 4);
    for (let i = 0; i < mask.length; i += 4) {
      mask[i] = 255;
      mask[i + 1] = 255;
      mask[i + 2] = 255;
      mask[i + 3] = 128;
    }

    const fakerParams: FakerParams = {
      ...DEFAULT_FAKER_PARAMS,
      ...FAKER_PRESETS['google-imagen'],
    };

    const faked = runFakerPixelPipeline(src, fakerParams, {
      mask,
      logoSize,
      padding: 10,
    });

    // Source buffer untouched
    expect(src.data).toEqual(snapshot);
    expect(faked.width).toBe(128);
    expect(faked.height).toBe(128);

    // Watermark visibly brightened bottom-right corner region relative to unwatermarked run
    const noWatermark = runFakerPixelPipeline(
      src,
      { ...fakerParams, addGeminiWatermark: false },
      null,
    );
    const wmX = 128 - 10 - logoSize + 4;
    const wmY = 128 - 10 - logoSize + 4;
    const idx = (wmY * 128 + wmX) * 3;
    expect(faked.data[idx]).toBeGreaterThan(noWatermark.data[idx]);
  });
});

// ---------------------------------------------------------------------------
// 2. Metadata (All 6 Profiles) & C2PA / JUMBF Round-Trips on Real Sample Fixtures
// ---------------------------------------------------------------------------

describe('Phase 7 Forensic Verification — Metadata & C2PA/JUMBF Round-Trips', () => {
  it('round-trips all 4 JPEG metadata profiles (iPhone 15 Pro + GPS, Sony A7III, Google Tag, ChatGPT Tag) on real sample fixtures', async () => {
    const coupleBytes = readFixtureBytes(FIXTURE_PATHS.couple);
    const birdBytes = readFixtureBytes(FIXTURE_PATHS.bird);
    const fixedDate = new Date(2025, 4, 15, 14, 30, 45);

    // 1. iPhone 15 Pro + GPS on couple.jpg
    const iphoneBytes = injectJpegMetadata(coupleBytes, 'iPhone 15 Pro', {
      injectGps: true,
      latitude: 40.7128,
      longitude: -74.006,
      date: fixedDate,
    });
    expect(iphoneBytes[0]).toBe(0xff);
    expect(iphoneBytes[1]).toBe(0xd8);
    expect(readJpegDimensions(iphoneBytes)).toEqual({ width: 626, height: 626 });

    const iphoneMeta = await extractMetadata(iphoneBytes);
    expect(findMetadata(iphoneMeta, 'EXIF', 'Make')).toBe('Apple');
    expect(findMetadata(iphoneMeta, 'EXIF', 'Model')).toBe('iPhone 15 Pro');
    expect(findMetadata(iphoneMeta, 'EXIF', 'Software')).toBe('17.5.1');
    expect(findMetadata(iphoneMeta, 'EXIF', 'LensModel')).toContain('6.765mm');
    expect(findMetadata(iphoneMeta, 'EXIF', 'FocalLength')).toBe('6.765 mm');
    expect(findMetadata(iphoneMeta, 'EXIF', 'FNumber')).toBe('f/1.78');
    expect(findMetadata(iphoneMeta, 'EXIF', 'ExposureTime')).toBe('1/120 s');
    expect(findMetadata(iphoneMeta, 'EXIF', 'ISO')).toBe('64');
    expect(findMetadata(iphoneMeta, 'EXIF', 'DateTimeOriginal')).toBe('2025-05-15 14:30:45');
    expect(findMetadata(iphoneMeta, 'GPS', 'GPSLatitudeRef')).toBe('N');
    expect(findMetadata(iphoneMeta, 'GPS', 'GPSLongitudeRef')).toBe('W');

    // 2. Sony A7III on bird.jpg
    const sonyBytes = injectJpegMetadata(birdBytes, 'Sony A7III', {
      injectGps: false,
      date: fixedDate,
    });
    expect(readJpegDimensions(sonyBytes)).toEqual({ width: 1024, height: 1024 });

    const sonyMeta = await extractMetadata(sonyBytes);
    expect(findMetadata(sonyMeta, 'EXIF', 'Make')).toBe('SONY');
    expect(findMetadata(sonyMeta, 'EXIF', 'Model')).toBe('ILCE-7M3');
    expect(findMetadata(sonyMeta, 'EXIF', 'Software')).toBe('ILCE-7M3 v4.01');
    expect(findMetadata(sonyMeta, 'EXIF', 'LensModel')).toBe('FE 35mm F1.4 GM');
    expect(findMetadata(sonyMeta, 'EXIF', 'FocalLength')).toBe('35 mm');
    expect(findMetadata(sonyMeta, 'EXIF', 'FNumber')).toBe('f/2.8');
    expect(findMetadata(sonyMeta, 'EXIF', 'ExposureTime')).toBe('1/250 s');
    expect(findMetadata(sonyMeta, 'EXIF', 'ISO')).toBe('100');
    expect(sonyMeta.filter((e) => e.group === 'GPS')).toHaveLength(0);

    // 3. Google Tag (EXIF + TIFF 700 + standard JPEG APP1 XMP) on bird.jpg
    const googleBytes = injectJpegMetadata(birdBytes, 'Google Tag', { date: fixedDate });
    const googleMeta = await extractMetadata(googleBytes);
    expect(findMetadata(googleMeta, 'EXIF', 'Make')).toBe('Google');
    expect(findMetadata(googleMeta, 'EXIF', 'Model')).toBe('Google Generative AI');
    expect(findMetadata(googleMeta, 'EXIF', 'Software')).toBe('Picasa');
    expect(
      googleMeta.some(
        (e) => e.group === 'XMP' && e.value.includes('Made with Google AI'),
      ),
    ).toBe(true);
    expect(
      googleMeta.some(
        (e) =>
          e.group === 'XMP' &&
          e.value.includes('http://cv.iptc.org/newscodes/digitalsourcetype/trainedAlgorithmicMedia'),
      ),
    ).toBe(true);

    // 4. ChatGPT Tag (EXIF + fixed "Digital Source Type" UserComment) on couple.jpg
    const chatgptBytes = injectJpegMetadata(coupleBytes, 'ChatGPT Tag', { date: fixedDate });
    const chatgptMeta = await extractMetadata(chatgptBytes);
    expect(findMetadata(chatgptMeta, 'EXIF', 'Make')).toBe('OpenAI');
    expect(findMetadata(chatgptMeta, 'EXIF', 'Model')).toBe('DALL-E 3');
    expect(findMetadata(chatgptMeta, 'EXIF', 'Software')).toBe('GPT-4o, OpenAI API');
    const userComment = findMetadata(chatgptMeta, 'EXIF', 'UserComment');
    expect(userComment).toContain('Digital Source Type: trainedAlgorithmicMedia');
    expect(userComment).not.toContain('Digtial');
  });

  it('round-trips both PNG AI metadata profiles (Midjourney Tag, Stable Diffusion) with valid CRC32 tEXt chunks', async () => {
    const basePng = makeValidPng(626, 626);

    // 5. Midjourney Tag (PNG)
    const mjPng = injectPngMetadata(basePng, 'Midjourney Tag', {
      prompt: 'Neon rainy Tokyo street, 35mm film',
      jobId: '87654321',
    });
    expect(isPng(mjPng)).toBe(true);
    const mjChunks = await parsePngTextChunks(mjPng);
    expect(mjChunks.map((c) => c.keyword)).toEqual(['Description', 'Author', 'Software']);

    const mjMeta = await extractMetadata(mjPng);
    expect(findMetadata(mjMeta, 'PNG', 'Description')).toBe(
      'Neon rainy Tokyo street, 35mm film --v 7 Job ID: 87654321',
    );
    expect(findMetadata(mjMeta, 'PNG', 'Author')).toBe('Midjourney');
    expect(findMetadata(mjMeta, 'PNG', 'Software')).toBe('Midjourney v7');

    // 6. Stable Diffusion (PNG)
    const sdPng = injectPngMetadata(basePng, 'Stable Diffusion', {
      prompt: 'Bioluminescent forest at twilight',
      width: 626,
      height: 626,
      seed: 123456789,
    });
    expect(isPng(sdPng)).toBe(true);
    const sdMeta = await extractMetadata(sdPng);
    const sdParams = findMetadata(sdMeta, 'PNG', 'parameters');
    expect(sdParams).toContain('Bioluminescent forest at twilight');
    expect(sdParams).toContain('Negative prompt: blurry, lowres, watermark');
    expect(sdParams).toContain('Seed: 123456789');
    expect(sdParams).toContain('Size: 626x626');
    expect(sdParams).toContain('Model: sd_xl_base_1.0');
  });

  it('detects real and synthetic JPEG APP11 JUMBF/C2PA and PNG caBX fixtures while returning detected: false on standard JPEGs and plain PNGs', () => {
    // Negative checks on standard sample JPEGs without C2PA
    for (const path of [FIXTURE_PATHS.couple, FIXTURE_PATHS.bird, FIXTURE_PATHS.house]) {
      const result = detectC2pa(readFixtureBytes(path));
      expect(result).toEqual({
        detected: false,
        container: null,
        markers: [],
      });
    }

    // Positive check on real bundled AI sample road.jpg (carries authentic C2PA/JUMBF credentials)
    const roadC2pa = detectC2pa(readFixtureBytes(FIXTURE_PATHS.road));
    expect(roadC2pa.detected).toBe(true);
    expect(roadC2pa.container).toBe('jpeg-app11');
    expect(roadC2pa.markers).toContain('jumb');
    expect(roadC2pa.markers).toContain('c2pa');

    // Negative check on plain PNG
    const plainPng = makeValidPng(64, 64);
    expect(detectC2pa(plainPng)).toEqual({
      detected: false,
      container: null,
      markers: [],
    });

    // Positive check: synthetic JPEG APP11 JUMBF/C2PA injected onto real couple.jpg
    const jpegWithC2pa = injectSyntheticJpegApp11C2pa(readFixtureBytes(FIXTURE_PATHS.couple));
    const jpegResult = detectC2pa(jpegWithC2pa);
    expect(jpegResult.detected).toBe(true);
    expect(jpegResult.container).toBe('jpeg-app11');
    expect(jpegResult.markers).toContain('jumb');
    expect(jpegResult.markers).toContain('c2pa');
    expect(jpegResult.markers).toContain('c2pa.assertions');

    // Positive check: synthetic PNG caBX chunk
    const cabxPayload = textEncoder.encode('jumb\x00\x00c2pa\x00c2pa.claim');
    const pngWithC2pa = makeValidPng(64, 64, [makePngChunk('caBX', cabxPayload)]);
    const pngResult = detectC2pa(pngWithC2pa);
    expect(pngResult.detected).toBe(true);
    expect(pngResult.container).toBe('png-cabx');
    expect(pngResult.markers).toContain('caBX');
    expect(pngResult.markers).toContain('jumb');
    expect(pngResult.markers).toContain('c2pa');
  });
});

// ---------------------------------------------------------------------------
// 3. Web Worker & ImageSession End-to-End Regressions (Inspect in Scanner)
// ---------------------------------------------------------------------------

describe('Phase 7 Forensic Verification — Worker & Session Regressions', () => {
  it('DspWorkerClient executes analyzeImage, runHumanizer, and runFaker without detaching caller buffers and handles cancel/AbortSignal cleanly', async () => {
    const createdWorkers: Array<ReturnType<typeof createInProcessDspWorker>> = [];
    const client = new DspWorkerClient(() => {
      const w = createInProcessDspWorker();
      createdWorkers.push(w);
      return w.worker;
    });

    const img = makeNaturalSceneRgb(64, 64, 123);
    const originalCopy = new Uint8ClampedArray(img.data);

    // 1. analyzeImage preserves caller buffer & returns valid spectrum + radial profile + noise residual
    const analysis = await client.analyzeImage(img, 'green');
    expect(img.data.byteLength).toBe(originalCopy.byteLength);
    expect(img.data).toEqual(originalCopy);
    expect(analysis.fftMagnitude.length).toBe(64 * 64);
    expect(analysis.radialProfile.frequencies.length).toBe(64);
    expect(analysis.noiseResidual?.width).toBe(64);

    // Verify transfer list did NOT pass the caller's original ArrayBuffer
    const firstTransfer = createdWorkers[0].postedRequests[0].transfer ?? [];
    expect(firstTransfer).not.toContain(img.data.buffer);
    expect(firstTransfer.length).toBe(1);

    // 2. runHumanizer & runFaker preserve caller buffer
    const humanized = await client.runHumanizer(img, HUMANIZER_PRESETS['subtle-mobile']);
    expect(humanized.width).toBe(64);
    expect(img.data).toEqual(originalCopy);

    const faked = await client.runFaker(img, {
      ...DEFAULT_FAKER_PARAMS,
      ...FAKER_PRESETS['stable-diffusion'],
    });
    expect(faked.width).toBe(64);
    expect(img.data).toEqual(originalCopy);

    // 3. Cancellation terminates busy worker, rejects with DspCancelledError, and lazily re-spawns on next job
    const slowWorkers: Array<ReturnType<typeof createInProcessDspWorker>> = [];
    const slowClient = new DspWorkerClient(() => {
      const w = createInProcessDspWorker({ delayMs: 80 });
      slowWorkers.push(w);
      return w.worker;
    });

    const pendingJob = slowClient.analyzeImage(img, 'luminance');
    expect(slowClient.pendingCount).toBe(1);
    slowClient.cancel('Superseded by new image load');

    await expect(pendingJob).rejects.toSatisfy((err: unknown) => isDspCancelledError(err));
    expect(slowClient.pendingCount).toBe(0);
    expect(slowWorkers[0].terminated.value).toBe(true);

    // AbortSignal cancellation
    const abortCtrl = new AbortController();
    const abortedJob = slowClient.analyzeImage(img, 'blue', { signal: abortCtrl.signal });
    abortCtrl.abort();
    await expect(abortedJob).rejects.toBeInstanceOf(DspCancelledError);
    expect(slowWorkers[1].terminated.value).toBe(true);

    // Next request lazily spawns a fresh worker and succeeds
    const recovered = await slowClient.analyzeImage(img, 'red');
    expect(recovered.channel).toBe('red');
    expect(slowWorkers.length).toBe(3);

    // Utility guard: collectTransferableBuffers deduplicates and skips sub-views
    const parentBuf = new ArrayBuffer(32);
    const subView = new Uint8Array(parentBuf, 8, 8);
    const fullView = new Uint8Array(16);
    expect(collectTransferableBuffers(subView, fullView, fullView)).toEqual([fullView.buffer]);

    client.dispose();
    slowClient.dispose();
  });

  it('Inspect in Scanner round-trip transfers Humanizer/Faker output with updated metadata, C2PA, Noise Residual, ELA, and spectra while revoking old ObjectURLs', async () => {
    const coupleBytes = readFixtureBytes(FIXTURE_PATHS.couple);
    const workerClient = new DspWorkerClient(() => createInProcessDspWorker().worker);

    let urlSeq = 0;
    const revokedUrls: string[] = [];

    // Small fast RGB fixture for session round-trip so full FFT + Noise Residual runs in milliseconds
    const initialRgb = makeNaturalSceneRgb(64, 64, 11);
    const roundTripRgb = applyHermitianSpectralGrid(initialRgb, 0.85);
    let decodeCall = 0;

    const controller = new ImageSessionController({
      dspClient: workerClient,
      decodeImageToRgb: vi.fn(async () => {
        decodeCall++;
        const rgb = decodeCall === 1 ? initialRgb : roundTripRgb;
        return {
          ...rgb,
          originalWidth: rgb.width,
          originalHeight: rgb.height,
        };
      }),
      extractMetadata,
      detectC2pa,
      computeElaImageData: vi.fn(async (rgb) => ({
        width: rgb.width,
        height: rgb.height,
        data: new Uint8ClampedArray(rgb.width * rgb.height * 4),
      }) as ImageData),
      rgbToImageData: vi.fn((rgb) => ({
        width: rgb.width,
        height: rgb.height,
        data: new Uint8ClampedArray(rgb.width * rgb.height * 4),
      }) as ImageData),
      encodeImageDataToBlob: vi.fn(
        async () => new Blob([new Uint8Array([1, 2, 3])], { type: 'image/png' }),
      ),
      createObjectUrl: vi.fn(() => `blob:forensic/${++urlSeq}`),
      revokeObjectUrl: vi.fn((url) => {
        revokedUrls.push(url);
      }),
      fetchSampleBytes: vi.fn(async () => coupleBytes.slice().buffer),
    });

    // Step 1: Load initial sample into Scanner
    await controller.loadSample(SAMPLE_ASSETS[0]);
    await flushAsync();

    const s1 = controller.getSnapshot().session!;
    expect(s1.sourceKind).toBe('sample');
    expect(s1.fftMagnitude?.length).toBe(64 * 64);
    expect(s1.radialProfile?.frequencies.length).toBe(64);
    expect(s1.noiseResidualUrl).toBeTruthy();
    expect(s1.elaUrl).toBeTruthy();
    expect(s1.c2pa?.detected).toBe(false);
    expect(findMetadata(s1.metadata ?? [], 'EXIF', 'Make')).toBeUndefined();

    const s1Urls = [s1.previewUrl, s1.noiseResidualUrl!, s1.elaUrl!];

    // Step 2: Simulate Faker -> Google Tag JPEG output + one-click "Inspect in Scanner" (`loadFromBlob`)
    const fakedJpeg = injectJpegMetadata(coupleBytes, 'Google Tag');
    const fakedBlob = new Blob([fakedJpeg.slice().buffer], { type: 'image/jpeg' });

    await controller.loadFromBlob(fakedBlob, 'couple_faked.jpg');
    await flushAsync();

    const s2 = controller.getSnapshot().session!;
    expect(s2.id).not.toBe(s1.id);
    expect(s2.sourceKind).toBe('roundtrip');
    expect(s2.filename).toBe('couple_faked.jpg');
    expect(s2.mimeType).toBe('image/jpeg');
    expect(s2.processed).toBeNull();
    expect(s2.noiseResidualUrl).toBeTruthy();
    expect(s2.elaUrl).toBeTruthy();
    expect(s2.fftMagnitude?.length).toBe(64 * 64);
    expect(s2.radialProfile?.magnitudes.length).toBe(64);

    // Newly injected Google Tag EXIF + XMP must appear automatically in Scanner metadata
    expect(findMetadata(s2.metadata ?? [], 'EXIF', 'Make')).toBe('Google');
    expect(findMetadata(s2.metadata ?? [], 'EXIF', 'Model')).toBe('Google Generative AI');
    expect(
      (s2.metadata ?? []).some((e) => e.group === 'XMP' && e.value.includes('Made with Google AI')),
    ).toBe(true);

    // Every prior ObjectURL from session 1 must have been revoked
    for (const oldUrl of s1Urls) {
      expect(revokedUrls).toContain(oldUrl);
    }

    // Step 3: Verify switching channel on round-trip session updates spectrum cleanly
    await controller.setFftChannel('luminance' as FftChannel);
    const s2Luma = controller.getSnapshot().session!;
    expect(s2Luma.fftChannel).toBe('luminance');
    expect(s2Luma.fftMagnitude?.length).toBe(64 * 64);
    expect(s2Luma.metadata).toEqual(s2.metadata);

    controller.dispose();
    workerClient.dispose();
  });
});
