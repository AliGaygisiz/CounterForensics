import { useState, type ReactNode } from 'react';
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
type DockPreset = 'split' | 'spectral' | 'metadata';
type PaneId = 'visual' | 'frequency' | 'radial' | 'topology3d' | 'metadata';

const VISUAL_TABS: readonly TabOption<VisualTab>[] = [
  { value: 'source', label: 'Source Image' },
  { value: 'residual', label: 'Noise Residual' },
  { value: 'ela', label: 'ELA' },
];

const FREQUENCY_TABS: readonly TabOption<FrequencyTab>[] = [
  { value: '2d', label: '2D Frequency Map' },
  { value: '1d', label: '1D Radial Spectrum' },
];

const DOCK_PRESETS: readonly TabOption<DockPreset>[] = [
  { value: 'split', label: 'Split' },
  { value: 'spectral', label: 'Spectral' },
  { value: 'metadata', label: 'Metadata' },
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

interface DockPaneProps {
  title: string;
  tag?: string;
  actions?: ReactNode;
  isExpanded: boolean;
  onToggleExpand: () => void;
  className?: string;
  children: ReactNode;
}

function DockPane({
  title,
  tag,
  actions,
  isExpanded,
  onToggleExpand,
  className = '',
  children,
}: DockPaneProps) {
  return (
    <section
      className={[
        'flex min-w-0 flex-col overflow-hidden rounded-md border border-border bg-surface',
        className,
      ].join(' ')}
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-surface-elevated/70 px-3 py-1.5">
        <div className="flex min-w-0 items-center gap-2">
          <h2 className="truncate font-mono text-[10px] font-semibold uppercase tracking-wider text-slate-200">
            {title}
          </h2>
          {tag && (
            <span className="cf-mono-num shrink-0 rounded border border-border bg-bg px-1.5 py-0.5 text-[9px] text-slate-400">
              {tag}
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {actions}
          <button
            type="button"
            onClick={onToggleExpand}
            title={isExpanded ? 'Restore workbench grid' : `Maximize ${title}`}
            aria-label={isExpanded ? `Restore ${title}` : `Maximize ${title}`}
            className="cursor-pointer rounded border border-border bg-bg p-1 text-slate-400 transition-colors hover:border-cyan-400/50 hover:text-cyan-300"
          >
            {isExpanded ? (
              <svg viewBox="0 0 14 14" className="h-3 w-3" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden="true">
                <path d="M5 1.5V5H1.5M9 12.5V9h3.5M12.5 5H9V1.5M1.5 9H5v3.5" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            ) : (
              <svg viewBox="0 0 14 14" className="h-3 w-3" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden="true">
                <path d="M1.5 5V1.5H5M9 1.5h3.5V5M12.5 9v3.5H9M5 12.5H1.5V9" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            )}
          </button>
        </div>
      </div>

      <div className="flex min-h-0 flex-1 flex-col gap-2.5 p-3">{children}</div>
    </section>
  );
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
  const [dockPreset, setDockPreset] = useState<DockPreset>('split');
  const [expandedPane, setExpandedPane] = useState<PaneId | null>(null);
  const [show3D, setShow3D] = useState(true);

  if (!session) {
    return (
      <div className="mx-auto max-w-6xl px-4 py-8">
        <h1 className="text-xl font-semibold tracking-tight text-cyan-300">
          The Scanner: Spectral &amp; Forensic Analysis
        </h1>
        <EmptyImageGuard />
      </div>
    );
  }

  const sizeLabel = formatBytes(session.fileSize);
  const formatLabel = formatImageType(session.mimeType, session.filename);
  const isRescaled =
    session.width !== session.originalWidth || session.height !== session.originalHeight;

  const toggleExpand = (pane: PaneId) => {
    setExpandedPane((prev) => (prev === pane ? null : pane));
  };

  const handleDockPresetChange = (next: DockPreset) => {
    setExpandedPane(null);
    setDockPreset(next);
  };

  const showPane = (pane: PaneId): boolean => {
    if (expandedPane) return expandedPane === pane;
    if (dockPreset === 'split') {
      if (pane === 'topology3d') return show3D;
      return true;
    }
    if (dockPreset === 'spectral') {
      if (pane === 'topology3d') return show3D;
      return pane === 'frequency' || pane === 'radial';
    }
    return pane === 'visual' || pane === 'metadata';
  };

  const paneSpanClass = (pane: PaneId): string => {
    if (expandedPane === pane) return 'lg:col-span-12';
    if (dockPreset === 'spectral') {
      if (pane === 'frequency') return show3D ? 'lg:col-span-5' : 'lg:col-span-12';
      if (pane === 'topology3d') return 'lg:col-span-7';
      return 'lg:col-span-12';
    }
    if (dockPreset === 'metadata') {
      if (pane === 'visual') return 'lg:col-span-5';
      return 'lg:col-span-7';
    }
    // Split default balanced workbench
    if (pane === 'visual') return show3D ? 'lg:col-span-4' : 'lg:col-span-6';
    if (pane === 'frequency') return show3D ? 'lg:col-span-4' : 'lg:col-span-6';
    if (pane === 'topology3d') return 'lg:col-span-4';
    if (pane === 'radial') return 'lg:col-span-6';
    if (pane === 'metadata') return 'lg:col-span-6';
    return 'lg:col-span-6';
  };

  const topologyHeight = expandedPane === 'topology3d' ? 540 : dockPreset === 'spectral' ? 390 : 320;
  const radialHeight = expandedPane === 'radial' ? 380 : dockPreset === 'spectral' ? 240 : 250;

  return (
    <div className="flex w-full min-w-0 flex-col">
      {/* Compact Workbench Control Bar */}
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-border bg-surface px-4 py-2">
        <div className="min-w-0 space-y-0.5">
          <h1 className="truncate text-sm font-semibold tracking-tight text-cyan-300">
            The Scanner: Spectral &amp; Forensic Analysis
          </h1>
          <div className="cf-mono-num flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[10px] text-slate-400">
            <span className="max-w-[200px] truncate text-slate-200">{session.filename}</span>
            <span className="text-border-strong">•</span>
            <span>
              {session.width}×{session.height}
              {isRescaled && (
                <span className="ml-1 text-slate-500">
                  (orig {session.originalWidth}×{session.originalHeight})
                </span>
              )}
            </span>
            <span className="text-border-strong">•</span>
            <span>{sizeLabel}</span>
            <span className="text-border-strong">•</span>
            <span className="text-slate-300">{formatLabel}</span>
            {isAnalyzing && (
              <>
                <span className="text-border-strong">•</span>
                <span className="text-amber-300">Analyzing…</span>
              </>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {/* Dock layout presets */}
          <SegmentedTabs
            options={DOCK_PRESETS}
            value={dockPreset}
            onChange={handleDockPresetChange}
            ariaLabel="Workbench layout"
          />

          {/* 3D WebGL Dock Toggle */}
          <button
            type="button"
            onClick={() => {
              if (expandedPane === 'topology3d') setExpandedPane(null);
              setShow3D((prev) => !prev);
            }}
            className={[
              'cursor-pointer rounded border px-2 py-1 font-mono text-[10px] font-medium transition-colors',
              show3D
                ? 'border-cyan-500/40 bg-cyan-500/10 text-cyan-200'
                : 'border-border-strong bg-bg text-slate-400 hover:text-slate-200',
            ].join(' ')}
          >
            3D {show3D ? 'ON' : 'OFF'}
          </button>

          <span className="hidden h-4 w-px bg-border sm:inline-block" aria-hidden="true" />

          {/* FFT Channel Selector */}
          <div className="flex items-center gap-1.5 rounded border border-border bg-bg px-2 py-1">
            <span className="font-mono text-[10px] uppercase tracking-wider text-slate-500">
              CH
            </span>
            <select
              aria-label="FFT Channel"
              value={session.fftChannel}
              onChange={(e) => void setFftChannel(e.target.value as FftChannel)}
              className="cf-mono-num cursor-pointer bg-transparent text-[11px] text-slate-100 focus:outline-none"
            >
              {CHANNEL_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value} className="bg-surface text-slate-100">
                  {opt.label}
                </option>
              ))}
            </select>
          </div>

          {/* Processing Resolution Control */}
          <div className="flex items-center gap-1.5 rounded border border-border bg-bg px-2 py-1">
            <label
              htmlFor="scanner-resolution"
              className="font-mono text-[10px] uppercase tracking-wider text-slate-500"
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
              className="cf-mono-num cursor-pointer bg-transparent text-[11px] text-cyan-300 focus:outline-none"
            >
              {RESOLUTION_OPTIONS.map((opt) => (
                <option key={String(opt.value)} value={String(opt.value)} className="bg-surface text-slate-100">
                  {opt.label}
                </option>
              ))}
            </select>
          </div>
        </div>
      </header>

      {/* Non-blocking banners */}
      {(session.performanceWarning || error) && (
        <div className="space-y-2 border-b border-border bg-bg px-4 py-2">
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
        </div>
      )}

      {/* Dockable Workbench Grid */}
      <div className="grid grid-cols-1 gap-3 p-3 lg:grid-cols-12">
        {/* Pane 1: Visual Inspection */}
        {showPane('visual') && (
          <DockPane
            title="Visual Inspection"
            tag={visualTab.toUpperCase()}
            isExpanded={expandedPane === 'visual'}
            onToggleExpand={() => toggleExpand('visual')}
            className={paneSpanClass('visual')}
            actions={
              <SegmentedTabs
                options={VISUAL_TABS}
                value={visualTab}
                onChange={setVisualTab}
                ariaLabel="Visual inspection mode"
              />
            }
          >
            <div
              className={[
                'cf-viewport-bg relative flex w-full items-center justify-center overflow-hidden rounded border border-border',
                expandedPane === 'visual' ? 'h-[62vh] min-h-[380px]' : 'aspect-square max-h-[340px]',
              ].join(' ')}
            >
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
                  <span className="font-mono text-[11px] text-slate-500">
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
                  <span className="font-mono text-[11px] text-slate-500">
                    Computing Error Level Analysis…
                  </span>
                ))}

              {/* Subtle corner ticks */}
              <span className="pointer-events-none absolute left-1.5 top-1.5 h-2.5 w-2.5 border-l border-t border-slate-500/40" aria-hidden="true" />
              <span className="pointer-events-none absolute right-1.5 top-1.5 h-2.5 w-2.5 border-r border-t border-slate-500/40" aria-hidden="true" />
              <span className="pointer-events-none absolute bottom-1.5 left-1.5 h-2.5 w-2.5 border-b border-l border-slate-500/40" aria-hidden="true" />
              <span className="pointer-events-none absolute bottom-1.5 right-1.5 h-2.5 w-2.5 border-b border-r border-slate-500/40" aria-hidden="true" />
            </div>

            {visualTab === 'source' && (
              <p className="cf-mono-num text-[10px] text-slate-400">
                Resolution: {session.width}×{session.height} • {sizeLabel} • {formatLabel}
              </p>
            )}
            {visualTab === 'residual' && (
              <p className="text-[11px] leading-snug text-slate-400">
                Real camera photos show textured sensor grain; AI images often exhibit unnaturally flat noise floors.
              </p>
            )}
            {visualTab === 'ela' && (
              <p className="text-[11px] leading-snug text-slate-400">
                Error Level Analysis (JPEG q=90, 15× diff) highlights compression inconsistencies, pasted regions, and watermarks.
              </p>
            )}
          </DockPane>
        )}

        {/* Pane 2: Frequency Analysis (2D Inferno / 1D toggle) */}
        {showPane('frequency') && (
          <DockPane
            title="Frequency Analysis"
            tag={session.fftChannel.toUpperCase()}
            isExpanded={expandedPane === 'frequency'}
            onToggleExpand={() => toggleExpand('frequency')}
            className={paneSpanClass('frequency')}
            actions={
              <SegmentedTabs
                options={FREQUENCY_TABS}
                value={frequencyTab}
                onChange={setFrequencyTab}
                ariaLabel="Frequency chart mode"
              />
            }
          >
            {frequencyTab === '2d' ? (
              <Spectrum2D
                magnitude={session.fftMagnitude}
                width={session.width}
                height={session.height}
                label={`2D Frequency Map (${session.fftChannel})`}
                className={expandedPane === 'frequency' ? 'max-h-[64vh]' : 'max-h-[340px]'}
              />
            ) : (
              <RadialSpectrumChart
                primary={session.radialProfile}
                primaryLabel={`${session.fftChannel[0].toUpperCase()}${session.fftChannel.slice(1)} Channel`}
                primaryColor="#22d3ee"
                height={expandedPane === 'frequency' ? 380 : 265}
              />
            )}

            <div className="rounded border border-amber-500/25 border-l-2 border-l-amber-400 bg-amber-500/[0.05] px-2.5 py-1.5 text-[11px] text-amber-200/90">
              <strong className="font-medium text-amber-300">Bright stars</strong> or{' '}
              <strong className="font-medium text-amber-300">grid patterns</strong> in the spectrum usually indicate AI generation.
            </div>
          </DockPane>
        )}

        {/* Pane 3: 3D Topology (Lazy Plotly WebGL) */}
        {showPane('topology3d') && (
          <DockPane
            title="3D Topology (Noise)"
            tag="Viridis · 128×128"
            isExpanded={expandedPane === 'topology3d'}
            onToggleExpand={() => toggleExpand('topology3d')}
            className={paneSpanClass('topology3d')}
          >
            <Spectrum3DLazy
              magnitude={session.fftMagnitude}
              width={session.width}
              height={session.height}
              chartHeight={topologyHeight}
              title="3D Signal Topology"
            />
            <p className="cf-mono-num text-[10px] text-slate-500">
              Drag to orbit · Scroll to zoom · Projected Z contours highlighted
            </p>
          </DockPane>
        )}

        {/* Pane 4: Dedicated 1D Radial Spectrum Pane */}
        {showPane('radial') && (
          <DockPane
            title="1D Radial Power Spectrum"
            tag={`${session.fftChannel.toUpperCase()} · dB`}
            isExpanded={expandedPane === 'radial'}
            onToggleExpand={() => toggleExpand('radial')}
            className={paneSpanClass('radial')}
          >
            <RadialSpectrumChart
              primary={session.radialProfile}
              primaryLabel={`${session.fftChannel[0].toUpperCase()}${session.fftChannel.slice(1)} Channel`}
              primaryColor="#22d3ee"
              height={radialHeight}
              title="1D Azimuthal Radial Power Spectrum"
            />
          </DockPane>
        )}

        {/* Pane 5: Metadata & Provenance */}
        {showPane('metadata') && (
          <DockPane
            title="Metadata & Provenance"
            tag={
              session.metadata
                ? `${session.metadata.length} ${session.metadata.length === 1 ? 'tag' : 'tags'}`
                : 'SCANNING'
            }
            isExpanded={expandedPane === 'metadata'}
            onToggleExpand={() => toggleExpand('metadata')}
            className={paneSpanClass('metadata')}
          >
            <MetadataPanel
              metadata={session.metadata}
              c2pa={session.c2pa}
              maxHeightClass={
                expandedPane === 'metadata' || dockPreset === 'metadata'
                  ? 'max-h-[580px]'
                  : 'max-h-[300px]'
              }
            />
          </DockPane>
        )}
      </div>
    </div>
  );
}
