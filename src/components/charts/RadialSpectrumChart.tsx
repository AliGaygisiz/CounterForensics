import { useMemo, useState } from 'react';
import type { RadialProfile } from '../../engine/types.ts';

interface RadialSpectrumChartProps {
  primary: RadialProfile | null;
  primaryLabel?: string;
  primaryColor?: string;
  secondary?: RadialProfile | null;
  secondaryLabel?: string;
  secondaryColor?: string;
  height?: number;
  title?: string;
}

const VIEW_W = 640;
const PAD_LEFT = 56;
const PAD_RIGHT = 20;
const PAD_TOP = 24;
const PAD_BOTTOM = 42;

function buildPath(
  profile: RadialProfile,
  toX: (freq: number) => number,
  toY: (mag: number) => number,
): string {
  const { frequencies, magnitudes } = profile;
  const parts: string[] = [];
  for (let i = 0; i < frequencies.length; i++) {
    const f = frequencies[i];
    const m = magnitudes[i];
    if (!Number.isFinite(f) || !Number.isFinite(m)) continue;
    parts.push(`${parts.length === 0 ? 'M' : 'L'}${toX(f).toFixed(2)},${toY(m).toFixed(2)}`);
  }
  return parts.join(' ');
}

function buildAreaPath(
  profile: RadialProfile,
  toX: (freq: number) => number,
  toY: (mag: number) => number,
  baselineY: number,
): string {
  const { frequencies, magnitudes } = profile;
  const lineParts: string[] = [];
  let firstX: number | null = null;
  let lastX: number | null = null;

  for (let i = 0; i < frequencies.length; i++) {
    const f = frequencies[i];
    const m = magnitudes[i];
    if (!Number.isFinite(f) || !Number.isFinite(m)) continue;
    const x = toX(f);
    const y = toY(m);
    if (firstX === null) firstX = x;
    lastX = x;
    lineParts.push(`${lineParts.length === 0 ? 'M' : 'L'}${x.toFixed(2)},${y.toFixed(2)}`);
  }

  if (lineParts.length === 0 || firstX === null || lastX === null) {
    return '';
  }

  return `${lineParts.join(' ')} L${lastX.toFixed(2)},${baselineY.toFixed(2)} L${firstX.toFixed(2)},${baselineY.toFixed(2)} Z`;
}

/**
 * Responsive SVG chart plotting the 1D azimuthal radial power spectrum
 * (normalized spatial frequency `0.0 -> 1.0` vs mean log-magnitude in dB).
 * Supports single-series mode (Scanner) and dual overlay mode (Comparison Row).
 */
export function RadialSpectrumChart({
  primary,
  primaryLabel = 'Original',
  primaryColor = '#00ff41',
  secondary = null,
  secondaryLabel = 'Modified',
  secondaryColor = '#a78bfa',
  height = 260,
  title = '1D Azimuthal Radial Power Spectrum',
}: RadialSpectrumChartProps) {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  const viewH = Math.max(200, height);
  const plotW = VIEW_W - PAD_LEFT - PAD_RIGHT;
  const plotH = viewH - PAD_TOP - PAD_BOTTOM;

  const chart = useMemo(() => {
    const allMags: number[] = [];
    const pushMags = (profile: RadialProfile | null) => {
      if (!profile) return;
      for (let i = 0; i < profile.magnitudes.length; i++) {
        const m = profile.magnitudes[i];
        if (Number.isFinite(m)) allMags.push(m);
      }
    };

    pushMags(primary);
    pushMags(secondary);

    if (allMags.length === 0) {
      return null;
    }

    let minY = Math.min(...allMags);
    let maxY = Math.max(...allMags);
    const pad = Math.max(2, (maxY - minY) * 0.1);
    minY = Math.floor(minY - pad);
    maxY = Math.ceil(maxY + pad);
    const ySpan = Math.max(1e-6, maxY - minY);

    const toX = (f: number) => PAD_LEFT + Math.max(0, Math.min(1, f)) * plotW;
    const toY = (m: number) => PAD_TOP + (1 - (m - minY) / ySpan) * plotH;

    const yTicks = 5;
    const yTickValues = Array.from({ length: yTicks }, (_, i) =>
      minY + (ySpan * i) / (yTicks - 1),
    );
    const xTickValues = [0, 0.25, 0.5, 0.75, 1.0];

    return {
      minY,
      maxY,
      toX,
      toY,
      yTickValues,
      xTickValues,
      primaryPath: primary ? buildPath(primary, toX, toY) : '',
      primaryArea: primary ? buildAreaPath(primary, toX, toY, PAD_TOP + plotH) : '',
      secondaryPath: secondary ? buildPath(secondary, toX, toY) : '',
    };
  }, [primary, secondary, plotW, plotH]);

  if (!primary && !secondary) {
    return (
      <div
        className="flex w-full items-center justify-center rounded-lg border border-border bg-bg font-mono text-xs text-slate-400"
        style={{ height: viewH }}
      >
        Computing radial spectrum…
      </div>
    );
  }

  if (!chart) {
    return (
      <div
        className="flex w-full items-center justify-center rounded-lg border border-border bg-bg font-mono text-xs text-slate-400"
        style={{ height: viewH }}
      >
        No radial frequency data available.
      </div>
    );
  }

  const refProfile = primary ?? secondary!;
  const hoverFreq =
    hoverIdx !== null && hoverIdx < refProfile.frequencies.length
      ? refProfile.frequencies[hoverIdx]
      : null;
  const hoverPrimary =
    hoverIdx !== null && primary && hoverIdx < primary.magnitudes.length
      ? primary.magnitudes[hoverIdx]
      : null;
  const hoverSecondary =
    hoverIdx !== null && secondary && hoverIdx < secondary.magnitudes.length
      ? secondary.magnitudes[hoverIdx]
      : null;

  const handleMouseMove = (event: React.MouseEvent<SVGSVGElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    if (rect.width <= 0) return;
    const svgX = ((event.clientX - rect.left) / rect.width) * VIEW_W;
    const fNorm = (svgX - PAD_LEFT) / plotW;
    if (fNorm < 0 || fNorm > 1) {
      setHoverIdx(null);
      return;
    }
    const idx = Math.max(
      0,
      Math.min(refProfile.frequencies.length - 1, Math.round(fNorm * (refProfile.frequencies.length - 1))),
    );
    setHoverIdx(idx);
  };

  return (
    <div className="w-full rounded-lg border border-border bg-bg p-3">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-xs">
        <span className="font-medium text-slate-200">{title}</span>
        <div className="flex items-center gap-3 font-mono text-[11px]">
          {primary && (
            <span className="inline-flex items-center gap-1.5 text-slate-300">
              <span
                className="h-2 w-2 rounded-full"
                style={{ backgroundColor: primaryColor }}
                aria-hidden="true"
              />
              {primaryLabel}
            </span>
          )}
          {secondary && (
            <span className="inline-flex items-center gap-1.5 text-slate-300">
              <span
                className="h-2 w-2 rounded-full"
                style={{ backgroundColor: secondaryColor }}
                aria-hidden="true"
              />
              {secondaryLabel}
            </span>
          )}
        </div>
      </div>

      <svg
        viewBox={`0 0 ${VIEW_W} ${viewH}`}
        className="w-full select-none"
        role="img"
        aria-label={title}
        onMouseMove={handleMouseMove}
        onMouseLeave={() => setHoverIdx(null)}
      >
        {/* Horizontal gridlines & Y ticks */}
        {chart.yTickValues.map((val) => {
          const y = chart.toY(val);
          return (
            <g key={val}>
              <line
                x1={PAD_LEFT}
                y1={y}
                x2={PAD_LEFT + plotW}
                y2={y}
                stroke="#262730"
                strokeWidth="1"
              />
              <text
                x={PAD_LEFT - 8}
                y={y + 4}
                textAnchor="end"
                fill="#94a3b8"
                fontSize="10"
                fontFamily="JetBrains Mono, ui-monospace, monospace"
              >
                {val.toFixed(0)}
              </text>
            </g>
          );
        })}

        {/* Vertical gridlines & X ticks */}
        {chart.xTickValues.map((val) => {
          const x = chart.toX(val);
          return (
            <g key={val}>
              <line
                x1={x}
                y1={PAD_TOP}
                x2={x}
                y2={PAD_TOP + plotH}
                stroke="#262730"
                strokeDasharray="3 3"
                strokeWidth="1"
              />
              <text
                x={x}
                y={PAD_TOP + plotH + 16}
                textAnchor="middle"
                fill="#94a3b8"
                fontSize="10"
                fontFamily="JetBrains Mono, ui-monospace, monospace"
              >
                {val.toFixed(2)}
              </text>
            </g>
          );
        })}

        {/* Axes border */}
        <rect
          x={PAD_LEFT}
          y={PAD_TOP}
          width={plotW}
          height={plotH}
          fill="none"
          stroke="#2d2d3a"
          strokeWidth="1"
        />

        {/* Axis labels */}
        <text
          x={PAD_LEFT + plotW / 2}
          y={viewH - 6}
          textAnchor="middle"
          fill="#cbd5e1"
          fontSize="10"
          fontFamily="Inter, ui-sans-serif, sans-serif"
        >
          Normalized Radial Frequency (0.0 → 1.0 Nyquist)
        </text>
        <text
          x={14}
          y={PAD_TOP + plotH / 2}
          textAnchor="middle"
          fill="#cbd5e1"
          fontSize="10"
          fontFamily="Inter, ui-sans-serif, sans-serif"
          transform={`rotate(-90 14 ${PAD_TOP + plotH / 2})`}
        >
          Magnitude (dB)
        </text>

        {/* Subtle area fill for single-series mode */}
        {!secondary && chart.primaryArea && (
          <path d={chart.primaryArea} fill={primaryColor} fillOpacity="0.1" />
        )}

        {/* Primary curve */}
        {chart.primaryPath && (
          <path
            d={chart.primaryPath}
            fill="none"
            stroke={primaryColor}
            strokeWidth="2"
            strokeLinejoin="round"
            strokeLinecap="round"
          />
        )}

        {/* Secondary comparison curve */}
        {chart.secondaryPath && (
          <path
            d={chart.secondaryPath}
            fill="none"
            stroke={secondaryColor}
            strokeWidth="2"
            strokeDasharray="6 3"
            strokeLinejoin="round"
            strokeLinecap="round"
          />
        )}

        {/* Interactive hover crosshair */}
        {hoverFreq !== null && (
          <g>
            <line
              x1={chart.toX(hoverFreq)}
              y1={PAD_TOP}
              x2={chart.toX(hoverFreq)}
              y2={PAD_TOP + plotH}
              stroke="#64748b"
              strokeWidth="1"
              strokeDasharray="2 2"
            />
            {hoverPrimary !== null && Number.isFinite(hoverPrimary) && (
              <circle
                cx={chart.toX(hoverFreq)}
                cy={chart.toY(hoverPrimary)}
                r="4"
                fill={primaryColor}
                stroke="#0e1117"
                strokeWidth="1.5"
              />
            )}
            {hoverSecondary !== null && Number.isFinite(hoverSecondary) && (
              <circle
                cx={chart.toX(hoverFreq)}
                cy={chart.toY(hoverSecondary)}
                r="4"
                fill={secondaryColor}
                stroke="#0e1117"
                strokeWidth="1.5"
              />
            )}
          </g>
        )}
      </svg>

      {/* Hover readout bar */}
      <div className="mt-1 flex min-h-4 flex-wrap items-center justify-between gap-2 font-mono text-[11px] text-slate-400">
        {hoverFreq !== null ? (
          <>
            <span>Freq: {hoverFreq.toFixed(3)}</span>
            <div className="flex items-center gap-3">
              {hoverPrimary !== null && Number.isFinite(hoverPrimary) && (
                <span style={{ color: primaryColor }}>
                  {primaryLabel}: {hoverPrimary.toFixed(1)} dB
                </span>
              )}
              {hoverSecondary !== null && Number.isFinite(hoverSecondary) && (
                <span style={{ color: secondaryColor }}>
                  {secondaryLabel}: {hoverSecondary.toFixed(1)} dB
                </span>
              )}
            </div>
          </>
        ) : (
          <span>Hover chart to inspect frequency bins (dB).</span>
        )}
      </div>
    </div>
  );
}
