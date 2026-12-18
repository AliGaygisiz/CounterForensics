import type {
  AiSignatureProfile,
  CameraModelProfile,
  CropRatioMode,
  FakerParams,
  HumanizerParams,
} from '../engine/types.ts';
import type { PresetChipOption } from '../components/ui/PresetChips.tsx';
import type { SelectOption } from '../components/ui/FormControls.tsx';

export const CROP_RATIO_OPTIONS: readonly SelectOption<CropRatioMode>[] = [
  { value: 'Original', label: 'Original' },
  { value: '1:1 (Square)', label: '1:1 (Square)' },
  { value: '4:5 (Portrait)', label: '4:5 (Portrait)' },
  { value: '16:9 (Landscape)', label: '16:9 (Landscape)' },
  { value: '9:16 (Story)', label: '9:16 (Story)' },
];

export const CAMERA_MODEL_OPTIONS: readonly SelectOption<CameraModelProfile>[] = [
  { value: 'None', label: 'None' },
  { value: 'iPhone 15 Pro', label: 'iPhone 15 Pro' },
  { value: 'Sony A7III', label: 'Sony A7III' },
];

export const AI_SIGNATURE_OPTIONS: readonly SelectOption<AiSignatureProfile>[] = [
  { value: 'None', label: 'None' },
  { value: 'Google Tag', label: 'Google Tag' },
  { value: 'ChatGPT Tag', label: 'ChatGPT Tag' },
  { value: 'Midjourney Tag', label: 'Midjourney Tag' },
  { value: 'Stable Diffusion', label: 'Stable Diffusion' },
];

export const DEFAULT_HUMANIZER_PARAMS: HumanizerParams = {
  cropRatio: 'Original',
  perspectiveTilt: 0.0,
  microRescale: 0.2,
  flip: false,
  chromaticAberration: 0.15,
  vignetting: 0.1,
  bayerCfa: false,
  isoGrain: 0.15,
  jpegQuality: 90,
  cameraModel: 'None',
  injectGps: false,
  latitude: 40.7128,
  longitude: -74.006,
};

export type HumanizerPresetId =
  | 'subtle-mobile'
  | 'social-reshare'
  | 'heavy-film'
  | 'reset';

export const HUMANIZER_PRESET_CHIPS: readonly PresetChipOption<HumanizerPresetId>[] = [
  { id: 'subtle-mobile', label: 'Subtle Mobile' },
  { id: 'social-reshare', label: 'Social Re-share' },
  { id: 'heavy-film', label: 'Heavy Film' },
  { id: 'reset', label: 'Reset' },
];

export const HUMANIZER_PRESETS: Record<HumanizerPresetId, HumanizerParams> = {
  'subtle-mobile': {
    ...DEFAULT_HUMANIZER_PARAMS,
    cropRatio: 'Original',
    perspectiveTilt: 0.0,
    microRescale: 0.22,
    flip: false,
    chromaticAberration: 0.1,
    vignetting: 0.08,
    bayerCfa: true,
    isoGrain: 0.14,
    jpegQuality: 90,
    cameraModel: 'iPhone 15 Pro',
    injectGps: false,
  },
  'social-reshare': {
    ...DEFAULT_HUMANIZER_PARAMS,
    cropRatio: '4:5 (Portrait)',
    perspectiveTilt: 0.0,
    microRescale: 0.3,
    flip: false,
    chromaticAberration: 0.05,
    vignetting: 0.05,
    bayerCfa: false,
    isoGrain: 0.12,
    jpegQuality: 82,
    cameraModel: 'None',
    injectGps: false,
  },
  'heavy-film': {
    ...DEFAULT_HUMANIZER_PARAMS,
    cropRatio: 'Original',
    perspectiveTilt: 0.12,
    microRescale: 0.35,
    flip: false,
    chromaticAberration: 0.45,
    vignetting: 0.5,
    bayerCfa: true,
    isoGrain: 0.65,
    jpegQuality: 92,
    cameraModel: 'Sony A7III',
    injectGps: false,
  },
  reset: {
    ...DEFAULT_HUMANIZER_PARAMS,
  },
};

export const DEFAULT_FAKER_PARAMS: FakerParams = {
  cropRatio: 'Original',
  spectralGrid: 0.5,
  plasticity: 0.25,
  unsharpMask: 0.35,
  chromaBlur: 0.35,
  modelSignature: 'None',
  prompt: 'A futuristic cyberpunk city...',
  addGeminiWatermark: true,
};

export type FakerPresetId =
  | 'google-imagen'
  | 'midjourney-png'
  | 'stable-diffusion'
  | 'heavy-gan-grid';

export const FAKER_PRESET_CHIPS: readonly PresetChipOption<FakerPresetId>[] = [
  { id: 'google-imagen', label: 'Google Imagen' },
  { id: 'midjourney-png', label: 'Midjourney PNG' },
  { id: 'stable-diffusion', label: 'Stable Diffusion' },
  { id: 'heavy-gan-grid', label: 'Heavy GAN Grid' },
];

export const FAKER_PRESETS: Record<FakerPresetId, Partial<FakerParams>> = {
  'google-imagen': {
    cropRatio: 'Original',
    spectralGrid: 0.4,
    plasticity: 0.28,
    unsharpMask: 0.35,
    chromaBlur: 0.3,
    modelSignature: 'Google Tag',
    addGeminiWatermark: true,
  },
  'midjourney-png': {
    cropRatio: 'Original',
    spectralGrid: 0.5,
    plasticity: 0.22,
    unsharpMask: 0.5,
    chromaBlur: 0.45,
    modelSignature: 'Midjourney Tag',
    addGeminiWatermark: false,
  },
  'stable-diffusion': {
    cropRatio: 'Original',
    spectralGrid: 0.6,
    plasticity: 0.3,
    unsharpMask: 0.3,
    chromaBlur: 0.35,
    modelSignature: 'Stable Diffusion',
    addGeminiWatermark: false,
  },
  'heavy-gan-grid': {
    cropRatio: 'Original',
    spectralGrid: 0.85,
    plasticity: 0.4,
    unsharpMask: 0.65,
    chromaBlur: 0.5,
    modelSignature: 'ChatGPT Tag',
    addGeminiWatermark: false,
  },
};
