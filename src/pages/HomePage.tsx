import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
  type DragEvent,
} from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useImageSession } from '../context/ImageSessionContext.tsx';
import { SAMPLE_ASSETS, type SampleAsset } from '../data/samples.ts';
import type { ProcessingResolution } from '../engine/types.ts';
import { SegmentedTabs, type TabOption } from '../components/ui/SegmentedTabs.tsx';
import { ToastBanner } from '../components/ui/ToastBanner.tsx';

const ACCEPTED_EXTENSIONS = ['.jpg', '.jpeg', '.png', '.webp'];
const ACCEPTED_MIME_TYPES = new Set([
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/webp',
]);

type ResolutionOptionValue = 'original' | '2048' | '1024';

const RESOLUTION_OPTIONS: readonly TabOption<ResolutionOptionValue>[] = [
  { value: 'original', label: 'Original' },
  { value: '2048', label: '2048px' },
  { value: '1024', label: '1024px' },
];

const MODULE_SPECS = [
  {
    code: '01',
    to: '/scanner',
    title: 'The Scanner',
    accent: 'text-cyan-300',
    dot: 'bg-cyan-400',
    summary: '2D FFT Inferno, 1D radial profile, lazy 3D topology, ELA, noise residual, EXIF/C2PA.',
  },
  {
    code: '02',
    to: '/humanizer',
    title: 'The Humanizer',
    accent: 'text-sky-300',
    dot: 'bg-sky-400',
    summary: 'Perspective tilt, sub-pixel grid break, RGGB Bayer CFA, radial CA, ISO grain, EXIF.',
  },
  {
    code: '03',
    to: '/faker',
    title: 'The Faker',
    accent: 'text-amber-300',
    dot: 'bg-amber-400',
    summary: 'Hermitian spectral grid, plasticity smoothing, Gemini watermark, AI provenance tags.',
  },
] as const;

function isSupportedImageFile(file: File): boolean {
  if (file.type && ACCEPTED_MIME_TYPES.has(file.type.toLowerCase())) {
    return true;
  }
  const lower = file.name.toLowerCase();
  return ACCEPTED_EXTENSIONS.some((ext) => lower.endsWith(ext));
}

function parseResolutionOption(value: ResolutionOptionValue): ProcessingResolution {
  if (value === '2048') return 2048;
  if (value === '1024') return 1024;
  return 'original';
}

function toResolutionOption(res: ProcessingResolution): ResolutionOptionValue {
  if (res === 2048) return '2048';
  if (res === 1024) return '1024';
  return 'original';
}

export function HomePage() {
  const navigate = useNavigate();
  const {
    session,
    processingResolution,
    isLoading,
    error,
    loadUploadedFile,
    loadSample,
    setProcessingResolution,
    clearPerformanceWarning,
    clearError,
  } = useImageSession();

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [loadingSampleId, setLoadingSampleId] = useState<string | null>(null);
  const [localError, setLocalError] = useState<string | null>(null);

  const activeError = localError ?? error;

  const handleFileSelected = useCallback(
    async (file: File) => {
      setLocalError(null);
      clearError();

      if (!isSupportedImageFile(file)) {
        setLocalError(
          'Unsupported file format. Please choose a .jpg, .jpeg, .png, or .webp image.',
        );
        return;
      }

      try {
        await loadUploadedFile(file);
        navigate('/scanner');
      } catch (err: unknown) {
        const message =
          err instanceof Error ? err.message : 'Unable to load the selected image.';
        setLocalError(message);
      }
    },
    [clearError, loadUploadedFile, navigate],
  );

  const handleFileInputChange = useCallback(
    (event: ChangeEvent<HTMLInputElement>) => {
      const file = event.target.files?.[0];
      event.target.value = '';
      if (file) {
        void handleFileSelected(file);
      }
    },
    [handleFileSelected],
  );

  const handleDrop = useCallback(
    (event: DragEvent<HTMLDivElement>) => {
      event.preventDefault();
      event.stopPropagation();
      setIsDragging(false);

      const file = event.dataTransfer.files?.[0];
      if (file) {
        void handleFileSelected(file);
      }
    },
    [handleFileSelected],
  );

  const handleDragOver = useCallback((event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    event.stopPropagation();
    setIsDragging(true);
  }, []);

  const handleDragLeave = useCallback((event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    event.stopPropagation();
    setIsDragging(false);
  }, []);

  const handleSampleLoad = useCallback(
    async (sample: SampleAsset) => {
      setLocalError(null);
      clearError();
      setLoadingSampleId(sample.id);
      try {
        await loadSample(sample);
        navigate('/scanner');
      } catch (err: unknown) {
        const message =
          err instanceof Error ? err.message : `Failed to load sample "${sample.title}".`;
        setLocalError(message);
      } finally {
        setLoadingSampleId(null);
      }
    },
    [clearError, loadSample, navigate],
  );

  const handleResolutionChange = useCallback(
    (next: ResolutionOptionValue) => {
      void setProcessingResolution(parseResolutionOption(next));
    },
    [setProcessingResolution],
  );

  useEffect(() => {
    const onPaste = (event: ClipboardEvent) => {
      const target = event.target;
      if (
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        (target instanceof HTMLElement && target.isContentEditable)
      ) {
        return;
      }

      const items = event.clipboardData?.items;
      if (!items) return;

      for (const item of Array.from(items)) {
        if (item.kind === 'file' && item.type.startsWith('image/')) {
          const blob = item.getAsFile();
          if (blob) {
            event.preventDefault();
            const ext = blob.type === 'image/png'
              ? 'png'
              : blob.type === 'image/webp'
                ? 'webp'
                : 'jpg';
            const filename = blob.name && blob.name !== 'image.png'
              ? blob.name
              : `pasted-image.${ext}`;
            const file = new File([blob], filename, { type: blob.type });
            void handleFileSelected(file);
            return;
          }
        }
      }
    };

    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [handleFileSelected]);

  return (
    <div className="mx-auto max-w-6xl space-y-5 pb-8">
      {/* Compact Lab Briefing Header */}
      <header className="flex flex-col gap-3 border-b border-border pb-4 md:flex-row md:items-end md:justify-between">
        <div className="space-y-1">
          <div className="flex items-center gap-2 font-mono text-[10px] uppercase tracking-widest text-cyan-400">
            <span className="h-1.5 w-1.5 rounded-full bg-cyan-400" aria-hidden="true" />
            <span>Client-Side Signal Forensics Workbench</span>
          </div>
          <h1 className="text-2xl font-semibold tracking-tight text-slate-100">
            CounterForensics
          </h1>
          <p className="max-w-2xl text-xs leading-relaxed text-slate-400">
            Companion lab for{' '}
            <a
              href="https://alig.dev/blog/how-to-trick-ai-detectors"
              target="_blank"
              rel="noreferrer"
              className="text-cyan-300 underline decoration-cyan-500/40 underline-offset-4 transition-colors hover:text-cyan-200"
            >
              “How to Trick AI Detectors”
            </a>
            . Inspect frequency spectra, simulate camera sensor physics, or inject generative artifacts — processed 100% locally.
          </p>
        </div>

        {session && (
          <Link
            to="/scanner"
            className="cf-mono-num inline-flex shrink-0 items-center gap-2 rounded border border-cyan-500/40 bg-cyan-500/10 px-3 py-1.5 text-[11px] font-medium text-cyan-200 transition-colors hover:bg-cyan-500/20"
          >
            <span className="truncate max-w-[160px]">{session.filename}</span>
            <span className="text-cyan-400/60">·</span>
            <span>{session.width}×{session.height}</span>
            <span aria-hidden="true">→</span>
          </Link>
        )}
      </header>

      {/* Alerts */}
      {session?.performanceWarning && (
        <ToastBanner
          variant="warning"
          message={session.performanceWarning}
          onDismiss={clearPerformanceWarning}
        />
      )}

      {activeError && (
        <ToastBanner
          variant="error"
          message={activeError}
          onDismiss={() => {
            setLocalError(null);
            clearError();
          }}
        />
      )}

      {/* Unified Drop-Zone + Sample Strip Module */}
      <section className="overflow-hidden rounded-md border border-border-strong bg-surface">
        {/* Module Header Toolbar */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border bg-surface-elevated/60 px-4 py-2.5">
          <div className="flex flex-wrap items-center gap-2.5">
            <h2 className="font-mono text-[11px] font-semibold uppercase tracking-wider text-slate-200">
              Upload Image
            </h2>
            <span className="hidden h-3 w-px bg-border-strong sm:inline-block" aria-hidden="true" />
            <span className="text-[11px] text-slate-400">
              Drop, browse, or press{' '}
              <kbd className="rounded border border-border-strong bg-bg px-1.5 py-0.5 font-mono text-[10px] text-slate-200">
                Ctrl+V
              </kbd>{' '}
              /{' '}
              <kbd className="rounded border border-border-strong bg-bg px-1.5 py-0.5 font-mono text-[10px] text-slate-200">
                Cmd+V
              </kbd>
            </span>
          </div>

          <div className="flex items-center gap-2">
            <span className="font-mono text-[10px] uppercase tracking-wider text-slate-400">
              Processing Resolution
            </span>
            <SegmentedTabs
              ariaLabel="Processing resolution"
              options={RESOLUTION_OPTIONS}
              value={toResolutionOption(processingResolution)}
              onChange={handleResolutionChange}
            />
          </div>
        </div>

        {/* Interactive Drop-Zone */}
        <div className="p-4">
          <div
            role="button"
            tabIndex={0}
            onClick={() => fileInputRef.current?.click()}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                fileInputRef.current?.click();
              }
            }}
            onDrop={handleDrop}
            onDragOver={handleDragOver}
            onDragLeave={handleDragLeave}
            className={[
              'cf-lab-grid group relative flex cursor-pointer flex-col items-center justify-center rounded border border-dashed px-6 py-12 text-center transition-colors',
              isDragging
                ? 'border-cyan-400 bg-cyan-500/[0.06]'
                : 'border-border-strong hover:border-cyan-500/60',
            ].join(' ')}
          >
            {/* Viewfinder corner reticles */}
            <span className="pointer-events-none absolute left-2 top-2 h-3 w-3 border-l border-t border-cyan-400/50 transition-colors group-hover:border-cyan-300" aria-hidden="true" />
            <span className="pointer-events-none absolute right-2 top-2 h-3 w-3 border-r border-t border-cyan-400/50 transition-colors group-hover:border-cyan-300" aria-hidden="true" />
            <span className="pointer-events-none absolute bottom-2 left-2 h-3 w-3 border-b border-l border-cyan-400/50 transition-colors group-hover:border-cyan-300" aria-hidden="true" />
            <span className="pointer-events-none absolute bottom-2 right-2 h-3 w-3 border-b border-r border-cyan-400/50 transition-colors group-hover:border-cyan-300" aria-hidden="true" />

            <input
              ref={fileInputRef}
              type="file"
              accept=".jpg,.jpeg,.png,.webp,image/jpeg,image/png,image/webp"
              onChange={handleFileInputChange}
              className="hidden"
              aria-label="Choose image file"
            />

            <div className="mb-3 flex h-10 w-10 items-center justify-center rounded border border-border-strong bg-surface text-cyan-400 transition-colors group-hover:border-cyan-500/50">
              {isLoading ? (
                <svg viewBox="0 0 20 20" className="h-5 w-5 animate-spin" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
                  <circle cx="10" cy="10" r="7" strokeOpacity="0.25" />
                  <path d="M17 10a7 7 0 0 0-7-7" strokeLinecap="round" />
                </svg>
              ) : (
                <svg viewBox="0 0 20 20" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
                  <path d="M10 13V4M10 4 6.5 7.5M10 4l3.5 3.5" strokeLinecap="round" strokeLinejoin="round" />
                  <path d="M3.5 13.5v2a1 1 0 0 0 1 1h11a1 1 0 0 0 1-1v-2" strokeLinecap="round" />
                </svg>
              )}
            </div>

            <p className="text-sm font-medium text-slate-100">
              {isLoading
                ? 'Decoding image locally...'
                : isDragging
                  ? 'Drop image to analyze'
                  : 'Drop an image here or click to browse'}
            </p>

            <div className="mt-2.5 flex flex-wrap items-center justify-center gap-1.5 font-mono text-[10px]">
              {['.jpg', '.jpeg', '.png', '.webp'].map((ext) => (
                <span
                  key={ext}
                  className="rounded border border-border bg-surface px-1.5 py-0.5 text-slate-300"
                >
                  {ext}
                </span>
              ))}
              <span className="cf-mono-num ml-1 text-slate-400">
                Decode cap:{' '}
                <strong className="font-medium text-cyan-300">
                  {processingResolution === 'original' ? 'original' : `${processingResolution}px`}
                </strong>
              </span>
            </div>

            <p className="mt-2.5 max-w-lg font-mono text-[10px] leading-relaxed text-slate-500">
              Images above <span className="text-amber-300/90">2048px</span> trigger a non-blocking warning because full-resolution Web Worker 2D FFT/IFFT increases runtime and memory. Nothing is uploaded.
            </p>
          </div>
        </div>

        {/* Integrated Sample Strip */}
        <div className="border-t border-border bg-bg/60">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-2">
            <h2 className="font-mono text-[10px] font-semibold uppercase tracking-widest text-slate-300">
              or Choose Sample
            </h2>
            <span className="font-mono text-[10px] text-slate-500">
              {SAMPLE_ASSETS.length} reference specimens · AI vs Real baselines
            </span>
          </div>

          <div className="grid grid-cols-1 divide-y divide-border sm:grid-cols-2 sm:divide-y-0 lg:grid-cols-4 lg:divide-x">
            {SAMPLE_ASSETS.map((sample) => {
              const isAi = sample.category === 'ai';
              const isSampleLoading = loadingSampleId === sample.id;

              return (
                <article
                  key={sample.id}
                  className="group flex flex-col gap-2.5 bg-surface/40 p-3 transition-colors hover:bg-surface-elevated/60"
                >
                  <div className="flex items-start gap-2.5">
                    <div className="relative h-16 w-16 shrink-0 overflow-hidden rounded border border-border-strong bg-bg">
                      <img
                        src={sample.url}
                        alt={`${sample.title} (${sample.label})`}
                        loading="lazy"
                        className="h-full w-full object-cover transition-transform duration-200 group-hover:scale-105"
                      />
                    </div>

                    <div className="min-w-0 flex-1 space-y-1">
                      <span
                        className={[
                          'inline-block rounded-sm border px-1.5 py-0.5 font-mono text-[9px] font-semibold uppercase tracking-wider',
                          isAi
                            ? 'border-amber-500/40 bg-amber-500/10 text-amber-300'
                            : 'border-cyan-500/40 bg-cyan-500/10 text-cyan-300',
                        ].join(' ')}
                      >
                        {sample.label}
                      </span>
                      <h3 className="truncate text-xs font-semibold text-slate-100">
                        {sample.title}
                      </h3>
                      <p className="cf-mono-num truncate text-[10px] text-slate-500">
                        {sample.filename}
                      </p>
                    </div>
                  </div>

                  <p className="line-clamp-2 flex-1 text-[11px] leading-snug text-slate-400">
                    {sample.description}
                  </p>

                  <button
                    type="button"
                    disabled={isLoading || isSampleLoading}
                    onClick={() => void handleSampleLoad(sample)}
                    className={[
                      'w-full cursor-pointer rounded border px-2.5 py-1 font-mono text-[10px] font-semibold uppercase tracking-wider transition-colors disabled:cursor-not-allowed disabled:opacity-45',
                      isAi
                        ? 'border-amber-500/40 bg-amber-500/10 text-amber-200 hover:bg-amber-500/20'
                        : 'border-cyan-500/40 bg-cyan-500/10 text-cyan-200 hover:bg-cyan-500/20',
                    ].join(' ')}
                  >
                    {isSampleLoading ? 'Loading...' : 'Load'}
                  </button>
                </article>
              );
            })}
          </div>
        </div>
      </section>

      {/* Compact Module Index Strip */}
      <section className="grid grid-cols-1 divide-y divide-border overflow-hidden rounded-md border border-border bg-surface md:grid-cols-3 md:divide-x md:divide-y-0">
        {MODULE_SPECS.map((mod) => (
          <Link
            key={mod.code}
            to={mod.to}
            className="group flex flex-col gap-1.5 px-4 py-3 transition-colors hover:bg-surface-elevated/70"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="flex items-center gap-2">
                <span className="cf-mono-num text-[10px] text-slate-500">{mod.code}</span>
                <span className={['h-1.5 w-1.5 rounded-full', mod.dot].join(' ')} aria-hidden="true" />
                <span className={['text-xs font-semibold', mod.accent].join(' ')}>
                  {mod.title}
                </span>
              </span>
              <span className="font-mono text-[10px] text-slate-600 transition-transform group-hover:translate-x-0.5 group-hover:text-slate-300" aria-hidden="true">
                →
              </span>
            </div>
            <p className="text-[11px] leading-snug text-slate-400">
              {mod.summary}
            </p>
          </Link>
        ))}
      </section>
    </div>
  );
}
