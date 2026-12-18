import {
  useCallback,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
} from 'react';

interface ImageCompareSliderProps {
  originalSrc: string;
  modifiedSrc: string;
  originalLabel?: string;
  modifiedLabel?: string;
  originalAlt?: string;
  modifiedAlt?: string;
  initialPosition?: number;
  className?: string;
  accent?: 'cyan' | 'amber';
}

function clampPercent(value: number): number {
  if (!Number.isFinite(value)) return 50;
  return Math.max(0, Math.min(100, value));
}

/**
 * Pointer-, touch-, and keyboard-accessible curtain swipe comparison slider
 * rendering `Original` (left) vs `Result` (right).
 */
export function ImageCompareSlider({
  originalSrc,
  modifiedSrc,
  originalLabel = 'Original',
  modifiedLabel = 'Result',
  originalAlt = 'Original image',
  modifiedAlt = 'Processed image',
  initialPosition = 50,
  className = '',
  accent = 'cyan',
}: ImageCompareSliderProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const draggingRef = useRef(false);
  const [position, setPosition] = useState<number>(() => clampPercent(initialPosition));

  const updateFromClientX = useCallback((clientX: number) => {
    const el = containerRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0) return;
    const pct = ((clientX - rect.left) / rect.width) * 100;
    setPosition(clampPercent(pct));
  }, []);

  const handlePointerDown = useCallback(
    (e: PointerEvent<HTMLDivElement>) => {
      draggingRef.current = true;
      e.currentTarget.setPointerCapture(e.pointerId);
      updateFromClientX(e.clientX);
    },
    [updateFromClientX],
  );

  const handlePointerMove = useCallback(
    (e: PointerEvent<HTMLDivElement>) => {
      if (!draggingRef.current) return;
      updateFromClientX(e.clientX);
    },
    [updateFromClientX],
  );

  const handlePointerUp = useCallback((e: PointerEvent<HTMLDivElement>) => {
    if (!draggingRef.current) return;
    draggingRef.current = false;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
  }, []);

  const handleKeyDown = useCallback((e: KeyboardEvent<HTMLDivElement>) => {
    const step = e.shiftKey ? 10 : 2;
    if (e.key === 'ArrowLeft') {
      e.preventDefault();
      setPosition((prev) => clampPercent(prev - step));
    } else if (e.key === 'ArrowRight') {
      e.preventDefault();
      setPosition((prev) => clampPercent(prev + step));
    } else if (e.key === 'Home') {
      e.preventDefault();
      setPosition(0);
    } else if (e.key === 'End') {
      e.preventDefault();
      setPosition(100);
    }
  }, []);

  const roundedPosition = Math.round(position);
  const lineColor = accent === 'amber' ? 'bg-amber-400' : 'bg-cyan-400';
  const handleBorder = accent === 'amber' ? 'border-amber-400 focus:ring-amber-400/50' : 'border-cyan-400 focus:ring-cyan-400/50';
  const modLabelClass =
    accent === 'amber'
      ? 'border-amber-500/40 text-amber-200'
      : 'border-cyan-500/40 text-cyan-200';

  return (
    <div
      ref={containerRef}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerUp}
      className={[
        'cf-viewport-bg relative flex h-full w-full touch-none select-none items-center justify-center overflow-hidden',
        'cursor-ew-resize',
        className,
      ].join(' ')}
    >
      {/* Right / Modified base layer */}
      <img
        src={modifiedSrc}
        alt={modifiedAlt}
        draggable={false}
        className="pointer-events-none h-full w-full object-contain"
      />

      {/* Left / Original clipped overlay */}
      <div
        className="pointer-events-none absolute inset-0 overflow-hidden"
        style={{ clipPath: `inset(0 ${100 - position}% 0 0)` }}
      >
        <img
          src={originalSrc}
          alt={originalAlt}
          draggable={false}
          className="h-full w-full object-contain"
        />
      </div>

      {/* Corner forensic labels */}
      <span className="pointer-events-none absolute left-3 top-3 rounded border border-border-strong bg-bg/90 px-2 py-0.5 font-mono text-[10px] font-medium uppercase tracking-wider text-slate-200 backdrop-blur-sm">
        {originalLabel}
      </span>
      <span
        className={[
          'pointer-events-none absolute right-3 top-3 rounded border bg-bg/90 px-2 py-0.5 font-mono text-[10px] font-medium uppercase tracking-wider backdrop-blur-sm',
          modLabelClass,
        ].join(' ')}
      >
        {modifiedLabel}
      </span>

      {/* Live split percentage readout */}
      <span className="cf-mono-num pointer-events-none absolute bottom-3 left-1/2 -translate-x-1/2 rounded border border-border-strong bg-bg/90 px-2 py-0.5 text-[10px] text-slate-300 backdrop-blur-sm">
        {roundedPosition}% / {100 - roundedPosition}%
      </span>

      {/* Divider line + focusable slider handle */}
      <div
        className={[
          'pointer-events-none absolute inset-y-0 w-px opacity-90 shadow-[0_0_8px_rgba(0,0,0,0.9)]',
          lineColor,
        ].join(' ')}
        style={{ left: `${position}%`, transform: 'translateX(-50%)' }}
      />
      <div
        role="slider"
        tabIndex={0}
        aria-label="Compare original and processed image"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={roundedPosition}
        aria-valuetext={`${roundedPosition}% original visible`}
        onKeyDown={handleKeyDown}
        onPointerDown={(e) => {
          e.stopPropagation();
          draggingRef.current = true;
          containerRef.current?.setPointerCapture(e.pointerId);
        }}
        className={[
          'absolute top-1/2 flex h-8 w-8 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded border bg-bg/95 font-mono text-[11px] font-semibold text-slate-100 shadow-lg backdrop-blur-sm focus:outline-none focus:ring-2',
          handleBorder,
        ].join(' ')}
        style={{ left: `${position}%` }}
      >
        <span aria-hidden="true" className="leading-none tracking-tighter">
          ‹›
        </span>
      </div>
    </div>
  );
}
