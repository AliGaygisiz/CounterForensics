/**
 * Tightly packed RGB image buffer (3 bytes per pixel: R, G, B).
 * All DSP kernels treat input buffers as immutable.
 */
export interface RgbImage {
  /** Tightly packed RGB bytes of length `width * height * 3`. */
  data: Uint8ClampedArray;
  width: number;
  height: number;
}

/**
 * 2D complex-valued matrix in row-major order (`y * width + x`).
 */
export interface Complex2D {
  re: Float64Array;
  im: Float64Array;
  width: number;
  height: number;
}

export type FftChannel = 'green' | 'luminance' | 'red' | 'blue';

export type ProcessingResolution = 'original' | 2048 | 1024;

export interface RadialProfile {
  /** Normalized spatial frequencies in [0, 1]. */
  frequencies: Float32Array;
  /** Mean log-magnitude (dB) at each concentric radial bin. */
  magnitudes: Float32Array;
}

export interface DownsampledSpectrum {
  /** Row-major 2D downsampled magnitude values of length `width * height`. */
  data: Float32Array;
  width: number;
  height: number;
}

export type CropRatioMode =
  | 'Original'
  | '1:1 (Square)'
  | '4:5 (Portrait)'
  | '16:9 (Landscape)'
  | '9:16 (Story)';

export type CameraModelProfile = 'None' | 'iPhone 15 Pro' | 'Sony A7III';

export type AiSignatureProfile =
  | 'None'
  | 'Google Tag'
  | 'ChatGPT Tag'
  | 'Midjourney Tag'
  | 'Stable Diffusion';

export interface HumanizerParams {
  cropRatio: CropRatioMode;
  perspectiveTilt: number;
  microRescale: number;
  flip: boolean;
  chromaticAberration: number;
  vignetting: number;
  bayerCfa: boolean;
  isoGrain: number;
  jpegQuality: number;
  cameraModel: CameraModelProfile;
  injectGps: boolean;
  latitude: number;
  longitude: number;
}

export interface FakerParams {
  cropRatio: CropRatioMode;
  spectralGrid: number;
  plasticity: number;
  unsharpMask: number;
  chromaBlur: number;
  modelSignature: AiSignatureProfile;
  prompt: string;
  addGeminiWatermark: boolean;
}

/** Injectable uniform [0, 1) PRNG for deterministic DSP testing. */
export type RngFunction = () => number;
