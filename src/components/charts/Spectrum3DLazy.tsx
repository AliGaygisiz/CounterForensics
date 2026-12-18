import { lazy, Suspense } from 'react';

const LazySpectrum3D = lazy(() => import('./Spectrum3D.tsx'));

interface Spectrum3DLazyProps {
  magnitude: Float32Array | null;
  width: number;
  height: number;
  resolution?: number;
  chartHeight?: number;
  title?: string;
}

/**
 * Code-split wrapper around `<Spectrum3D />` so `plotly.js-gl3d-dist-min`
 * loads lazily on demand without bloating the initial SPA bundle.
 */
export function Spectrum3DLazy(props: Spectrum3DLazyProps) {
  const height = props.chartHeight ?? 340;

  return (
    <Suspense
      fallback={
        <div
          className="flex w-full flex-col items-center justify-center gap-2 rounded border border-border bg-bg font-mono text-[11px] text-slate-400"
          style={{ height }}
        >
          <span className="h-1 w-24 overflow-hidden rounded bg-border">
            <span className="block h-full w-1/2 animate-pulse bg-cyan-400/70" />
          </span>
          <span>Loading 3D WebGL surface…</span>
        </div>
      }
    >
      <LazySpectrum3D {...props} />
    </Suspense>
  );
}
