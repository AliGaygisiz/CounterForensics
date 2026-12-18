import { useState } from 'react';
import type { FftChannel, ProcessingResolution } from '../engine/types.ts';
import { useImageSession } from '../context/ImageSessionContext.tsx';
import { EmptyImageGuard } from '../components/ui/EmptyImageGuard.tsx';
import { SegmentedTabs, type TabOption } from '../components/ui/SegmentedTabs.tsx';
import { ToastBanner } from '../components/ui/ToastBanner.tsx';
import { Spectrum2D } from '../components/charts/Spectrum2D.tsx';
import { RadialSpectrumChart } from '../components/charts/RadialSpectrumChart.tsx';
import { Spectrum3DLazy } from '../components/charts/Spectrum3DLazy.tsx';
import { MetadataPanel } from '../components/charts/MetadataPanel.tsx';

type VisualTab = 'source' | 'residual' | 'ela';
type FrequencyTab = '2d' | '1d';

const VISUAL_TABS: readonly TabOption<VisualTab>[] = [
  { value: 'source', label: 'Source Image' },
  { value: 'residual', label: 'Noise Residual' },
  { value: 'ela', label: 'ELA' },
];

const FREQUENCY_TABS: readonly TabOption<FrequencyTab>[] = [
  { value: '2d', label: '2D Frequency Map' },
  { value: '1d', label: '1D Radial Spectrum' },
];

const CHANNEL_OPTIONS: readonly { value: FftChannel; label: string }[] = [
  { value: 'green', label: 'Green' },
  { value: 'luminance', label: 'Luminance' },
  { value: 'red', label: 'Red' },
  { value: 'blue', label: 'Blue' },
];

const RESOLUTION_OPTIONS: readonly { value: ProcessingResolution; label: string }[] = [
  { value: 'original', label: 'Original' },
  { value: 2048, label: '2048px' },
  { value: 1024, label: '1024px' },
];

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatImageType(mimeType: string, filename: string): string {
  if (mimeType === 'image/jpeg') return 'JPEG';
  if (mimeType === 'image/png') return 'PNG';
  if (mimeType === 'image/webp') return 'WebP';
  const ext = filename.split('.').pop()?.toUpperCase();
  return ext || 'IMAGE';
}

export function ScannerPage() {
  const {
    session,
    isAnalyzing,
    error,
    setFftChannel,
    setProcessingResolution,
    clearPerformanceWarning,
    clearError,
  } = useImageSession();

  const [visualTab, setVisualTab] = useState<VisualTab>('source');
  const [frequencyTab, setFrequencyTab] = useState<FrequencyTab>('2d');

  if (!session) {
    return (
      <div className="mx-auto max-w-6xl">
        <h1 className="text-2xl font-bold tracking-tight text-scanner">
          The Scanner: Spectral &amp; Forensic Analysis
        </h1>
        <EmptyImageGuard />
      </div>
    );
  }

  const sizeLabel = formatBytes(session.fileSize);
  const formatLabel = formatImageType(session.mimeType, session.filename);

  return (
    <div className="mx-auto max-w-7xl space-y-5">
      {/* Header + Processing Resolution Control */}
      <header className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-scanner">
            The Scanner: Spectral &amp; Forensic Analysis
          </h1>
          <p className="mt-1 font-mono text-xs text-slate-400">
            {session.filename} • {session.width}×{session.height} • {sizeLabel} • {formatLabel}
            {isAnalyzing && ' • Analyzing…'}
          </p>
        </div>

        <div className="flex items-center gap-2 rounded-lg border border-border bg-surface px-3 py-1.5">
          <label
            htmlFor="scanner-resolution"
            className="text-xs font-medium text-slate-300"
          >
            Processing Resolution
          </label>
          <select
            id="scanner-resolution"
            value={String(session.processingResolution)}
            onChange={(e) => {
              const raw = e.target.value;
              const next: ProcessingResolution =
                raw === 'original' ? 'original' : (Number(raw) as 2048 | 1024);
              void setProcessingResolution(next);
            }}
            className="rounded border border-border-strong bg-bg px-2 py-1 font-mono text-xs text-slate-100 focus:border-scanner focus:outline-none"
          >
            {RESOLUTION_OPTIONS.map((opt) => (
              <option key={String(opt.value)} value={String(opt.value)}>
                {opt.label}
              </option>
            ))}
          </select>
        </div>
      </header>

      {/* Non-blocking banners */}
      {session.performanceWarning && (
        <ToastBanner
          variant="warning"
          message={session.performanceWarning}
          onDismiss={clearPerformanceWarning}
        />
      )}
      {error && (
        <ToastBanner variant="error" message={error} onDismiss={clearError} />
      )}

      {/* 2×2 Bento Grid */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
        {/* Panel 1 (Row 1, Col 1): Visual Inspection */}
        <section className="flex flex-col gap-3 rounded-xl border border-border bg-surface p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-semibold text-slate-100">
              Visual Inspection
            </h2>
            <SegmentedTabs
              options={VISUAL_TABS}
              value={visualTab}
              onChange={setVisualTab}
              ariaLabel="Visual inspection mode"
            />
          </div>

          <div className="flex aspect-square max-h-[380px] w-full items-center justify-center overflow-hidden rounded-lg border border-border bg-bg">
            {visualTab === 'source' && (
              <img
                src={session.previewUrl}
                alt={`Source image ${session.filename}`}
                className="h-full w-full object-contain"
              />
            )}

            {visualTab === 'residual' &&
              (session.noiseResidualUrl ? (
                <img
                  src={session.noiseResidualUrl}
                  alt="Amplified high-pass noise residual"
                  className="h-full w-full object-contain"
                />
              ) : (
                <span className="font-mono text-xs text-slate-400">
                  Computing noise residual…
                </span>
              ))}

            {visualTab === 'ela' &&
              (session.elaUrl ? (
                <img
                  src={session.elaUrl}
                  alt="Error Level Analysis map"
                  className="h-full w-full object-contain"
                />
              ) : (
                <span className="font-mono text-xs text-slate-400">
                  Computing Error Level Analysis…
                </span>
              ))}
          </div>

          {visualTab === 'source' && (
            <p className="font-mono text-[11px] text-slate-400">
              Resolution: {session.width}×{session.height} • {sizeLabel} • {formatLabel}
            </p>
          )}
          {visualTab === 'residual' && (
            <p className="text-xs text-slate-400">
              Real camera photos show textured sensor grain; AI images often exhibit unnaturally flat noise floors.
            </p>
          )}
          {visualTab === 'ela' && (
            <p className="text-xs text-slate-400">
              Error Level Analysis (JPEG q=90, 15× diff) highlights compression inconsistencies, pasted regions, and watermarks.
            </p>
          )}
        </section>

        {/* Panel 2 (Row 1, Col 2): 3D Topology (Noise) */}
        <section className="flex flex-col gap-3 rounded-xl border border-border bg-surface p-4">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-sm font-semibold text-slate-100">
              3D Topology (Noise)
            </h2>
            <span className="font-mono text-[11px] text-slate-400">
              Viridis • 128×128
            </span>
          </div>

          <Spectrum3DLazy
            magnitude={session.fftMagnitude}
            width={session.width}
            height={session.height}
            chartHeight={380}
            title="3D Signal Topology"
          />
        </section>

        {/* Panel 3 (Row 2, Col 1): Frequency Analysis */}
        <section className="flex flex-col gap-3 rounded-xl border border-border bg-surface p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-semibold text-slate-100">
              Frequency Analysis
            </h2>
            <div className="flex flex-wrap items-center gap-2">
              <SegmentedTabs
                options={FREQUENCY_TABS}
                value={frequencyTab}
                onChange={setFrequencyTab}
                ariaLabel="Frequency chart mode"
              />
              <select
                aria-label="FFT Channel"
                value={session.fftChannel}
                onChange={(e) => void setFftChannel(e.target.value as FftChannel)}
                className="rounded-md border border-border-strong bg-bg px-2.5 py-1.5 font-mono text-xs text-slate-100 focus:border-scanner focus:outline-none"
              >
                {CHANNEL_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {frequencyTab === '2d' ? (
            <Spectrum2D
              magnitude={session.fftMagnitude}
              width={session.width}
              height={session.height}
              label={`2D Frequency Map (${session.fftChannel})`}
              className="max-h-[380px]"
            />
          ) : (
            <RadialSpectrumChart
              primary={session.radialProfile}
              primaryLabel={`${session.fftChannel[0].toUpperCase()}${session.fftChannel.slice(1)} Channel`}
              primaryColor="#00ff41"
              height={310}
            />
          )}

          <div className="rounded-lg border border-indigo-500/30 bg-indigo-500/10 px-3 py-2 text-xs text-indigo-200">
            💡 <strong>Bright stars</strong> or <strong>grid patterns</strong> in the spectrum usually indicate AI generation.
          </div>
        </section>

        {/* Panel 4 (Row 2, Col 2): Metadata & Provenance */}
        <section className="flex flex-col gap-3 rounded-xl border border-border bg-surface p-4">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-sm font-semibold text-slate-100">
              Metadata &amp; Provenance
            </h2>
            {session.metadata && (
              <span className="font-mono text-[11px] text-slate-400">
                {session.metadata.length} {session.metadata.length === 1 ? 'tag' : 'tags'}
              </span>
            )}
          </div>

          <MetadataPanel metadata={session.metadata} c2pa={session.c2pa} />
        </section>
      </div>
    </div>
  );
}
