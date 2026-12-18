import type {
  FakerParams,
  FftChannel,
  HumanizerParams,
  RadialProfile,
  RgbImage,
} from '../engine/types.ts';

export type HumanizerPixelParams = Pick<
  HumanizerParams,
  | 'cropRatio'
  | 'perspectiveTilt'
  | 'microRescale'
  | 'flip'
  | 'chromaticAberration'
  | 'vignetting'
  | 'bayerCfa'
  | 'isoGrain'
>;

export type FakerPixelParams = Pick<
  FakerParams,
  | 'cropRatio'
  | 'spectralGrid'
  | 'plasticity'
  | 'unsharpMask'
  | 'chromaBlur'
  | 'addGeminiWatermark'
>;

export interface WatermarkTransferPayload {
  /** Tightly packed RGBA mask of length `logoSize * logoSize * 4`. */
  mask: Uint8ClampedArray;
  logoSize: number;
  padding: number;
}

export interface AnalyzeImageRequest {
  type: 'ANALYZE_IMAGE';
  requestId: number;
  rgbData: Uint8ClampedArray;
  width: number;
  height: number;
  channel: FftChannel;
  /** Defaults to `true`. Set `false` when only recomputing FFT/Radial for a channel switch. */
  includeNoiseResidual?: boolean;
  noiseResidualGain?: number;
  noiseResidualGrayscale?: boolean;
}

export interface RunHumanizerRequest {
  type: 'RUN_HUMANIZER';
  requestId: number;
  rgbData: Uint8ClampedArray;
  width: number;
  height: number;
  params: HumanizerPixelParams;
}

export interface RunFakerRequest {
  type: 'RUN_FAKER';
  requestId: number;
  rgbData: Uint8ClampedArray;
  width: number;
  height: number;
  params: FakerPixelParams;
  watermark?: WatermarkTransferPayload | null;
}

export type DspWorkerRequest =
  | AnalyzeImageRequest
  | RunHumanizerRequest
  | RunFakerRequest;

export interface AnalyzeImageResult {
  fftMagnitude: Float32Array;
  width: number;
  height: number;
  channel: FftChannel;
  radialProfile: RadialProfile;
  noiseResidual: RgbImage | null;
}

export interface AnalyzeImageResponse extends AnalyzeImageResult {
  type: 'ANALYZE_IMAGE_RESULT';
  requestId: number;
}

export interface RunHumanizerResponse {
  type: 'RUN_HUMANIZER_RESULT';
  requestId: number;
  rgb: RgbImage;
}

export interface RunFakerResponse {
  type: 'RUN_FAKER_RESULT';
  requestId: number;
  rgb: RgbImage;
}

export interface DspWorkerErrorResponse {
  type: 'ERROR';
  requestId: number;
  message: string;
}

export type DspWorkerResponse =
  | AnalyzeImageResponse
  | RunHumanizerResponse
  | RunFakerResponse
  | DspWorkerErrorResponse;

/**
 * Collects unique, non-empty `ArrayBuffer` instances from full-backing TypedArray views
 * so `postMessage(..., transfer)` never throws `DataCloneError` on duplicate buffers
 * or accidentally transfers a larger parent buffer of a sub-view.
 */
export function collectTransferableBuffers(
  ...views: Array<ArrayBufferView | null | undefined>
): Transferable[] {
  const unique = new Set<ArrayBuffer>();
  for (const view of views) {
    if (!view) continue;
    const { buffer, byteOffset, byteLength } = view;
    if (
      buffer instanceof ArrayBuffer &&
      byteLength > 0 &&
      byteOffset === 0 &&
      byteLength === buffer.byteLength
    ) {
      unique.add(buffer);
    }
  }
  return Array.from(unique);
}

/**
 * Returns a fresh, tightly sized `Uint8ClampedArray` backed by its own `ArrayBuffer`
 * so transferring it to/from a Web Worker never detaches the caller's source buffer.
 */
export function cloneUint8ClampedForTransfer(
  view: Uint8ClampedArray,
): Uint8ClampedArray {
  const copy = new Uint8ClampedArray(view.length);
  copy.set(view);
  return copy;
}
