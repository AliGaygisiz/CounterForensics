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

  return (
    <div
      ref={containerRef}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerUp}
      className={[
        'relative flex h-full w-full touch-none select-none items-center justify-center overflow-hidden rounded-lg bg-bg',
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

      {/* Labels */}
      <span className="pointer-events-none absolute left-3 top-3 rounded bg-bg/80 px-2 py-0.5 font-mono text-[11px] text-slate-200 backdrop-blur-sm">
        {originalLabel}
      </span>
      <span className="pointer-events-none absolute right-3 top-3 rounded bg-bg/80 px-2 py-0.5 font-mono text-[11px] text-slate-200 backdrop-blur-sm">
        {modifiedLabel}
      </span>

      {/* Divider line + focusable slider handle */}
      <div
        className="pointer-events-none absolute inset-y-0 w-0.5 bg-white/90 shadow-[0_0_8px_rgba(0,0,0,0.8)]"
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
        className="absolute top-1/2 flex h-9 w-9 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full border-2 border-white bg-bg/85 text-xs font-bold text-white shadow-lg backdrop-blur-sm focus:outline-none focus:ring-2 focus:ring-indigo-400"
        style={{ left: `${position}%` }}
      >
        <span aria-hidden="true" className="leading-none tracking-tighter">
          ‹›
        </span>
      </div>
    </div>
  );
}
