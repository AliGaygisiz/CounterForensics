import type { FftChannel, RgbImage } from '../engine/types.ts';
import {
  cloneUint8ClampedForTransfer,
  collectTransferableBuffers,
  type AnalyzeImageResult,
  type DspWorkerRequest,
  type DspWorkerResponse,
  type FakerPixelParams,
  type HumanizerPixelParams,
  type WatermarkTransferPayload,
} from './protocol.ts';

export class DspCancelledError extends Error {
  constructor(message = 'DSP worker job was cancelled.') {
    super(message);
    this.name = 'DspCancelledError';
  }
}

export function isDspCancelledError(error: unknown): error is DspCancelledError {
  return error instanceof DspCancelledError;
}

export interface DspWorkerLike {
  onmessage: ((event: MessageEvent<DspWorkerResponse>) => void) | null;
  onerror: ((event: ErrorEvent) => void) | null;
  postMessage(message: DspWorkerRequest, transfer?: Transferable[]): void;
  terminate(): void;
}

export type DspWorkerFactory = () => DspWorkerLike;

export interface AnalyzeImageOptions {
  includeNoiseResidual?: boolean;
  noiseResidualGain?: number;
  noiseResidualGrayscale?: boolean;
  signal?: AbortSignal;
}

export interface DspRequestOptions {
  signal?: AbortSignal;
}

interface PendingRequest {
  expectedType: DspWorkerResponse['type'];
  resolve: (value: never) => void;
  reject: (reason?: unknown) => void;
  cleanupAbort?: () => void;
}

function createDefaultDspWorker(): DspWorkerLike {
  return new Worker(new URL('./dsp.worker.ts', import.meta.url), {
    type: 'module',
  });
}

/**
 * Typed async client for the dedicated DSP Web Worker (`dsp.worker.ts`).
 *
 * Guarantees:
 * - Always clones caller `TypedArray` buffers before transferring them to the worker,
 *   preventing detached-`ArrayBuffer` race conditions in React state.
 * - Guards every response with monotonic `requestId` + active-worker identity checks
 *   so stale or superseded messages are silently ignored.
 * - Supports immediate `cancel()` / `AbortSignal` / `dispose()` termination to abort
 *   CPU-heavy synchronous FFT/bilateral jobs and promptly release worker memory.
 */
export class DspWorkerClient {
  private readonly workerFactory: DspWorkerFactory;
  private worker: DspWorkerLike | null = null;
  private nextRequestId = 1;
  private readonly pending = new Map<number, PendingRequest>();

  constructor(workerFactory: DspWorkerFactory = createDefaultDspWorker) {
    this.workerFactory = workerFactory;
  }

  /** Number of currently in-flight worker requests. */
  get pendingCount(): number {
    return this.pending.size;
  }

  private ensureWorker(): DspWorkerLike {
    if (this.worker) {
      return this.worker;
    }

    const worker = this.workerFactory();
    worker.onmessage = (event: MessageEvent<DspWorkerResponse>) => {
      // Staleness guard: ignore messages from any previously terminated worker instance.
      if (this.worker !== worker) {
        return;
      }
      this.handleWorkerMessage(event.data);
    };

    worker.onerror = (event: ErrorEvent) => {
      if (this.worker !== worker) {
        return;
      }
      const message = event.message || 'Unhandled error inside DSP Web Worker.';
      this.terminateAndRejectAll(new Error(message));
    };

    this.worker = worker;
    return worker;
  }

  private handleWorkerMessage(response: DspWorkerResponse): void {
    const entry = this.pending.get(response.requestId);
    if (!entry) {
      // Request was already cancelled or superseded — discard stale response.
      return;
    }

    this.pending.delete(response.requestId);
    entry.cleanupAbort?.();

    if (response.type === 'ERROR') {
      entry.reject(new Error(response.message));
      return;
    }

    if (response.type !== entry.expectedType) {
      entry.reject(
        new Error(
          `DSP worker protocol mismatch: expected "${entry.expectedType}", received "${response.type}".`,
        ),
      );
      return;
    }

    entry.resolve(response as never);
  }

  private terminateAndRejectAll(error: Error): void {
    const activeWorker = this.worker;
    this.worker = null;

    if (activeWorker) {
      activeWorker.onmessage = null;
      activeWorker.onerror = null;
      activeWorker.terminate();
    }

    if (this.pending.size === 0) {
      return;
    }

    const entries = Array.from(this.pending.values());
    this.pending.clear();
    for (const entry of entries) {
      entry.cleanupAbort?.();
      entry.reject(error);
    }
  }

  private dispatch<TResponse extends DspWorkerResponse>(
    expectedType: TResponse['type'],
    buildRequest: (requestId: number) => {
      request: DspWorkerRequest;
      transfer: Transferable[];
    },
    signal?: AbortSignal,
  ): Promise<TResponse> {
    if (signal?.aborted) {
      return Promise.reject(new DspCancelledError('DSP worker request aborted before start.'));
    }

    const requestId = this.nextRequestId++;
    const worker = this.ensureWorker();
    const { request, transfer } = buildRequest(requestId);

    return new Promise<TResponse>((resolve, reject) => {
      let cleanupAbort: (() => void) | undefined;

      if (signal) {
        const onAbort = () => {
          const entry = this.pending.get(requestId);
          if (!entry) {
            return;
          }
          this.pending.delete(requestId);
          entry.cleanupAbort?.();
          entry.reject(new DspCancelledError('DSP worker request aborted.'));

          // If no other requests remain, terminate the busy worker immediately to free CPU/RAM.
          if (this.pending.size === 0) {
            this.terminateAndRejectAll(new DspCancelledError('DSP worker request aborted.'));
          }
        };
        signal.addEventListener('abort', onAbort, { once: true });
        cleanupAbort = () => signal.removeEventListener('abort', onAbort);
      }

      this.pending.set(requestId, {
        expectedType,
        resolve: resolve as (value: never) => void,
        reject,
        cleanupAbort,
      });

      try {
        worker.postMessage(request, transfer);
      } catch (error) {
        const entry = this.pending.get(requestId);
        if (entry) {
          this.pending.delete(requestId);
          entry.cleanupAbort?.();
        }
        reject(error);
      }
    });
  }

  /**
   * Computes 2D FFT magnitude spectrum, 1D azimuthal radial profile, and optional
   * 3x3 median Noise Residual map in the Web Worker.
   *
   * Transfers a fresh copy of `rgb.data` so the caller's buffer is never detached.
   */
  async analyzeImage(
    rgb: RgbImage,
    channel: FftChannel = 'green',
    options: AnalyzeImageOptions = {},
  ): Promise<AnalyzeImageResult> {
    const response = await this.dispatch(
      'ANALYZE_IMAGE_RESULT',
      (requestId) => {
        const rgbCopy = cloneUint8ClampedForTransfer(rgb.data);
        const request: DspWorkerRequest = {
          type: 'ANALYZE_IMAGE',
          requestId,
          rgbData: rgbCopy,
          width: rgb.width,
          height: rgb.height,
          channel,
          includeNoiseResidual: options.includeNoiseResidual ?? true,
          noiseResidualGain: options.noiseResidualGain,
          noiseResidualGrayscale: options.noiseResidualGrayscale,
        };
        return {
          request,
          transfer: collectTransferableBuffers(rgbCopy),
        };
      },
      options.signal,
    );

    return {
      fftMagnitude: response.fftMagnitude,
      width: response.width,
      height: response.height,
      channel: response.channel,
      radialProfile: response.radialProfile,
      noiseResidual: response.noiseResidual,
    };
  }

  /**
   * Executes the 8-step Humanizer pixel pipeline in the Web Worker.
   * Transfers a fresh copy of `rgb.data` so the caller's buffer is never detached.
   */
  async runHumanizer(
    rgb: RgbImage,
    params: HumanizerPixelParams,
    options: DspRequestOptions = {},
  ): Promise<RgbImage> {
    const response = await this.dispatch(
      'RUN_HUMANIZER_RESULT',
      (requestId) => {
        const rgbCopy = cloneUint8ClampedForTransfer(rgb.data);
        const request: DspWorkerRequest = {
          type: 'RUN_HUMANIZER',
          requestId,
          rgbData: rgbCopy,
          width: rgb.width,
          height: rgb.height,
          params,
        };
        return {
          request,
          transfer: collectTransferableBuffers(rgbCopy),
        };
      },
      options.signal,
    );

    return response.rgb;
  }

  /**
   * Executes the 5-step Faker pixel pipeline + optional Gemini watermark blend in the Web Worker.
   * Transfers fresh copies of `rgb.data` and `watermark.mask` so caller buffers are never detached.
   */
  async runFaker(
    rgb: RgbImage,
    params: FakerPixelParams,
    watermark?: WatermarkTransferPayload | null,
    options: DspRequestOptions = {},
  ): Promise<RgbImage> {
    const response = await this.dispatch(
      'RUN_FAKER_RESULT',
      (requestId) => {
        const rgbCopy = cloneUint8ClampedForTransfer(rgb.data);
        const watermarkCopy: WatermarkTransferPayload | null =
          watermark && watermark.mask.length > 0
            ? {
                mask: cloneUint8ClampedForTransfer(watermark.mask),
                logoSize: watermark.logoSize,
                padding: watermark.padding,
              }
            : null;

        const request: DspWorkerRequest = {
          type: 'RUN_FAKER',
          requestId,
          rgbData: rgbCopy,
          width: rgb.width,
          height: rgb.height,
          params,
          watermark: watermarkCopy,
        };

        return {
          request,
          transfer: collectTransferableBuffers(rgbCopy, watermarkCopy?.mask),
        };
      },
      options.signal,
    );

    return response.rgb;
  }

  /**
   * Cancels all in-flight worker jobs, rejects pending promises with `DspCancelledError`,
   * and terminates the worker if a job was running so CPU & ArrayBuffer memory are freed immediately.
   * The worker will be lazily re-spawned on the next request.
   */
  cancel(reason = 'DSP worker job was cancelled.'): void {
    if (this.pending.size === 0) {
      return;
    }
    this.terminateAndRejectAll(new DspCancelledError(reason));
  }

  /**
   * Cancels any in-flight jobs and unconditionally terminates the underlying Web Worker.
   */
  dispose(): void {
    this.terminateAndRejectAll(new DspCancelledError('DSP worker client disposed.'));
  }
}

/** Shared default DSP worker client for application pages and session state. */
export const dspClient = new DspWorkerClient();
