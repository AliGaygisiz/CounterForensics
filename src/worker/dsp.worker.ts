import { computeMagnitudeSpectrum, computeRadialProfile } from '../engine/analyzer.ts';
import {
  applyChromaSmoothing,
  applyHermitianSpectralGrid,
  applyPlasticityBilateral,
  applyUnsharpMask,
} from '../engine/fakerOps.ts';
import { computeNoiseResidual } from '../engine/forensics.ts';
import {
  applyBayerCfaDemosaic,
  applyCrop,
  applyFlip,
  applyLensVignetting,
  applyMicroRescaleGridBreak,
  applyPerspectiveTiltInscribed,
  applyRadialChromaticAberration,
  applySensorIsoGrain,
} from '../engine/humanizerOps.ts';
import type { RgbImage } from '../engine/types.ts';
import { applyGeminiWatermark } from '../utils/watermark.ts';
import {
  collectTransferableBuffers,
  type AnalyzeImageRequest,
  type DspWorkerRequest,
  type DspWorkerResponse,
  type RunFakerRequest,
  type RunHumanizerRequest,
} from './protocol.ts';

interface DedicatedWorkerScopeLike {
  onmessage: ((event: MessageEvent<DspWorkerRequest>) => void) | null;
  postMessage(message: DspWorkerResponse, transfer: Transferable[]): void;
}

const workerScope = self as unknown as DedicatedWorkerScopeLike;

function handleAnalyzeImage(req: AnalyzeImageRequest): void {
  const rgb: RgbImage = {
    data: req.rgbData,
    width: req.width,
    height: req.height,
  };

  const fftMagnitude = computeMagnitudeSpectrum(rgb, req.channel);
  const radialProfile = computeRadialProfile(fftMagnitude, req.width, req.height);
  const noiseResidual =
    req.includeNoiseResidual !== false
      ? computeNoiseResidual(
          rgb,
          req.noiseResidualGain ?? 12,
          req.noiseResidualGrayscale ?? false,
        )
      : null;

  const response: DspWorkerResponse = {
    type: 'ANALYZE_IMAGE_RESULT',
    requestId: req.requestId,
    fftMagnitude,
    width: req.width,
    height: req.height,
    channel: req.channel,
    radialProfile,
    noiseResidual,
  };

  const transfer = collectTransferableBuffers(
    fftMagnitude,
    radialProfile.frequencies,
    radialProfile.magnitudes,
    noiseResidual?.data,
  );
  workerScope.postMessage(response, transfer);
}

/**
 * Executes the exact 8-step Humanizer pixel pipeline (`spec.md §3.5`):
 * 1. applyFlip
 * 2. applyCrop
 * 3. applyPerspectiveTiltInscribed
 * 4. applyMicroRescaleGridBreak
 * 5. applyBayerCfaDemosaic
 * 6. applyRadialChromaticAberration
 * 7. applyLensVignetting
 * 8. applySensorIsoGrain
 */
function handleRunHumanizer(req: RunHumanizerRequest): void {
  const { params } = req;
  let current: RgbImage = {
    data: req.rgbData,
    width: req.width,
    height: req.height,
  };

  current = applyFlip(current, params.flip);
  current = applyCrop(current, params.cropRatio);
  current = applyPerspectiveTiltInscribed(current, params.perspectiveTilt);
  current = applyMicroRescaleGridBreak(current, params.microRescale);
  current = applyBayerCfaDemosaic(current, params.bayerCfa);
  current = applyRadialChromaticAberration(current, params.chromaticAberration);
  current = applyLensVignetting(current, params.vignetting);
  current = applySensorIsoGrain(current, params.isoGrain);

  const response: DspWorkerResponse = {
    type: 'RUN_HUMANIZER_RESULT',
    requestId: req.requestId,
    rgb: current,
  };

  const transfer = collectTransferableBuffers(current.data);
  workerScope.postMessage(response, transfer);
}

/**
 * Executes the exact 5-step Faker pixel pipeline + optional Gemini watermark (`spec.md §3.6`):
 * 1. applyCrop
 * 2. applyPlasticityBilateral
 * 3. applyUnsharpMask
 * 4. applyChromaSmoothing
 * 5. applyHermitianSpectralGrid
 * 6. applyGeminiWatermark (when enabled & mask provided)
 */
function handleRunFaker(req: RunFakerRequest): void {
  const { params, watermark } = req;
  let current: RgbImage = {
    data: req.rgbData,
    width: req.width,
    height: req.height,
  };

  current = applyCrop(current, params.cropRatio);
  current = applyPlasticityBilateral(current, params.plasticity);
  current = applyUnsharpMask(current, params.unsharpMask);
  current = applyChromaSmoothing(current, params.chromaBlur);
  current = applyHermitianSpectralGrid(current, params.spectralGrid);

  if (params.addGeminiWatermark && watermark && watermark.mask.length > 0) {
    current = applyGeminiWatermark(
      current,
      watermark.mask,
      watermark.logoSize,
      watermark.padding,
    );
  }

  const response: DspWorkerResponse = {
    type: 'RUN_FAKER_RESULT',
    requestId: req.requestId,
    rgb: current,
  };

  const transfer = collectTransferableBuffers(current.data);
  workerScope.postMessage(response, transfer);
}

workerScope.onmessage = (event: MessageEvent<DspWorkerRequest>) => {
  const request = event.data;
  if (!request) {
    return;
  }

  try {
    switch (request.type) {
      case 'ANALYZE_IMAGE':
        handleAnalyzeImage(request);
        break;
      case 'RUN_HUMANIZER':
        handleRunHumanizer(request);
        break;
      case 'RUN_FAKER':
        handleRunFaker(request);
        break;
      default: {
        const exhaustiveCheck: never = request;
        throw new Error(
          `Unknown DSP worker request: ${String((exhaustiveCheck as { type?: unknown }).type)}`,
        );
      }
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const errorResponse: DspWorkerResponse = {
      type: 'ERROR',
      requestId: request.requestId,
      message,
    };
    workerScope.postMessage(errorResponse, []);
  }
};
