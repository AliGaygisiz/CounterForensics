import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import type { CropRatioMode, FakerParams } from '../engine/types.ts';
import {
  injectJpegMetadata,
  injectPngMetadata,
} from '../engine/metadataWriter.ts';
import {
  useImageSession,
  type ProcessedResult,
} from '../context/ImageSessionContext.tsx';
import { dspClient, isDspCancelledError } from '../worker/dspClient.ts';
import { decodeImageToRgb, encodeRgbToBlob } from '../utils/imageCodec.ts';
import { prepareGeminiWatermark } from '../utils/watermark.ts';
import {
  AI_SIGNATURE_OPTIONS,
  CROP_RATIO_OPTIONS,
  DEFAULT_FAKER_PARAMS,
  FAKER_PRESET_CHIPS,
  FAKER_PRESETS,
  type FakerPresetId,
} from '../data/presets.ts';
import { Accordion } from '../components/ui/Accordion.tsx';
import { EmptyImageGuard } from '../components/ui/EmptyImageGuard.tsx';
import {
  CheckboxField,
  SelectField,
  SliderField,
} from '../components/ui/FormControls.tsx';
import { ImageCompareSlider } from '../components/ui/ImageCompareSlider.tsx';
import { PresetChips } from '../components/ui/PresetChips.tsx';
import {
  SegmentedTabs,
  type TabOption,
} from '../components/ui/SegmentedTabs.tsx';
import { ToastBanner } from '../components/ui/ToastBanner.tsx';
import { SpectralComparisonRow } from '../components/charts/SpectralComparisonRow.tsx';

type PreviewMode = 'result' | 'compare';

function stripExtension(filename: string): string {
  const dot = filename.lastIndexOf('.');
  return dot > 0 ? filename.slice(0, dot) : filename;
}

function triggerDownload(url: string, filename: string): void {
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
}

function estimateCroppedDimensions(
  width: number,
  height: number,
  cropRatio: CropRatioMode,
): { width: number; height: number } {
  let targetRatio: number | null = null;
  if (cropRatio === '1:1 (Square)') targetRatio = 1;
  else if (cropRatio === '4:5 (Portrait)') targetRatio = 4 / 5;
  else if (cropRatio === '16:9 (Landscape)') targetRatio = 16 / 9;
  else if (cropRatio === '9:16 (Story)') targetRatio = 9 / 16;

  if (targetRatio === null || width <= 0 || height <= 0) {
    return { width, height };
  }

  const currentRatio = width / height;
  if (currentRatio > targetRatio) {
    return {
      width: Math.max(1, Math.floor(height * targetRatio)),
      height,
    };
  }
  if (currentRatio < targetRatio) {
    return {
      width,
      height: Math.max(1, Math.floor(width / targetRatio)),
    };
  }
  return { width, height };
}

export function FakerPage() {
  const navigate = useNavigate();
  const { session, setProcessedResult, loadFromBlob } = useImageSession();

  const [params, setParams] = useState<FakerParams>(DEFAULT_FAKER_PARAMS);
  const [activePreset, setActivePreset] = useState<FakerPresetId | null>(null);
  const [previewMode, setPreviewMode] = useState<PreviewMode>('result');
  const [isRunning, setIsRunning] = useState(false);
  const [runError, setRunError] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  if (!session) {
    return (
      <div className="mx-auto max-w-6xl">
        <h1 className="text-2xl font-bold tracking-tight text-faker">
          The Faker
        </h1>
        <EmptyImageGuard />
      </div>
    );
  }

  const result: ProcessedResult | null =
    session.processed && session.processed.mode === 'faked'
      ? session.processed
      : null;

  const dimensionsMatch =
    result !== null &&
    result.width === session.width &&
    result.height === session.height;

  const effectivePreviewMode: PreviewMode =
    previewMode === 'compare' && !dimensionsMatch ? 'result' : previewMode;

  const previewTabs: readonly TabOption<PreviewMode>[] = [
    { value: 'result', label: 'Result' },
    {
      value: 'compare',
      label: 'Compare Slider',
      disabled: !result || !dimensionsMatch,
      title: !result
        ? 'Run injection to compare'
        : !dimensionsMatch
          ? 'Disabled when crop changes image dimensions'
          : 'Interactive before/after comparison slider',
    },
  ];

  const isJpegSignature =
    params.modelSignature === 'Google Tag' ||
    params.modelSignature === 'ChatGPT Tag';

  const updateParam = <K extends keyof FakerParams>(
    key: K,
    value: FakerParams[K],
  ) => {
    setActivePreset(null);
    setParams((prev) => ({ ...prev, [key]: value }));
  };

  const handleSelectPreset = (presetId: FakerPresetId) => {
    setActivePreset(presetId);
    setParams((prev) => ({ ...prev, ...FAKER_PRESETS[presetId] }));
  };

  const handleRunInjection = async (e: FormEvent) => {
    e.preventDefault();
    abortRef.current?.abort();
    const abortController = new AbortController();
    abortRef.current = abortController;

    setIsRunning(true);
    setRunError(null);
    setStatusMessage(null);

    try {
      // Rasterize Gemini SVG watermark mask for the expected post-crop dimensions
      let watermarkPayload = null;
      if (params.addGeminiWatermark) {
        const targetDims = estimateCroppedDimensions(
          session.width,
          session.height,
          params.cropRatio,
        );
        const watermark = await prepareGeminiWatermark(
          targetDims.width,
          targetDims.height,
        );
        if (abortController.signal.aborted) return;
        if (watermark.mask.length > 0 && watermark.logoSize > 0) {
          watermarkPayload = watermark;
        }
      }

      // 1-6. Run the Faker pixel pipeline + optional watermark blend in Web Worker
      const processedRgb = await dspClient.runFaker(
        {
          data: session.rgbData,
          width: session.width,
          height: session.height,
        },
        {
          cropRatio: params.cropRatio,
          spectralGrid: params.spectralGrid,
          plasticity: params.plasticity,
          unsharpMask: params.unsharpMask,
          chromaBlur: params.chromaBlur,
          addGeminiWatermark: params.addGeminiWatermark,
        },
        watermarkPayload,
        { signal: abortController.signal },
      );

      if (abortController.signal.aborted) return;

      // 7. Format-accurate encoding & AI provenance metadata injection
      const baseName = stripExtension(session.filename);
      const outputMime: 'image/jpeg' | 'image/png' = isJpegSignature
        ? 'image/jpeg'
        : 'image/png';
      const outputFilename = isJpegSignature
        ? `${baseName}_faked.jpg`
        : `${baseName}_faked.png`;

      const rawBlob = await encodeRgbToBlob(
        processedRgb,
        outputMime,
        isJpegSignature ? 0.95 : undefined,
      );
      if (abortController.signal.aborted) return;

      const rawBytes = new Uint8Array(await rawBlob.arrayBuffer());
      let finalBytes: Uint8Array;

      if (
        params.modelSignature === 'Google Tag' ||
        params.modelSignature === 'ChatGPT Tag'
      ) {
        finalBytes = injectJpegMetadata(rawBytes, params.modelSignature);
      } else if (
        params.modelSignature === 'Midjourney Tag' ||
        params.modelSignature === 'Stable Diffusion'
      ) {
        finalBytes = injectPngMetadata(rawBytes, params.modelSignature, {
          prompt: params.prompt,
          width: processedRgb.width,
          height: processedRgb.height,
        });
      } else {
        finalBytes = rawBytes;
      }

      const finalBlob = new Blob([finalBytes as BlobPart], {
        type: outputMime,
      });

      // 8. Decode final encoded output back to RGB and compute modified FFT + Radial Profile
      const decodedFinal = await decodeImageToRgb(finalBytes);
      if (abortController.signal.aborted) return;

      const analysis = await dspClient.analyzeImage(
        {
          data: decodedFinal.data,
          width: decodedFinal.width,
          height: decodedFinal.height,
        },
        session.fftChannel,
        {
          includeNoiseResidual: false,
          signal: abortController.signal,
        },
      );
      if (abortController.signal.aborted) return;

      const objectUrl = URL.createObjectURL(finalBlob);

      setProcessedResult({
        mode: 'faked',
        blob: finalBlob,
        objectUrl,
        filename: outputFilename,
        mimeType: outputMime,
        width: decodedFinal.width,
        height: decodedFinal.height,
        rgbData: decodedFinal.data,
        fftMagnitude: analysis.fftMagnitude,
        radialProfile: analysis.radialProfile,
      });

      if (decodedFinal.width === session.width && decodedFinal.height === session.height) {
        setPreviewMode('compare');
      } else {
        setPreviewMode('result');
      }

      const formatLabel = outputMime === 'image/jpeg' ? 'JPEG' : 'PNG';
      setStatusMessage(
        `Faked output ready (${decodedFinal.width}×${decodedFinal.height}, ${formatLabel}` +
          (params.modelSignature !== 'None' ? `, ${params.modelSignature}` : '') +
          ').',
      );
    } catch (err: unknown) {
      if (isDspCancelledError(err) || abortController.signal.aborted) {
        return;
      }
      setRunError(
        err instanceof Error ? err.message : 'Failed to run Faker injection.',
      );
    } finally {
      if (abortRef.current === abortController) {
        abortRef.current = null;
        setIsRunning(false);
      }
    }
  };

  const handleInspectInScanner = async () => {
    if (!result) return;
    try {
      await loadFromBlob(result.blob, result.filename);
      navigate('/scanner');
    } catch (err: unknown) {
      setRunError(
        err instanceof Error ? err.message : 'Failed to load result in Scanner.',
      );
    }
  };

  return (
    <div className="mx-auto max-w-7xl space-y-6">
      <header className="space-y-1">
        <h1 className="text-2xl font-bold tracking-tight text-faker">
          The Faker
        </h1>
        <p className="text-sm text-slate-400">
          Inject generative spectral artifacts, edge-preserving plasticity, Gemini watermark, and format-accurate AI provenance tags.
        </p>
      </header>

      {runError && (
        <ToastBanner
          variant="error"
          message={runError}
          onDismiss={() => setRunError(null)}
        />
      )}
      {statusMessage && (
        <ToastBanner
          variant="success"
          message={statusMessage}
          onDismiss={() => setStatusMessage(null)}
        />
      )}

      {/* Main 1.5fr : 1fr workspace */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-[1.5fr_1fr]">
        {/* Left: Preview & Result Actions */}
        <section className="flex flex-col gap-4 rounded-xl border border-border bg-surface p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-semibold text-slate-100">
              {result ? 'Injection Result' : 'Source Preview'}
            </h2>
            <SegmentedTabs
              options={previewTabs}
              value={effectivePreviewMode}
              onChange={setPreviewMode}
              ariaLabel="Faker preview mode"
            />
          </div>

          <div className="flex aspect-square max-h-[520px] w-full items-center justify-center overflow-hidden rounded-lg border border-border bg-bg">
            {result && effectivePreviewMode === 'compare' && dimensionsMatch ? (
              <ImageCompareSlider
                originalSrc={session.previewUrl}
                modifiedSrc={result.objectUrl}
                originalLabel="Original"
                modifiedLabel="Faked"
                originalAlt={`Original ${session.filename}`}
                modifiedAlt={`Faked ${result.filename}`}
              />
            ) : (
              <img
                src={result ? result.objectUrl : session.previewUrl}
                alt={result ? result.filename : session.filename}
                className="h-full w-full object-contain"
              />
            )}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="font-mono text-[11px] text-slate-400">
              {result
                ? `${result.filename} • ${result.width}×${result.height} • ${result.mimeType === 'image/jpeg' ? 'JPEG' : 'PNG'}`
                : `${session.filename} • ${session.width}×${session.height} • Output: ${isJpegSignature ? 'JPEG' : 'PNG'}`}
              {result && !dimensionsMatch && ' • Compare slider disabled after crop'}
            </p>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={!result}
                onClick={() => result && triggerDownload(result.objectUrl, result.filename)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-border-strong bg-bg px-3 py-1.5 text-xs font-medium text-slate-100 transition-colors hover:border-faker hover:text-white disabled:cursor-not-allowed disabled:opacity-40"
              >
                <span aria-hidden="true">⬇️</span>
                <span>Download Result</span>
              </button>
              <button
                type="button"
                disabled={!result}
                onClick={() => void handleInspectInScanner()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-scanner/40 bg-scanner/10 px-3 py-1.5 text-xs font-medium text-scanner transition-colors hover:bg-scanner/20 disabled:cursor-not-allowed disabled:opacity-40"
              >
                <span aria-hidden="true">📊</span>
                <span>Inspect in Scanner</span>
              </button>
            </div>
          </div>
        </section>

        {/* Right: Configuration Form */}
        <form onSubmit={(e) => void handleRunInjection(e)} className="space-y-4">
          <div className="rounded-xl border border-border bg-surface p-4 space-y-2.5">
            <span className="block text-xs font-semibold uppercase tracking-wide text-slate-400">
              Quick Presets
            </span>
            <PresetChips
              presets={FAKER_PRESET_CHIPS}
              activeId={activePreset}
              onSelect={handleSelectPreset}
            />
          </div>

          <Accordion title="📐 Composition" defaultOpen>
            <SelectField
              label="Crop Aspect Ratio"
              value={params.cropRatio}
              options={CROP_RATIO_OPTIONS}
              onChange={(value) => updateParam('cropRatio', value)}
            />
          </Accordion>

          <Accordion title="🧬 Generative Artifacts" defaultOpen>
            <SliderField
              label="Stealth Spectral Grid"
              value={params.spectralGrid}
              min={0}
              max={1}
              step={0.01}
              onChange={(value) => updateParam('spectralGrid', value)}
              hint="Hermitian conjugate-symmetric high-frequency lattice around DC."
            />
            <SliderField
              label="Plasticity & Denoise"
              value={params.plasticity}
              min={0}
              max={1}
              step={0.01}
              onChange={(value) => updateParam('plasticity', value)}
              hint="Edge-preserving bilateral filter flattening micro-texture."
            />
            <SliderField
              label="AI Crispness (Unsharp)"
              value={params.unsharpMask}
              min={0}
              max={1}
              step={0.01}
              onChange={(value) => updateParam('unsharpMask', value)}
            />
            <SliderField
              label="Chrominance Blur"
              value={params.chromaBlur}
              min={0}
              max={1}
              step={0.01}
              onChange={(value) => updateParam('chromaBlur', value)}
              hint="BT.601 YCrCb Gaussian smoothing on Cr/Cb channels only."
            />
          </Accordion>

          <Accordion title="🏷️ AI Signing & Provenance" defaultOpen={false}>
            <SelectField
              label="Model Signature"
              value={params.modelSignature}
              options={AI_SIGNATURE_OPTIONS}
              onChange={(value) => updateParam('modelSignature', value)}
            />
            <p className="font-mono text-[11px] text-slate-400">
              {isJpegSignature
                ? 'Output format: JPEG (Q=95) with EXIF / APP1 XMP provenance.'
                : params.modelSignature === 'None'
                  ? 'Output format: PNG (no AI metadata chunks).'
                  : 'Output format: PNG with CRC32-signed tEXt chunks.'}
            </p>
            <label className="block space-y-1.5">
              <span className="block text-xs font-medium text-slate-200">
                Prompt
              </span>
              <textarea
                rows={3}
                value={params.prompt}
                onChange={(e) => updateParam('prompt', e.target.value)}
                placeholder="Enter prompt text for AI provenance tags..."
                className="w-full rounded-md border border-border-strong bg-bg px-3 py-2 text-xs text-slate-100 focus:border-faker focus:outline-none"
              />
            </label>
            <CheckboxField
              label="Add Gemini Icon Watermark"
              checked={params.addGeminiWatermark}
              onChange={(checked) => updateParam('addGeminiWatermark', checked)}
              hint="Overlays white 50%-opacity Gemini star in the bottom-right corner."
            />
          </Accordion>

          <button
            type="submit"
            disabled={isRunning}
            className="cf-cta-btn w-full rounded-lg px-4 py-2.5 text-sm font-semibold text-white transition-opacity hover:opacity-90 disabled:cursor-wait disabled:opacity-60"
          >
            {isRunning ? 'Running Injection…' : 'Run Injection'}
          </button>
        </form>
      </div>

      {/* Full-width Spectral Comparison */}
      <SpectralComparisonRow
        originalMagnitude={session.fftMagnitude}
        originalWidth={session.width}
        originalHeight={session.height}
        originalRadial={session.radialProfile}
        modifiedMagnitude={result?.fftMagnitude ?? null}
        modifiedWidth={result?.width ?? 0}
        modifiedHeight={result?.height ?? 0}
        modifiedRadial={result?.radialProfile ?? null}
        modifiedLabel="Faked"
        modifiedColor="#f472b6"
      />
    </div>
  );
}
