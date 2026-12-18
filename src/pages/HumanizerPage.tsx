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

export function HumanizerPage() {
  const navigate = useNavigate();
  const { session, setProcessedResult, loadFromBlob } = useImageSession();

  const [params, setParams] = useState<HumanizerParams>(DEFAULT_HUMANIZER_PARAMS);
  const [activePreset, setActivePreset] = useState<HumanizerPresetId | null>('reset');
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
        <h1 className="text-2xl font-bold tracking-tight text-humanizer">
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
    <div className="mx-auto max-w-7xl space-y-6">
      <header className="space-y-1">
        <h1 className="text-2xl font-bold tracking-tight text-humanizer">
          The Humanizer
        </h1>
        <p className="text-sm text-slate-400">
          Simulate camera optics, RGGB Bayer demosaicing, sensor grain, and realistic JPEG EXIF provenance.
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
              {result ? 'Simulation Result' : 'Source Preview'}
            </h2>
            <SegmentedTabs
              options={previewTabs}
              value={effectivePreviewMode}
              onChange={setPreviewMode}
              ariaLabel="Humanizer preview mode"
            />
          </div>

          <div className="flex aspect-square max-h-[520px] w-full items-center justify-center overflow-hidden rounded-lg border border-border bg-bg">
            {result && effectivePreviewMode === 'compare' && dimensionsMatch ? (
              <ImageCompareSlider
                originalSrc={session.previewUrl}
                modifiedSrc={result.objectUrl}
                originalLabel="Original"
                modifiedLabel="Humanized"
                originalAlt={`Original ${session.filename}`}
                modifiedAlt={`Humanized ${result.filename}`}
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
                ? `${result.filename} • ${result.width}×${result.height} • JPEG`
                : `${session.filename} • ${session.width}×${session.height}`}
              {result && !dimensionsMatch && ' • Compare slider disabled after crop'}
            </p>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={!result}
                onClick={() => result && triggerDownload(result.objectUrl, result.filename)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-border-strong bg-bg px-3 py-1.5 text-xs font-medium text-slate-100 transition-colors hover:border-humanizer hover:text-white disabled:cursor-not-allowed disabled:opacity-40"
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
        <form onSubmit={(e) => void handleRunSimulation(e)} className="space-y-4">
          <div className="rounded-xl border border-border bg-surface p-4 space-y-2.5">
            <span className="block text-xs font-semibold uppercase tracking-wide text-slate-400">
              Quick Presets
            </span>
            <PresetChips
              presets={HUMANIZER_PRESET_CHIPS}
              activeId={activePreset}
              onSelect={handleSelectPreset}
            />
          </div>

          <Accordion title="📐 Composition & Geometry" defaultOpen>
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

          <Accordion title="🎞️ Optical & Sensor Physics" defaultOpen>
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

          <Accordion title="📦 Compression & Metadata" defaultOpen={false}>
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
              <div className="grid grid-cols-2 gap-3 pt-1">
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
                    className="w-full rounded-md border border-border-strong bg-bg px-2.5 py-1.5 font-mono text-xs text-slate-100 focus:border-humanizer focus:outline-none"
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
                    className="w-full rounded-md border border-border-strong bg-bg px-2.5 py-1.5 font-mono text-xs text-slate-100 focus:border-humanizer focus:outline-none"
                  />
                </label>
              </div>
            )}
          </Accordion>

          <button
            type="submit"
            disabled={isRunning}
            className="cf-cta-btn w-full rounded-lg px-4 py-2.5 text-sm font-semibold text-white transition-opacity hover:opacity-90 disabled:cursor-wait disabled:opacity-60"
          >
            {isRunning ? 'Running Simulation…' : 'Run Simulation'}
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
        modifiedLabel="Humanized"
        modifiedColor="#a78bfa"
      />
    </div>
  );
}
