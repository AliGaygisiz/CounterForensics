import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import type { HumanizerParams } from '../engine/types.ts';
import { injectJpegMetadata } from '../engine/metadataWriter.ts';
import {
  useImageSession,
  type ProcessedResult,
} from '../context/ImageSessionContext.tsx';
import { dspClient, isDspCancelledError } from '../worker/dspClient.ts';
import { decodeImageToRgb, encodeRgbToBlob } from '../utils/imageCodec.ts';
import {
  CAMERA_MODEL_OPTIONS,
  CROP_RATIO_OPTIONS,
  DEFAULT_HUMANIZER_PARAMS,
  HUMANIZER_PRESET_CHIPS,
  HUMANIZER_PRESETS,
  type HumanizerPresetId,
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

export function HumanizerPage() {
  const navigate = useNavigate();
  const { session, setProcessedResult, loadFromBlob } = useImageSession();

  const [params, setParams] = useState<HumanizerParams>(DEFAULT_HUMANIZER_PARAMS);
  const [activePreset, setActivePreset] = useState<HumanizerPresetId | null>('reset');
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
        <h1 className="text-xl font-semibold tracking-tight text-sky-300">
          The Humanizer
        </h1>
        <EmptyImageGuard />
      </div>
    );
  }

  const result: ProcessedResult | null =
    session.processed && session.processed.mode === 'humanized'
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
        ? 'Run simulation to compare'
        : !dimensionsMatch
          ? 'Disabled when crop changes image dimensions'
          : 'Interactive before/after comparison slider',
    },
  ];

  const sizeDeltaPct =
    result && session.fileSize > 0
      ? ((result.blob.size - session.fileSize) / session.fileSize) * 100
      : null;

  const updateParam = <K extends keyof HumanizerParams>(
    key: K,
    value: HumanizerParams[K],
  ) => {
    setActivePreset(null);
    setParams((prev) => ({ ...prev, [key]: value }));
  };

  const handleSelectPreset = (presetId: HumanizerPresetId) => {
    setActivePreset(presetId);
    setParams({ ...HUMANIZER_PRESETS[presetId] });
  };

  const handleRunSimulation = async (e: FormEvent) => {
    e.preventDefault();
    abortRef.current?.abort();
    const abortController = new AbortController();
    abortRef.current = abortController;

    setIsRunning(true);
    setRunError(null);
    setStatusMessage(null);
    const t0 = performance.now();

    try {
      // 1-8. Run the 8-step Humanizer pixel pipeline in the Web Worker
      const processedRgb = await dspClient.runHumanizer(
        {
          data: session.rgbData,
          width: session.width,
          height: session.height,
        },
        {
          cropRatio: params.cropRatio,
          perspectiveTilt: params.perspectiveTilt,
          microRescale: params.microRescale,
          flip: params.flip,
          chromaticAberration: params.chromaticAberration,
          vignetting: params.vignetting,
          bayerCfa: params.bayerCfa,
          isoGrain: params.isoGrain,
        },
        { signal: abortController.signal },
      );

      if (abortController.signal.aborted) return;

      // 9. Encode processed RGB to JPEG at configured quality
      const quality = Math.max(0.6, Math.min(1, params.jpegQuality / 100));
      const rawJpegBlob = await encodeRgbToBlob(
        processedRgb,
        'image/jpeg',
        quality,
      );
      if (abortController.signal.aborted) return;

      // 10. Optionally inject full realistic camera EXIF + GPS
      let finalBytes: Uint8Array;
      const rawBytes = new Uint8Array(await rawJpegBlob.arrayBuffer());
      if (params.cameraModel !== 'None') {
        finalBytes = injectJpegMetadata(rawBytes, params.cameraModel, {
          injectGps: params.injectGps,
          latitude: params.latitude,
          longitude: params.longitude,
        });
      } else {
        finalBytes = rawBytes;
      }

      const finalBlob = new Blob([finalBytes as BlobPart], {
        type: 'image/jpeg',
      });

      // 11. Decode final encoded JPEG back to RGB and compute modified FFT + Radial Profile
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

      const outputFilename = `${stripExtension(session.filename)}_humanized.jpg`;
      const objectUrl = URL.createObjectURL(finalBlob);

      setProcessedResult({
        mode: 'humanized',
        blob: finalBlob,
        objectUrl,
        filename: outputFilename,
        mimeType: 'image/jpeg',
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
      setStatusMessage(
        `Humanized output ready (${decodedFinal.width}×${decodedFinal.height}, JPEG Q=${params.jpegQuality}` +
          (params.cameraModel !== 'None' ? `, ${params.cameraModel}` : '') +
          ').',
      );
    } catch (err: unknown) {
      if (isDspCancelledError(err) || abortController.signal.aborted) {
        return;
      }
      setRunError(
        err instanceof Error ? err.message : 'Failed to run Humanizer simulation.',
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
              <h1 className="text-sm font-semibold tracking-tight text-sky-300">
                The Humanizer
              </h1>
              <span className="hidden h-3.5 w-px bg-border sm:inline-block" aria-hidden="true" />
              <span className="font-mono text-[10px] uppercase tracking-wider text-slate-400">
                {result ? 'Simulation Result' : 'Source Preview'}
              </span>
              {lastTimingMs !== null && result && (
                <span className="cf-mono-num rounded border border-cyan-500/30 bg-cyan-500/10 px-1.5 py-0.5 text-[10px] text-cyan-300">
                  {lastTimingMs} ms
                </span>
              )}
            </div>

            <SegmentedTabs
              options={previewTabs}
              value={effectivePreviewMode}
              onChange={setPreviewMode}
              ariaLabel="Humanizer preview mode"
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
                modifiedLabel="Humanized"
                originalAlt={`Original ${session.filename}`}
                modifiedAlt={`Humanized ${result.filename}`}
                accent="cyan"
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
              <span>{result ? `JPEG · ${formatBytes(result.blob.size)}` : formatBytes(session.fileSize)}</span>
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
                className="cursor-pointer rounded border border-border-strong bg-bg px-3 py-1 font-mono text-[11px] font-medium text-slate-200 transition-colors hover:border-cyan-400 hover:text-white disabled:cursor-not-allowed disabled:opacity-35"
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
          onSubmit={(e) => void handleRunSimulation(e)}
          className="flex min-w-0 flex-col border-t border-border bg-surface lg:h-[calc(100vh-3rem)] lg:sticky lg:top-12 lg:border-l lg:border-t-0"
        >
          <div className="border-b border-border bg-surface-elevated/60 px-3.5 py-2.5 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="font-mono text-[10px] font-semibold uppercase tracking-widest text-slate-300">
                Quick Presets
              </span>
              <span className="font-mono text-[9px] uppercase tracking-wider text-sky-400/80">
                Camera Physics
              </span>
            </div>
            <PresetChips
              presets={HUMANIZER_PRESET_CHIPS}
              activeId={activePreset}
              onSelect={handleSelectPreset}
              accent="cyan"
            />
          </div>

          <div className="flex-1 overflow-y-auto">
            <Accordion title="Composition & Geometry" defaultOpen variant="flush">
              <SelectField
                label="Crop Aspect Ratio"
                value={params.cropRatio}
                options={CROP_RATIO_OPTIONS}
                onChange={(value) => updateParam('cropRatio', value)}
              />
              <SliderField
                label="Perspective & Tilt"
                value={params.perspectiveTilt}
                min={0}
                max={1}
                step={0.01}
                onChange={(value) => updateParam('perspectiveTilt', value)}
                hint="Camera tilt with automatic inscribed crop (no mirrored borders)."
              />
              <SliderField
                label="Sub-pixel Grid Break"
                value={params.microRescale}
                min={0}
                max={1}
                step={0.01}
                onChange={(value) => updateParam('microRescale', value)}
                hint="Micro-rotation (0..1.5°) + inscribed bicubic rescale."
              />
              <CheckboxField
                label="Mirror Image (Flip)"
                checked={params.flip}
                onChange={(checked) => updateParam('flip', checked)}
              />
            </Accordion>

            <Accordion title="Optical & Sensor Physics" defaultOpen variant="flush">
              <SliderField
                label="Lens Chromatic Aberration"
                value={params.chromaticAberration}
                min={0}
                max={1}
                step={0.01}
                onChange={(value) => updateParam('chromaticAberration', value)}
                hint="Quadratic radial R/B dispersion with clamped edges."
              />
              <SliderField
                label="Lens Vignetting"
                value={params.vignetting}
                min={0}
                max={1}
                step={0.01}
                onChange={(value) => updateParam('vignetting', value)}
                hint="Natural cos⁴ radial corner falloff."
              />
              <CheckboxField
                label="Bayer CFA Sensor (RGGB)"
                checked={params.bayerCfa}
                onChange={(checked) => updateParam('bayerCfa', checked)}
                hint="Authentic RGGB mosaic + Malvar-He-Cutler demosaicing."
              />
              <SliderField
                label="ISO Sensor Grain"
                value={params.isoGrain}
                min={0}
                max={1}
                step={0.01}
                onChange={(value) => updateParam('isoGrain', value)}
                hint="Luminance-weighted heteroscedastic Poisson-Gaussian noise."
              />
            </Accordion>

            <Accordion title="Compression & Metadata" defaultOpen={false} variant="flush">
              <SliderField
                label="JPEG Quality"
                value={params.jpegQuality}
                min={60}
                max={100}
                step={1}
                formatValue={(v) => String(Math.round(v))}
                onChange={(value) => updateParam('jpegQuality', Math.round(value))}
              />
              <SelectField
                label="Camera Model"
                value={params.cameraModel}
                options={CAMERA_MODEL_OPTIONS}
                onChange={(value) => updateParam('cameraModel', value)}
              />
              <CheckboxField
                label="Inject GPS"
                checked={params.injectGps}
                onChange={(checked) => updateParam('injectGps', checked)}
              />
              {params.injectGps && (
                <div className="grid grid-cols-2 gap-2.5 pt-1">
                  <label className="block space-y-1">
                    <span className="block text-xs font-medium text-slate-300">
                      Latitude
                    </span>
                    <input
                      type="number"
                      step="0.0001"
                      min={-90}
                      max={90}
                      value={params.latitude}
                      onChange={(e) => updateParam('latitude', Number(e.target.value))}
                      className="cf-mono-num w-full rounded border border-border-strong bg-bg px-2.5 py-1.5 text-[11px] text-slate-100 focus:border-cyan-400 focus:outline-none"
                    />
                  </label>
                  <label className="block space-y-1">
                    <span className="block text-xs font-medium text-slate-300">
                      Longitude
                    </span>
                    <input
                      type="number"
                      step="0.0001"
                      min={-180}
                      max={180}
                      value={params.longitude}
                      onChange={(e) => updateParam('longitude', Number(e.target.value))}
                      className="cf-mono-num w-full rounded border border-border-strong bg-bg px-2.5 py-1.5 text-[11px] text-slate-100 focus:border-cyan-400 focus:outline-none"
                    />
                  </label>
                </div>
              )}
            </Accordion>
          </div>

          <div className="border-t border-border bg-surface-elevated/80 p-3">
            <button
              type="submit"
              disabled={isRunning}
              className="cf-cta-btn w-full cursor-pointer rounded px-4 py-2 font-mono text-xs font-semibold uppercase tracking-wider disabled:cursor-wait disabled:opacity-55"
            >
              {isRunning ? 'Running Simulation…' : 'Run Simulation'}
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
        modifiedLabel="Humanized"
        modifiedColor="#f59e0b"
      />
    </div>
  );
}
