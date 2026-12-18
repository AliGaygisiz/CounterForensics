import { useEffect, useRef } from 'react';
import { spectrumToInfernoRgba } from '../../utils/colormaps.ts';

interface Spectrum2DProps {
  magnitude: Float32Array | null;
  width: number;
  height: number;
  label?: string;
  className?: string;
  showScale?: boolean;
}

const INFERNO_BAR_GRADIENT =
  'linear-gradient(90deg, #000004 0%, #3b0f70 25%, #8c2981 50%, #de4968 70%, #fe9f6d 88%, #fcfdbf 100%)';

/**
 * Renders a centered 2D FFT log-magnitude spectrum onto an HTML5 `<canvas>`
 * using the 256-entry matplotlib `inferno` colormap on a `#0b0d10` frame.
 */
export function Spectrum2D({
  magnitude,
  width,
  height,
  label = '2D Frequency Spectrum',
  className = '',
  showScale = true,
}: Spectrum2DProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    if (!magnitude || width <= 0 || height <= 0 || magnitude.length !== width * height) {
      return;
    }

    canvas.width = width;
    canvas.height = height;

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const rgba = spectrumToInfernoRgba(magnitude, width, height);
    const clamped = new Uint8ClampedArray(rgba.length);
    clamped.set(rgba);
    const imageData = new ImageData(clamped, width, height);
    ctx.putImageData(imageData, 0, 0);
  }, [magnitude, width, height]);

  const hasData = Boolean(magnitude && width > 0 && height > 0);

  return (
    <div className={['flex w-full min-w-0 flex-col overflow-hidden rounded border border-border bg-bg', className].join(' ')}>
      <div className="relative flex aspect-square min-h-0 flex-1 w-full items-center justify-center overflow-hidden bg-bg">
        {hasData ? (
          <canvas
            ref={canvasRef}
            role="img"
            aria-label={label}
            className="h-full w-full object-contain"
          />
        ) : (
          <span className="font-mono text-[11px] text-slate-500">
            Computing 2D spectrum…
          </span>
        )}
        {/* Hairline reticle corner ticks */}
        <span className="pointer-events-none absolute left-1.5 top-1.5 h-2.5 w-2.5 border-l border-t border-cyan-400/40" aria-hidden="true" />
        <span className="pointer-events-none absolute right-1.5 top-1.5 h-2.5 w-2.5 border-r border-t border-cyan-400/40" aria-hidden="true" />
        <span className="pointer-events-none absolute bottom-1.5 left-1.5 h-2.5 w-2.5 border-b border-l border-cyan-400/40" aria-hidden="true" />
        <span className="pointer-events-none absolute bottom-1.5 right-1.5 h-2.5 w-2.5 border-b border-r border-cyan-400/40" aria-hidden="true" />
      </div>

      {showScale && (
        <div className="flex items-center justify-between gap-2 border-t border-border bg-surface/60 px-2 py-1">
          <span className="cf-mono-num text-[9px] uppercase tracking-wider text-slate-500">
            {hasData ? `${width}×${height} FFT` : 'INFERNO'}
          </span>
          <div className="flex items-center gap-1.5">
            <span className="font-mono text-[9px] text-slate-500">LOW</span>
            <span
              className="h-1.5 w-14 rounded-xs border border-border-strong"
              style={{ backgroundImage: INFERNO_BAR_GRADIENT }}
              aria-hidden="true"
            />
            <span className="font-mono text-[9px] text-slate-400">HIGH</span>
          </div>
        </div>
      )}
    </div>
  );
}
