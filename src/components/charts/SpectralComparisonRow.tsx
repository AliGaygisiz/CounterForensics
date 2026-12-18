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
 * Full-width expandable spectral comparison shared by The Humanizer and The Faker:
 * - Side-by-side Original Signal vs Modified Signal (2D Inferno + 3D Viridis)
 * - Full-width 1D Radial Power Spectrum overlay comparing both profiles.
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
  modifiedColor = '#a78bfa',
  defaultOpen = true,
}: SpectralComparisonRowProps) {
  return (
    <Accordion title="📉 Spectral Analysis (Comparison)" defaultOpen={defaultOpen}>
      <div className="space-y-6">
        {/* Side-by-side 2D Inferno & 3D Viridis */}
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
          <div className="space-y-3 rounded-lg border border-border bg-bg/50 p-4">
            <h3 className="text-sm font-semibold text-slate-100">
              🔹 Original Signal
            </h3>
            <div className="space-y-3">
              <Spectrum2D
                magnitude={originalMagnitude}
                width={originalWidth}
                height={originalHeight}
                label="Original 2D Frequency Spectrum"
              />
              <Spectrum3DLazy
                magnitude={originalMagnitude}
                width={originalWidth}
                height={originalHeight}
                chartHeight={300}
                title="Original 3D Signal Topology"
              />
            </div>
          </div>

          <div className="space-y-3 rounded-lg border border-border bg-bg/50 p-4">
            <h3 className="text-sm font-semibold text-slate-100">
              🔸 Modified Signal
            </h3>
            <div className="space-y-3">
              <Spectrum2D
                magnitude={modifiedMagnitude}
                width={modifiedWidth}
                height={modifiedHeight}
                label={`${modifiedLabel} 2D Frequency Spectrum`}
              />
              <Spectrum3DLazy
                magnitude={modifiedMagnitude}
                width={modifiedWidth}
                height={modifiedHeight}
                chartHeight={300}
                title={`${modifiedLabel} 3D Signal Topology`}
              />
            </div>
          </div>
        </div>

        {/* Full-width 1D Radial Power Spectrum Overlay */}
        <RadialSpectrumChart
          primary={originalRadial}
          primaryLabel="Original"
          primaryColor="#00ff41"
          secondary={modifiedRadial}
          secondaryLabel={modifiedLabel}
          secondaryColor={modifiedColor}
          height={280}
          title="1D Radial Power Spectrum Overlay (Original vs Modified)"
        />
      </div>
    </Accordion>
  );
}
