import { useEffect, useMemo, useRef } from 'react';
import Plotly, { type PlotlyConfig, type PlotlyLayout, type PlotlyTrace } from 'plotly.js-gl3d-dist-min';
import { downsampleSpectrum } from '../../engine/analyzer.ts';

interface Spectrum3DProps {
  magnitude: Float32Array | null;
  width: number;
  height: number;
  resolution?: number;
  chartHeight?: number;
  title?: string;
}

/**
 * Interactive WebGL 3D Viridis surface plot rendered via `plotly.js-gl3d-dist-min`.
 * Preserves legacy CounterForensics visual parity:
 * - Viridis colorscale
 * - Projected Z contours with `limegreen` highlight
 * - `Magnitude (dB)` Z-axis
 * - Downsampled to 128×128 grid
 * - Initial camera eye `(1.5, 1.5, 0.8)`
 */
export function Spectrum3D({
  magnitude,
  width,
  height,
  resolution = 128,
  chartHeight = 360,
  title = '3D Signal Topology',
}: Spectrum3DProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);

  const zMatrix = useMemo<number[][] | null>(() => {
    if (!magnitude || width <= 0 || height <= 0 || magnitude.length !== width * height) {
      return null;
    }

    const ds = downsampleSpectrum(magnitude, width, height, resolution);
    const rows: number[][] = new Array(ds.height);
    for (let y = 0; y < ds.height; y++) {
      const row = new Array<number>(ds.width);
      const offset = y * ds.width;
      for (let x = 0; x < ds.width; x++) {
        const val = ds.data[offset + x];
        row[x] = Number.isFinite(val) ? val : 0;
      }
      rows[y] = row;
    }
    return rows;
  }, [magnitude, width, height, resolution]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el || !zMatrix) return;

    const traces: PlotlyTrace[] = [
      {
        type: 'surface',
        z: zMatrix,
        colorscale: 'Viridis',
        showscale: false,
        contours: {
          z: {
            show: true,
            usecolormap: true,
            highlightcolor: 'limegreen',
            project: { z: true },
          },
        },
        hovertemplate: 'X: %{x}<br>Y: %{y}<br>Magnitude: %{z:.1f} dB<extra></extra>',
      },
    ];

    const layout: PlotlyLayout = {
      title: {
        text: title,
        x: 0.02,
        font: {
          color: '#cbd5e1',
          size: 12,
          family: 'Inter, ui-sans-serif, sans-serif',
        },
      },
      autosize: true,
      height: chartHeight,
      margin: { l: 8, r: 8, b: 8, t: 36 },
      scene: {
        bgcolor: 'rgba(0,0,0,0)',
        xaxis: {
          title: { text: '' },
          showgrid: false,
          backgroundcolor: 'rgba(0,0,0,0)',
          color: '#94a3b8',
        },
        yaxis: {
          title: { text: '' },
          showgrid: false,
          backgroundcolor: 'rgba(0,0,0,0)',
          color: '#94a3b8',
        },
        zaxis: {
          title: { text: 'Magnitude (dB)' },
          showgrid: true,
          gridcolor: '#262730',
          backgroundcolor: 'rgba(0,0,0,0)',
          color: '#94a3b8',
        },
        camera: {
          eye: { x: 1.5, y: 1.5, z: 0.8 },
        },
      },
      paper_bgcolor: 'rgba(0,0,0,0)',
      plot_bgcolor: 'rgba(0,0,0,0)',
      font: {
        family: 'Inter, ui-sans-serif, sans-serif',
        color: '#e2e8f0',
        size: 11,
      },
    };

    const config: PlotlyConfig = {
      responsive: true,
      displayModeBar: 'hover',
      displaylogo: false,
      modeBarButtonsToRemove: ['toImage', 'sendDataToCloud'],
    };

    void Plotly.react(el, traces, layout, config);
  }, [zMatrix, chartHeight, title]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(() => {
        if (containerRef.current && containerRef.current.childElementCount > 0) {
          Plotly.Plots.resize(containerRef.current);
        }
      });
      observer.observe(el);
    }

    return () => {
      observer?.disconnect();
      if (el) {
        Plotly.purge(el);
      }
    };
  }, []);

  return (
    <div
      className="relative w-full overflow-hidden rounded-lg border border-border bg-bg"
      style={{ minHeight: chartHeight }}
    >
      {!zMatrix && (
        <div
          className="flex w-full items-center justify-center font-mono text-xs text-slate-400"
          style={{ height: chartHeight }}
        >
          Computing 3D topology…
        </div>
      )}
      <div
        ref={containerRef}
        className={zMatrix ? 'w-full' : 'hidden'}
        style={{ height: chartHeight }}
      />
    </div>
  );
}

export default Spectrum3D;
