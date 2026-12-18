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

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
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
  const [lastTimingMs, setLastTimingMs] = useState<number | null>(null);

  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  if (!session) {
    return (
      <div className="mx-auto max-w-6xl px-4 py-8">
        <h1 className="text-xl font-semibold tracking-tight text-amber-300">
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

  const sizeDeltaPct =
    result && session.fileSize > 0
      ? ((result.blob.size - session.fileSize) / session.fileSize) * 100
      : null;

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
    const t0 = performance.now();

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

      setLastTimingMs(Math.round(performance.now() - t0));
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
    <div className="flex w-full min-w-0 flex-col">
      {/* Main Full-Bleed Split Workspace */}
      <div className="grid grid-cols-1 border-b border-border lg:grid-cols-[minmax(0,1fr)_340px] xl:grid-cols-[minmax(0,1fr)_360px]">
        {/* Left: Full-bleed Diff-First Stage */}
        <section className="flex min-w-0 flex-col bg-bg">
          {/* Compact Stage Toolbar */}
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-surface px-4 py-2">
            <div className="flex min-w-0 flex-wrap items-center gap-2.5">
              <h1 className="text-sm font-semibold tracking-tight text-amber-300">
                The Faker
              </h1>
              <span className="hidden h-3.5 w-px bg-border sm:inline-block" aria-hidden="true" />
              <span className="font-mono text-[10px] uppercase tracking-wider text-slate-400">
                {result ? 'Injection Result' : 'Source Preview'}
              </span>
              {lastTimingMs !== null && result && (
                <span className="cf-mono-num rounded border border-amber-500/35 bg-amber-500/10 px-1.5 py-0.5 text-[10px] text-amber-300">
                  {lastTimingMs} ms
                </span>
              )}
            </div>

            <SegmentedTabs
              options={previewTabs}
              value={effectivePreviewMode}
              onChange={setPreviewMode}
              ariaLabel="Faker preview mode"
              accent="amber"
            />
          </div>

          {/* Inline alert banners */}
          {(runError || statusMessage) && (
            <div className="space-y-2 border-b border-border bg-bg px-3 py-2">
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
            </div>
          )}

          {/* Full-bleed Image / Compare Slider Viewport */}
          <div className="cf-viewport-bg relative flex h-[60vh] min-h-[380px] w-full items-center justify-center overflow-hidden lg:h-[calc(100vh-11.5rem)] lg:min-h-[480px]">
            {result && effectivePreviewMode === 'compare' && dimensionsMatch ? (
              <ImageCompareSlider
                originalSrc={session.previewUrl}
                modifiedSrc={result.objectUrl}
                originalLabel="Original"
                modifiedLabel="Faked"
                originalAlt={`Original ${session.filename}`}
                modifiedAlt={`Faked ${result.filename}`}
                accent="amber"
              />
            ) : (
              <img
                src={result ? result.objectUrl : session.previewUrl}
                alt={result ? result.filename : session.filename}
                className="h-full w-full object-contain"
              />
            )}
          </div>

          {/* Diff Readout & Action Footer */}
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border bg-surface px-4 py-2">
            <div className="cf-mono-num flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-slate-400">
              <span className="max-w-[220px] truncate text-slate-200">
                {result ? result.filename : session.filename}
              </span>
              <span className="text-border-strong">•</span>
              <span>
                {result
                  ? `${result.width}×${result.height}`
                  : `${session.width}×${session.height}`}
              </span>
              <span className="text-border-strong">•</span>
              <span>
                {result
                  ? `${result.mimeType === 'image/jpeg' ? 'JPEG' : 'PNG'} · ${formatBytes(result.blob.size)}`
                  : `Output: ${isJpegSignature ? 'JPEG' : 'PNG'}`}
              </span>
              {sizeDeltaPct !== null && (
                <>
                  <span className="text-border-strong">•</span>
                  <span className={sizeDeltaPct <= 0 ? 'text-cyan-300' : 'text-amber-300'}>
                    {sizeDeltaPct >= 0 ? '+' : ''}{sizeDeltaPct.toFixed(1)}%
                  </span>
                </>
              )}
              {result && !dimensionsMatch && (
                <span className="text-amber-300/90">
                  • Compare slider disabled after crop
                </span>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={!result}
                onClick={() => result && triggerDownload(result.objectUrl, result.filename)}
                className="cursor-pointer rounded border border-border-strong bg-bg px-3 py-1 font-mono text-[11px] font-medium text-slate-200 transition-colors hover:border-amber-400 hover:text-white disabled:cursor-not-allowed disabled:opacity-35"
              >
                Download Result
              </button>
              <button
                type="button"
                disabled={!result}
                onClick={() => void handleInspectInScanner()}
                className="cursor-pointer rounded border border-cyan-500/40 bg-cyan-500/10 px-3 py-1 font-mono text-[11px] font-medium text-cyan-300 transition-colors hover:bg-cyan-500/20 disabled:cursor-not-allowed disabled:opacity-35"
              >
                Inspect in Scanner
              </button>
            </div>
          </div>
        </section>

        {/* Right: Docked Inspector Parameter Rail */}
        <form
          onSubmit={(e) => void handleRunInjection(e)}
          className="flex min-w-0 flex-col border-t border-border bg-surface lg:h-[calc(100vh-3rem)] lg:sticky lg:top-12 lg:border-l lg:border-t-0"
        >
          <div className="border-b border-border bg-surface-elevated/60 px-3.5 py-2.5 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="font-mono text-[10px] font-semibold uppercase tracking-widest text-slate-300">
                Quick Presets
              </span>
              <span className="font-mono text-[9px] uppercase tracking-wider text-amber-400/80">
                AI Injection
              </span>
            </div>
            <PresetChips
              presets={FAKER_PRESET_CHIPS}
              activeId={activePreset}
              onSelect={handleSelectPreset}
              accent="amber"
            />
          </div>

          <div className="flex-1 overflow-y-auto">
            <Accordion title="Composition" defaultOpen variant="flush">
              <SelectField
                label="Crop Aspect Ratio"
                value={params.cropRatio}
                options={CROP_RATIO_OPTIONS}
                onChange={(value) => updateParam('cropRatio', value)}
                accent="amber"
              />
            </Accordion>

            <Accordion title="Generative Artifacts" defaultOpen variant="flush">
              <SliderField
                label="Stealth Spectral Grid"
                value={params.spectralGrid}
                min={0}
                max={1}
                step={0.01}
                onChange={(value) => updateParam('spectralGrid', value)}
                hint="Hermitian conjugate-symmetric high-frequency lattice around DC."
                accent="amber"
              />
              <SliderField
                label="Plasticity & Denoise"
                value={params.plasticity}
                min={0}
                max={1}
                step={0.01}
                onChange={(value) => updateParam('plasticity', value)}
                hint="Edge-preserving bilateral filter flattening micro-texture."
                accent="amber"
              />
              <SliderField
                label="AI Crispness (Unsharp)"
                value={params.unsharpMask}
                min={0}
                max={1}
                step={0.01}
                onChange={(value) => updateParam('unsharpMask', value)}
                accent="amber"
              />
              <SliderField
                label="Chrominance Blur"
                value={params.chromaBlur}
                min={0}
                max={1}
                step={0.01}
                onChange={(value) => updateParam('chromaBlur', value)}
                hint="BT.601 YCrCb Gaussian smoothing on Cr/Cb channels only."
                accent="amber"
              />
            </Accordion>

            <Accordion title="AI Signing & Provenance" defaultOpen={false} variant="flush">
              <SelectField
                label="Model Signature"
                value={params.modelSignature}
                options={AI_SIGNATURE_OPTIONS}
                onChange={(value) => updateParam('modelSignature', value)}
                accent="amber"
              />
              <p className="cf-mono-num rounded border border-border bg-bg px-2.5 py-1.5 text-[10px] text-slate-400">
                {isJpegSignature
                  ? 'Output format: JPEG (Q=95) with EXIF / APP1 XMP provenance.'
                  : params.modelSignature === 'None'
                    ? 'Output format: PNG (no AI metadata chunks).'
                    : 'Output format: PNG with CRC32-signed tEXt chunks.'}
              </p>
              <label className="block space-y-1">
                <span className="block text-xs font-medium text-slate-300">
                  Prompt
                </span>
                <textarea
                  rows={3}
                  value={params.prompt}
                  onChange={(e) => updateParam('prompt', e.target.value)}
                  placeholder="Enter prompt text for AI provenance tags..."
                  className="w-full rounded border border-border-strong bg-bg px-2.5 py-1.5 font-mono text-[11px] text-slate-100 placeholder:text-slate-600 focus:border-amber-400 focus:outline-none"
                />
              </label>
              <CheckboxField
                label="Add Gemini Icon Watermark"
                checked={params.addGeminiWatermark}
                onChange={(checked) => updateParam('addGeminiWatermark', checked)}
                hint="Overlays white 50%-opacity Gemini star in the bottom-right corner."
                accent="amber"
              />
            </Accordion>
          </div>

          <div className="border-t border-border bg-surface-elevated/80 p-3">
            <button
              type="submit"
              disabled={isRunning}
              className="cf-cta-amber w-full cursor-pointer rounded px-4 py-2 font-mono text-xs font-semibold uppercase tracking-wider disabled:cursor-wait disabled:opacity-55"
            >
              {isRunning ? 'Running Injection…' : 'Run Injection'}
            </button>
          </div>
        </form>
      </div>

      {/* Full-width Diff-First Spectral Comparison */}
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
        modifiedColor="#f59e0b"
      />
    </div>
  );
}
