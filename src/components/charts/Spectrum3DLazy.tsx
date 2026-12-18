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
  const height = props.chartHeight ?? 360;

  return (
    <Suspense
      fallback={
        <div
          className="flex w-full items-center justify-center rounded-lg border border-border bg-bg font-mono text-xs text-slate-400"
          style={{ height }}
        >
          Loading 3D WebGL surface…
        </div>
      }
    >
      <LazySpectrum3D {...props} />
    </Suspense>
  );
}
