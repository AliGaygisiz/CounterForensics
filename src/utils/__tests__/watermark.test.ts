import { describe, expect, it } from 'vitest';
import type { RgbImage } from '../../engine/types.ts';
import {
  DspCancelledError,
  DspWorkerClient,
  isDspCancelledError,
  type DspWorkerLike,
} from '../../worker/dspClient.ts';
import type {
  DspWorkerRequest,
  DspWorkerResponse,
} from '../../worker/protocol.ts';
import {
  applyGeminiWatermark,
  computeGeminiWatermarkLayout,
} from '../watermark.ts';

function makeSolidRgb(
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

function makeWhiteMask(logoSize: number, alphaByte: number): Uint8ClampedArray {
  const mask = new Uint8ClampedArray(logoSize * logoSize * 4);
  for (let i = 0; i < mask.length; i += 4) {
    mask[i] = 255;
    mask[i + 1] = 255;
    mask[i + 2] = 255;
    mask[i + 3] = alphaByte;
  }
  return mask;
}

describe('computeGeminiWatermarkLayout', () => {
  it('matches spec formula floor(sqrt(min(H, W)) * 1.5) and floor(logoSize * 0.66)', () => {
    // 1024x1024 -> sqrt(1024) = 32 -> logoSize = 48, padding = floor(48 * 0.66) = 31
    expect(computeGeminiWatermarkLayout(1024, 1024)).toEqual({
      logoSize: 48,
      padding: 31,
    });

    // Landscape 1600x900 -> min = 900, sqrt = 30 -> logoSize = 45, padding = floor(29.7) = 29
    expect(computeGeminiWatermarkLayout(1600, 900)).toEqual({
      logoSize: 45,
      padding: 29,
    });

    // Portrait 400x800 -> min = 400, sqrt = 20 -> logoSize = 30, padding = floor(19.8) = 19
    expect(computeGeminiWatermarkLayout(400, 800)).toEqual({
      logoSize: 30,
      padding: 19,
    });

    // Degenerate zero dimensions
    expect(computeGeminiWatermarkLayout(0, 100)).toEqual({
      logoSize: 0,
      padding: 0,
    });
  });
});

describe('applyGeminiWatermark', () => {
  it('blends pure-white 50% opacity mask in bottom-right corner without mutating input', () => {
    const src = makeSolidRgb(40, 30, 20, 40, 60);
    const snapshot = src.data.slice();
    const logoSize = 6;
    const padding = 4;
    const alphaByte = 128; // ~50.2% opacity
    const mask = makeWhiteMask(logoSize, alphaByte);

    const out = applyGeminiWatermark(src, mask, logoSize, padding);

    // Input must remain untouched
    expect(src.data).toEqual(snapshot);
    expect(out.data).not.toBe(src.data);
    expect(out.width).toBe(40);
    expect(out.height).toBe(30);

    const xOffset = 40 - logoSize - padding; // 30
    const yOffset = 30 - logoSize - padding; // 20
    const alpha = alphaByte / 255;
    const expectedR = Math.round(255 * alpha + 20 * (1 - alpha));
    const expectedG = Math.round(255 * alpha + 40 * (1 - alpha));
    const expectedB = Math.round(255 * alpha + 60 * (1 - alpha));

    for (let y = 0; y < 30; y++) {
      for (let x = 0; x < 40; x++) {
        const idx = (y * 40 + x) * 3;
        const inRoi =
          x >= xOffset &&
          x < xOffset + logoSize &&
          y >= yOffset &&
          y < yOffset + logoSize;

        if (inRoi) {
          expect(out.data[idx]).toBe(expectedR);
          expect(out.data[idx + 1]).toBe(expectedG);
          expect(out.data[idx + 2]).toBe(expectedB);
        } else {
          expect(out.data[idx]).toBe(20);
          expect(out.data[idx + 1]).toBe(40);
          expect(out.data[idx + 2]).toBe(60);
        }
      }
    }
  });

  it('leaves pixels untouched where mask alpha is 0', () => {
    const src = makeSolidRgb(20, 20, 10, 20, 30);
    const logoSize = 4;
    const mask = makeWhiteMask(logoSize, 0);
    // Only set top-left pixel of mask to 50% opacity
    mask[3] = 128;

    const out = applyGeminiWatermark(src, mask, logoSize, 2);
    const xOffset = 20 - 4 - 2; // 14
    const yOffset = 20 - 4 - 2; // 14

    const blendedIdx = (yOffset * 20 + xOffset) * 3;
    expect(out.data[blendedIdx]).toBeGreaterThan(100);

    const transparentIdx = (yOffset * 20 + (xOffset + 1)) * 3;
    expect(out.data[transparentIdx]).toBe(10);
    expect(out.data[transparentIdx + 1]).toBe(20);
    expect(out.data[transparentIdx + 2]).toBe(30);
  });

  it('returns an unchanged clone when watermark does not fit within image bounds', () => {
    const src = makeSolidRgb(8, 8, 90, 100, 110);
    const mask = makeWhiteMask(6, 128);
    // yOffset = 8 - 6 - 4 = -2 < 0
    const out = applyGeminiWatermark(src, mask, 6, 4);

    expect(out.data).toEqual(src.data);
    expect(out.data).not.toBe(src.data);
  });

  it('throws RangeError when mask byte length does not match logoSize * logoSize * 4', () => {
    const src = makeSolidRgb(20, 20, 0, 0, 0);
    const badMask = new Uint8ClampedArray(10);
    expect(() => applyGeminiWatermark(src, badMask, 4, 2)).toThrow(RangeError);
  });
});

interface MockWorkerRecord {
  worker: DspWorkerLike;
  posted: Array<{ message: DspWorkerRequest; transfer: Transferable[] }>;
  terminated: boolean;
  emitMessage: (response: DspWorkerResponse) => void;
}

function createMockWorkerFactory() {
  const created: MockWorkerRecord[] = [];

  const factory = (): DspWorkerLike => {
    const record: MockWorkerRecord = {
      posted: [],
      terminated: false,
      emitMessage(response: DspWorkerResponse) {
        record.worker.onmessage?.({ data: response } as MessageEvent<DspWorkerResponse>);
      },
      worker: {
        onmessage: null,
        onerror: null,
        postMessage(message: DspWorkerRequest, transfer: Transferable[] = []) {
          record.posted.push({ message, transfer });
        },
        terminate() {
          record.terminated = true;
        },
      },
    };
    created.push(record);
    return record.worker;
  };

  return { factory, created };
}

describe('DspWorkerClient transfer safety, staleness guard, and cancellation', () => {
  it('transfers cloned buffers so caller rgbData and watermark mask are never detached', async () => {
    const { factory, created } = createMockWorkerFactory();
    const client = new DspWorkerClient(factory);
    const src = makeSolidRgb(8, 8, 12, 34, 56);
    const mask = makeWhiteMask(4, 128);

    const promise = client.runFaker(
      src,
      {
        cropRatio: 'Original',
        spectralGrid: 0.4,
        plasticity: 0.2,
        unsharpMask: 0.3,
        chromaBlur: 0.2,
        addGeminiWatermark: true,
      },
      { mask, logoSize: 4, padding: 2 },
    );

    expect(created).toHaveLength(1);
    const { message, transfer } = created[0].posted[0];
    expect(message.type).toBe('RUN_FAKER');
    expect(transfer).toHaveLength(2);
    // Transferred buffers must be distinct clones, never the caller's own ArrayBuffers.
    expect(transfer).not.toContain(src.data.buffer);
    expect(transfer).not.toContain(mask.buffer);
    expect(src.data.buffer.byteLength).toBe(8 * 8 * 3);
    expect(mask.buffer.byteLength).toBe(4 * 4 * 4);

    created[0].emitMessage({
      type: 'RUN_FAKER_RESULT',
      requestId: message.requestId,
      rgb: makeSolidRgb(8, 8, 99, 99, 99),
    });

    const result = await promise;
    expect(result.data[0]).toBe(99);
    expect(src.data[0]).toBe(12);
    client.dispose();
  });

  it('cancels in-flight jobs, terminates the busy worker, ignores stale replies, and respawns cleanly', async () => {
    const { factory, created } = createMockWorkerFactory();
    const client = new DspWorkerClient(factory);
    const src = makeSolidRgb(4, 4, 50, 60, 70);

    const firstPromise = client.analyzeImage(src, 'green');
    expect(client.pendingCount).toBe(1);
    const firstWorker = created[0];
    const firstReqId = firstWorker.posted[0].message.requestId;

    client.cancel('Switching image');
    await expect(firstPromise).rejects.toThrow(DspCancelledError);
    expect(firstWorker.terminated).toBe(true);
    expect(client.pendingCount).toBe(0);

    // Late stale message from terminated worker must be ignored
    firstWorker.emitMessage({
      type: 'ANALYZE_IMAGE_RESULT',
      requestId: firstReqId,
      fftMagnitude: new Float32Array(16),
      width: 4,
      height: 4,
      channel: 'green',
      radialProfile: {
        frequencies: new Float32Array(4),
        magnitudes: new Float32Array(4),
      },
      noiseResidual: null,
    });

    // Next request lazily spawns a fresh worker
    const secondPromise = client.analyzeImage(src, 'luminance', {
      includeNoiseResidual: false,
    });
    expect(created).toHaveLength(2);
    const secondWorker = created[1];
    const secondReqId = secondWorker.posted[0].message.requestId;

    // Stale/wrong requestId on the new worker is ignored
    secondWorker.emitMessage({
      type: 'ANALYZE_IMAGE_RESULT',
      requestId: 999999,
      fftMagnitude: new Float32Array(16),
      width: 4,
      height: 4,
      channel: 'red',
      radialProfile: {
        frequencies: new Float32Array(4),
        magnitudes: new Float32Array(4),
      },
      noiseResidual: null,
    });

    // Matching requestId resolves cleanly
    secondWorker.emitMessage({
      type: 'ANALYZE_IMAGE_RESULT',
      requestId: secondReqId,
      fftMagnitude: new Float32Array(16).fill(42),
      width: 4,
      height: 4,
      channel: 'luminance',
      radialProfile: {
        frequencies: new Float32Array([0.25, 0.75]),
        magnitudes: new Float32Array([10, 5]),
      },
      noiseResidual: null,
    });

    const result = await secondPromise;
    expect(result.channel).toBe('luminance');
    expect(result.fftMagnitude[0]).toBe(42);
    expect(result.noiseResidual).toBeNull();
    client.dispose();
  });

  it('rejects with DspCancelledError when AbortSignal is aborted', async () => {
    const { factory, created } = createMockWorkerFactory();
    const client = new DspWorkerClient(factory);
    const src = makeSolidRgb(4, 4, 10, 20, 30);
    const controller = new AbortController();

    const promise = client.runHumanizer(
      src,
      {
        cropRatio: 'Original',
        perspectiveTilt: 0,
        microRescale: 0,
        flip: true,
        chromaticAberration: 0,
        vignetting: 0,
        bayerCfa: false,
        isoGrain: 0,
      },
      { signal: controller.signal },
    );

    controller.abort();

    try {
      await promise;
      expect.unreachable('Expected promise to reject on abort');
    } catch (err) {
      expect(isDspCancelledError(err)).toBe(true);
    }
    expect(created[0].terminated).toBe(true);
    expect(client.pendingCount).toBe(0);
  });
});
