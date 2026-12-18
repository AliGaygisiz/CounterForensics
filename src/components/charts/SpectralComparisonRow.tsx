import { useState } from 'react';
import type { RadialProfile } from '../../engine/types.ts';
import { Accordion } from '../ui/Accordion.tsx';
import { RadialSpectrumChart } from './RadialSpectrumChart.tsx';
import { Spectrum2D } from './Spectrum2D.tsx';
import { Spectrum3DLazy } from './Spectrum3DLazy.tsx';

interface SpectralComparisonRowProps {
  originalMagnitude: Float32Array | null;
  originalWidth: number;
  originalHeight: number;
  originalRadial: RadialProfile | null;
  modifiedMagnitude: Float32Array | null;
  modifiedWidth: number;
  modifiedHeight: number;
  modifiedRadial: RadialProfile | null;
  modifiedLabel?: string;
  modifiedColor?: string;
  defaultOpen?: boolean;
}

/**
 * Diff-first spectral comparison shared by The Humanizer and The Faker:
 * - Immediate 1D Radial Power Spectrum overlay (Original vs Modified)
 * - Side-by-side Original vs Modified 2D Inferno spectra
 * - On-demand lazy 3D Plotly Viridis topology comparison (avoids eager dual WebGL contexts)
 */
export function SpectralComparisonRow({
  originalMagnitude,
  originalWidth,
  originalHeight,
  originalRadial,
  modifiedMagnitude,
  modifiedWidth,
  modifiedHeight,
  modifiedRadial,
  modifiedLabel = 'Modified',
  modifiedColor = '#f59e0b',
  defaultOpen = true,
}: SpectralComparisonRowProps) {
  const [show3D, setShow3D] = useState(false);

  return (
    <Accordion
      title="Spectral Analysis (Comparison)"
      defaultOpen={defaultOpen}
      variant="flush"
      badge="DIFF"
    >
      <div className="space-y-4">
        {/* Diff-first: 1D overlay + side-by-side 2D Inferno */}
        <div className="grid grid-cols-1 gap-4 xl:grid-cols-[1.15fr_1fr]">
          <RadialSpectrumChart
            primary={originalRadial}
            primaryLabel="Original"
            primaryColor="#22d3ee"
            secondary={modifiedRadial}
            secondaryLabel={modifiedLabel}
            secondaryColor={modifiedColor}
            height={250}
            title="1D Radial Power Spectrum Overlay (Original vs Modified)"
          />

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="min-w-0 space-y-1.5">
              <div className="flex items-center justify-between font-mono text-[10px]">
                <span className="uppercase tracking-wider text-cyan-300">Original 2D</span>
                <span className="cf-mono-num text-slate-500">
                  {originalWidth}×{originalHeight}
                </span>
              </div>
              <Spectrum2D
                magnitude={originalMagnitude}
                width={originalWidth}
                height={originalHeight}
                label="Original 2D Frequency Spectrum"
              />
            </div>

            <div className="min-w-0 space-y-1.5">
              <div className="flex items-center justify-between font-mono text-[10px]">
                <span className="uppercase tracking-wider" style={{ color: modifiedColor }}>
                  {modifiedLabel} 2D
                </span>
                <span className="cf-mono-num text-slate-500">
                  {modifiedWidth > 0 ? `${modifiedWidth}×${modifiedHeight}` : '—'}
                </span>
              </div>
              <Spectrum2D
                magnitude={modifiedMagnitude}
                width={modifiedWidth}
                height={modifiedHeight}
                label={`${modifiedLabel} 2D Frequency Spectrum`}
              />
            </div>
          </div>
        </div>

        {/* Lazy 3D Plotly Surface Comparison Toggle */}
        <div className="rounded border border-border bg-bg/60">
          <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
            <div className="flex items-center gap-2 font-mono text-[10px] uppercase tracking-wider text-slate-300">
              <span>3D Signal Topology</span>
              <span className="rounded border border-border-strong bg-surface px-1.5 py-0.5 text-[9px] text-slate-400">
                WebGL · Viridis · 128×128
              </span>
            </div>
            <button
              type="button"
              onClick={() => setShow3D((prev) => !prev)}
              className="cursor-pointer rounded border border-border-strong bg-surface px-2.5 py-1 font-mono text-[10px] font-medium text-cyan-300 transition-colors hover:border-cyan-400/60 hover:text-cyan-200"
            >
              {show3D ? 'Hide 3D Surfaces' : 'Load 3D Surfaces'}
            </button>
          </div>

          {show3D && (
            <div className="grid grid-cols-1 gap-3 border-t border-border p-3 lg:grid-cols-2">
              <div className="min-w-0 space-y-1.5">
                <p className="font-mono text-[10px] uppercase tracking-wider text-cyan-300">
                  Original Signal
                </p>
                <Spectrum3DLazy
                  magnitude={originalMagnitude}
                  width={originalWidth}
                  height={originalHeight}
                  chartHeight={290}
                  title="Original 3D Signal Topology"
                />
              </div>

              <div className="min-w-0 space-y-1.5">
                <p
                  className="font-mono text-[10px] uppercase tracking-wider"
                  style={{ color: modifiedColor }}
                >
                  {modifiedLabel} Signal
                </p>
                <Spectrum3DLazy
                  magnitude={modifiedMagnitude}
                  width={modifiedWidth}
                  height={modifiedHeight}
                  chartHeight={290}
                  title={`${modifiedLabel} 3D Signal Topology`}
                />
              </div>
            </div>
          )}
        </div>
      </div>
    </Accordion>
  );
}
