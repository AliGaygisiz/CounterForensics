import { describe, expect, it, vi } from 'vitest';
import {
  ImageSessionController,
  buildPerformanceWarning,
  type ImageSessionDeps,
  type ProcessedResult,
  type SessionDspClient,
} from '../ImageSessionContext.tsx';
import { SAMPLE_ASSETS } from '../../data/samples.ts';
import type { AnalyzeImageResult } from '../../worker/protocol.ts';
import type { FftChannel, RgbImage } from '../../engine/types.ts';
import type { MetadataEntry } from '../../engine/metadataReader.ts';
import type { C2paDetectionResult } from '../../engine/c2paDetector.ts';

function makeFakeRgb(width: number, height: number, fill = 128): RgbImage {
  const data = new Uint8ClampedArray(width * height * 3);
  data.fill(fill);
  return { data, width, height };
}

function makeFakeAnalysis(
  width: number,
  height: number,
  channel: FftChannel,
  includeNoiseResidual: boolean,
): AnalyzeImageResult {
  return {
    fftMagnitude: new Float32Array(width * height).fill(channel === 'red' ? 9 : 3),
    width,
    height,
    channel,
    radialProfile: {
      frequencies: new Float32Array([0.1, 0.5, 1.0]),
      magnitudes: new Float32Array([10, 5, 1]),
    },
    noiseResidual: includeNoiseResidual ? makeFakeRgb(width, height, 42) : null,
  };
}

function flushMicrotasks(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

interface HarnessOptions {
  decodeWidth?: number;
  decodeHeight?: number;
  originalWidth?: number;
  originalHeight?: number;
  metadata?: MetadataEntry[];
  c2pa?: C2paDetectionResult;
}

function createHarness(options: HarnessOptions = {}) {
  let urlCounter = 0;
  let idCounter = 0;
  const createdUrls: string[] = [];
  const revokedUrls: string[] = [];

  const analyzeImage = vi.fn<SessionDspClient['analyzeImage']>(
    async (rgb, channel = 'green', opts) =>
      makeFakeAnalysis(rgb.width, rgb.height, channel, opts?.includeNoiseResidual ?? true),
  );
  const cancel = vi.fn<SessionDspClient['cancel']>();

  const decodeImageToRgb = vi.fn<ImageSessionDeps['decodeImageToRgb']>(
    async (_bytes, maxDim) => {
      const origW = options.originalWidth ?? 16;
      const origH = options.originalHeight ?? 12;
      let width = options.decodeWidth ?? origW;
      let height = options.decodeHeight ?? origH;
      if (typeof maxDim === 'number' && Math.max(origW, origH) > maxDim) {
        const scale = maxDim / Math.max(origW, origH);
        width = Math.round(origW * scale);
        height = Math.round(origH * scale);
      }
      return {
        ...makeFakeRgb(width, height, 100),
        originalWidth: origW,
        originalHeight: origH,
      };
    },
  );

  const extractMetadata = vi.fn<ImageSessionDeps['extractMetadata']>(async () =>
    options.metadata ?? [{ group: 'EXIF', tag: 'Make', value: 'TestCam' }],
  );

  const detectC2pa = vi.fn<ImageSessionDeps['detectC2pa']>(() =>
    options.c2pa ?? { detected: false, container: null, markers: [] },
  );

  const computeElaImageData = vi.fn<ImageSessionDeps['computeElaImageData']>(
    async (rgb) =>
      ({
        width: rgb.width,
        height: rgb.height,
        data: new Uint8ClampedArray(rgb.width * rgb.height * 4),
      }) as ImageData,
  );

  const rgbToImageData = vi.fn<ImageSessionDeps['rgbToImageData']>(
    (rgb) =>
      ({
        width: rgb.width,
        height: rgb.height,
        data: new Uint8ClampedArray(rgb.width * rgb.height * 4),
      }) as ImageData,
  );

  const encodeImageDataToBlob = vi.fn<ImageSessionDeps['encodeImageDataToBlob']>(
    async () => new Blob([new Uint8Array([1, 2, 3])], { type: 'image/png' }),
  );

  const createObjectUrl = vi.fn<ImageSessionDeps['createObjectUrl']>(() => {
    const url = `blob:test/${++urlCounter}`;
    createdUrls.push(url);
    return url;
  });

  const revokeObjectUrl = vi.fn<ImageSessionDeps['revokeObjectUrl']>((url) => {
    revokedUrls.push(url);
  });

  const fetchSampleBytes = vi.fn<ImageSessionDeps['fetchSampleBytes']>(async () =>
    new Uint8Array([9, 8, 7, 6]).buffer,
  );

  const controller = new ImageSessionController({
    dspClient: { analyzeImage, cancel },
    decodeImageToRgb,
    extractMetadata,
    detectC2pa,
    computeElaImageData,
    rgbToImageData,
    encodeImageDataToBlob,
    createObjectUrl,
    revokeObjectUrl,
    fetchSampleBytes,
    createId: () => `session-${++idCounter}`,
  });

  return {
    controller,
    createdUrls,
    revokedUrls,
    mocks: {
      analyzeImage,
      cancel,
      decodeImageToRgb,
      extractMetadata,
      detectC2pa,
      computeElaImageData,
      rgbToImageData,
      encodeImageDataToBlob,
      createObjectUrl,
      revokeObjectUrl,
      fetchSampleBytes,
    },
  };
}

describe('ImageSessionController', () => {
  it('starts with an empty session and original processing resolution', () => {
    const { controller } = createHarness();
    const snap = controller.getSnapshot();
    expect(snap.session).toBeNull();
    expect(snap.processingResolution).toBe('original');
    expect(snap.isLoading).toBe(false);
    expect(snap.isAnalyzing).toBe(false);
    expect(snap.error).toBeNull();
  });

  it('atomically resets state and revokes all ObjectURLs across upload -> sample -> round-trip blob', async () => {
    const { controller, revokedUrls, mocks } = createHarness();

    // 1. Load uploaded file
    const uploadFile = new File([new Uint8Array([1, 2, 3, 4])], 'upload.jpg', {
      type: 'image/jpeg',
    });
    const session1 = await controller.loadUploadedFile(uploadFile);
    await flushMicrotasks();

    const s1After = controller.getSnapshot().session!;
    expect(s1After.id).toBe(session1.id);
    expect(s1After.sourceKind).toBe('upload');
    expect(s1After.filename).toBe('upload.jpg');
    expect(s1After.metadata).toEqual([{ group: 'EXIF', tag: 'Make', value: 'TestCam' }]);
    expect(s1After.fftMagnitude).not.toBeNull();
    expect(s1After.noiseResidualUrl).toBeTruthy();
    expect(s1After.elaUrl).toBeTruthy();

    // Attach a processed result so we verify its URL is revoked on session switch too.
    const processed1: ProcessedResult = {
      mode: 'humanized',
      blob: new Blob([new Uint8Array([5])], { type: 'image/jpeg' }),
      objectUrl: 'blob:test/processed-1',
      filename: 'upload_humanized.jpg',
      mimeType: 'image/jpeg',
      width: 16,
      height: 12,
      rgbData: new Uint8ClampedArray(16 * 12 * 3),
      fftMagnitude: new Float32Array(16 * 12),
      radialProfile: {
        frequencies: new Float32Array([0.5]),
        magnitudes: new Float32Array([2]),
      },
    };
    controller.setProcessedResult(processed1);

    const s1Urls = [
      s1After.previewUrl,
      s1After.noiseResidualUrl!,
      s1After.elaUrl!,
      processed1.objectUrl,
    ];

    // 2. Switch to sample image (defer metadata/analysis briefly to inspect cleared initial snapshot)
    let resolveSampleMeta!: (entries: MetadataEntry[]) => void;
    let resolveSampleAnalyze!: (result: AnalyzeImageResult) => void;
    let resolveSampleEla!: (data: ImageData) => void;
    mocks.extractMetadata.mockImplementationOnce(
      () => new Promise((resolve) => { resolveSampleMeta = resolve; }),
    );
    mocks.analyzeImage.mockImplementationOnce(
      () => new Promise((resolve) => { resolveSampleAnalyze = resolve; }),
    );
    mocks.computeElaImageData.mockImplementationOnce(
      () => new Promise((resolve) => { resolveSampleEla = resolve; }),
    );
    mocks.detectC2pa.mockReturnValueOnce({
      detected: true,
      container: 'jpeg-app11',
      markers: ['jumb', 'c2pa'],
    });

    const sample = SAMPLE_ASSETS[0];
    await controller.loadSample(sample);

    // Immediately after decode (before async analysis finishes), derived caches MUST be cleared.
    const s2Immediate = controller.getSnapshot().session!;
    expect(s2Immediate.id).not.toBe(session1.id);
    expect(s2Immediate.sourceKind).toBe('sample');
    expect(s2Immediate.filename).toBe(sample.filename);
    expect(s2Immediate.metadata).toBeNull();
    expect(s2Immediate.c2pa).toBeNull();
    expect(s2Immediate.fftMagnitude).toBeNull();
    expect(s2Immediate.radialProfile).toBeNull();
    expect(s2Immediate.noiseResidualUrl).toBeNull();
    expect(s2Immediate.elaUrl).toBeNull();
    expect(s2Immediate.processed).toBeNull();

    // All session1 ObjectURLs must have been revoked.
    for (const url of s1Urls) {
      expect(revokedUrls).toContain(url);
    }

    resolveSampleMeta([]);
    resolveSampleAnalyze(makeFakeAnalysis(16, 12, 'green', true));
    resolveSampleEla({
      width: 16,
      height: 12,
      data: new Uint8ClampedArray(16 * 12 * 4),
    } as ImageData);
    await flushMicrotasks();
    const s2After = controller.getSnapshot().session!;
    expect(s2After.metadata).toEqual([]);
    expect(s2After.c2pa?.detected).toBe(true);
    expect(s2After.noiseResidualUrl).toBeTruthy();
    expect(s2After.elaUrl).toBeTruthy();

    const s2Urls = [
      s2After.previewUrl,
      s2After.noiseResidualUrl!,
      s2After.elaUrl!,
    ];

    // 3. Switch to round-trip blob (Inspect in Scanner)
    mocks.extractMetadata.mockResolvedValueOnce([
      { group: 'PNG', tag: 'Software', value: 'Midjourney v7' },
    ]);
    const rtBlob = new Blob([new Uint8Array([10, 20, 30])], { type: 'image/png' });
    await controller.loadFromBlob(rtBlob, 'bird_faked.png');

    for (const url of s2Urls) {
      expect(revokedUrls).toContain(url);
    }

    await flushMicrotasks();
    const s3After = controller.getSnapshot().session!;
    expect(s3After.sourceKind).toBe('roundtrip');
    expect(s3After.filename).toBe('bird_faked.png');
    expect(s3After.mimeType).toBe('image/png');
    expect(s3After.metadata).toEqual([
      { group: 'PNG', tag: 'Software', value: 'Midjourney v7' },
    ]);
    expect(s3After.processed).toBeNull();
    // Each load cancels any prior in-flight worker job.
    expect(mocks.cancel).toHaveBeenCalledTimes(3);
  });

  it('emits a non-blocking performance warning above 2048px and clears it on demand', async () => {
    expect(buildPerformanceWarning(2048, 2048, 'original')).toBeNull();
    const highResMsg = buildPerformanceWarning(3000, 2000, 'original');
    expect(highResMsg).toContain('2D FFT/IFFT');
    expect(highResMsg).toContain('memory');

    const { controller } = createHarness({
      originalWidth: 3000,
      originalHeight: 2000,
    });
    const file = new File([new Uint8Array([1, 2])], 'huge.jpg', {
      type: 'image/jpeg',
    });
    await controller.loadUploadedFile(file);
    await flushMicrotasks();

    expect(controller.getSnapshot().session?.performanceWarning).toContain('3000×2000');

    controller.clearPerformanceWarning();
    expect(controller.getSnapshot().session?.performanceWarning).toBeNull();
  });

  it('re-decodes from originalBytes when processing resolution changes', async () => {
    const { controller, mocks } = createHarness({
      originalWidth: 4000,
      originalHeight: 2000,
    });
    const file = new File([new Uint8Array([1, 2, 3])], 'wide.jpg', {
      type: 'image/jpeg',
    });
    await controller.loadUploadedFile(file);
    await flushMicrotasks();

    const sOrig = controller.getSnapshot().session!;
    expect(sOrig.width).toBe(4000);
    expect(sOrig.height).toBe(2000);
    expect(mocks.decodeImageToRgb).toHaveBeenLastCalledWith(
      expect.any(ArrayBuffer),
      undefined,
    );

    await controller.setProcessingResolution(1024);
    await flushMicrotasks();

    const s1024 = controller.getSnapshot().session!;
    expect(s1024.processingResolution).toBe(1024);
    expect(s1024.width).toBe(1024);
    expect(s1024.height).toBe(512);
    expect(s1024.originalBytes).toBe(sOrig.originalBytes);
    expect(mocks.decodeImageToRgb).toHaveBeenLastCalledWith(
      sOrig.originalBytes,
      1024,
    );
  });

  it('recomputes only FFT and radial profile when switching FFT channel', async () => {
    const { controller, mocks } = createHarness();
    await controller.loadSample(SAMPLE_ASSETS[1]);
    await flushMicrotasks();

    const before = controller.getSnapshot().session!;
    mocks.analyzeImage.mockClear();

    await controller.setFftChannel('red');

    expect(mocks.analyzeImage).toHaveBeenCalledTimes(1);
    expect(mocks.analyzeImage).toHaveBeenCalledWith(
      { data: before.rgbData, width: before.width, height: before.height },
      'red',
      expect.objectContaining({ includeNoiseResidual: false }),
    );

    const after = controller.getSnapshot().session!;
    expect(after.fftChannel).toBe('red');
    expect(after.fftMagnitude?.[0]).toBe(9);
    // Existing metadata & ELA remain intact on channel switches.
    expect(after.metadata).toEqual(before.metadata);
    expect(after.elaUrl).toBe(before.elaUrl);
    expect(after.noiseResidualUrl).toBe(before.noiseResidualUrl);
  });

  it('revokes superseded processed objectUrl and cleans up on dispose', async () => {
    const { controller, revokedUrls, mocks } = createHarness();
    await controller.loadSample(SAMPLE_ASSETS[2]);
    await flushMicrotasks();

    controller.setProcessedResult({
      mode: 'faked',
      blob: new Blob([new Uint8Array([1])], { type: 'image/png' }),
      objectUrl: 'blob:test/proc-a',
      filename: 'a.png',
      mimeType: 'image/png',
      width: 16,
      height: 12,
      rgbData: new Uint8ClampedArray(16 * 12 * 3),
      fftMagnitude: new Float32Array(16 * 12),
      radialProfile: { frequencies: new Float32Array(), magnitudes: new Float32Array() },
    });

    controller.setProcessedResult({
      mode: 'faked',
      blob: new Blob([new Uint8Array([2])], { type: 'image/png' }),
      objectUrl: 'blob:test/proc-b',
      filename: 'b.png',
      mimeType: 'image/png',
      width: 16,
      height: 12,
      rgbData: new Uint8ClampedArray(16 * 12 * 3),
      fftMagnitude: new Float32Array(16 * 12),
      radialProfile: { frequencies: new Float32Array(), magnitudes: new Float32Array() },
    });

    expect(revokedUrls).toContain('blob:test/proc-a');

    const active = controller.getSnapshot().session!;
    const activeUrls = [
      active.previewUrl,
      active.noiseResidualUrl!,
      active.elaUrl!,
      'blob:test/proc-b',
    ];

    controller.dispose();
    expect(controller.getSnapshot().session).toBeNull();
    expect(mocks.cancel).toHaveBeenCalled();
    for (const url of activeUrls) {
      expect(revokedUrls).toContain(url);
    }
  });
});
