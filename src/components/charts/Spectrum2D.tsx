import { useEffect, useRef } from 'react';
import { spectrumToInfernoRgba } from '../../utils/colormaps.ts';

interface Spectrum2DProps {
  magnitude: Float32Array | null;
  width: number;
  height: number;
  label?: string;
  className?: string;
}

/**
 * Renders a centered 2D FFT log-magnitude spectrum onto an HTML5 `<canvas>`
 * using the 256-entry matplotlib `inferno` colormap on a `#0e1117` frame.
 */
export function Spectrum2D({
  magnitude,
  width,
  height,
  label = '2D Frequency Spectrum',
  className = '',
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

  return (
    <div
      className={[
        'relative flex aspect-square w-full items-center justify-center overflow-hidden rounded-lg border border-border bg-bg',
        className,
      ].join(' ')}
    >
      {magnitude && width > 0 && height > 0 ? (
        <canvas
          ref={canvasRef}
          role="img"
          aria-label={label}
          className="h-full w-full object-contain"
        />
      ) : (
        <span className="font-mono text-xs text-slate-400">
          Computing 2D spectrum…
        </span>
      )}
    </div>
  );
}
