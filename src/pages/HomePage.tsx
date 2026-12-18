import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
  type DragEvent,
} from 'react';
import { useNavigate } from 'react-router-dom';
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

const FEATURE_CARDS = [
  {
    icon: '📊',
    title: 'The Scanner',
    accent: 'border-scanner/30 hover:border-scanner/60',
    titleColor: 'text-scanner',
    description:
      'Inspect 2D FFT spectra, 1D radial profiles, 3D noise topology, Noise Residuals, ELA, EXIF/XMP/PNG metadata, and C2PA Content Credentials.',
  },
  {
    icon: '📷',
    title: 'The Humanizer',
    accent: 'border-humanizer/30 hover:border-humanizer/60',
    titleColor: 'text-humanizer',
    description:
      'Simulate real camera physics with inscribed perspective tilt, sub-pixel grid break, RGGB Bayer CFA demosaicing, radial CA, ISO grain, and realistic EXIF.',
  },
  {
    icon: '🎭',
    title: 'The Faker',
    accent: 'border-faker/30 hover:border-faker/60',
    titleColor: 'text-faker',
    description:
      'Inject Hermitian conjugate-symmetric spectral grids, edge-preserving plasticity smoothing, Gemini watermarks, and format-accurate AI metadata.',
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
    <div className="mx-auto max-w-6xl space-y-10 pb-10">
      {/* Hero Section */}
      <section className="space-y-4">
        <div className="space-y-2">
          <h1 className="text-3xl font-bold tracking-tight text-white sm:text-4xl">
            🕵️‍♂️ CounterForensics
          </h1>
          <p className="max-w-2xl text-sm leading-relaxed text-slate-300">
            Companion workbench for{' '}
            <a
              href="https://alig.dev/blog/how-to-trick-ai-detectors"
              target="_blank"
              rel="noreferrer"
              className="font-medium text-indigo-400 underline decoration-indigo-500/40 underline-offset-4 transition-colors hover:text-indigo-300"
            >
              “How to Trick AI Detectors”
            </a>
            . Analyze frequency spectra, simulate real camera sensor physics, and
            inspect generative artifacts — 100% client-side in your browser.
          </p>
        </div>

        <div className="grid gap-4 md:grid-cols-3">
          {FEATURE_CARDS.map((card) => (
            <div
              key={card.title}
              className={[
                'rounded-xl border bg-surface p-5 transition-colors',
                card.accent,
              ].join(' ')}
            >
              <div className="flex items-center gap-2">
                <span className="text-lg" aria-hidden="true">
                  {card.icon}
                </span>
                <h2 className={['text-sm font-semibold', card.titleColor].join(' ')}>
                  {card.title}
                </h2>
              </div>
              <p className="mt-2 text-xs leading-relaxed text-slate-400">
                {card.description}
              </p>
            </div>
          ))}
        </div>
      </section>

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

      {/* Upload Section */}
      <section className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-lg font-semibold text-white">📤 Upload Image</h2>
            <p className="text-xs text-slate-400">
              Drag &amp; drop, browse, or press{' '}
              <kbd className="rounded border border-border-strong bg-surface px-1.5 py-0.5 font-mono text-[11px] text-slate-200">
                Ctrl+V
              </kbd>{' '}
              /{' '}
              <kbd className="rounded border border-border-strong bg-surface px-1.5 py-0.5 font-mono text-[11px] text-slate-200">
                Cmd+V
              </kbd>{' '}
              to paste from your clipboard.
            </p>
          </div>

          <div className="flex items-center gap-2.5">
            <span className="text-xs text-slate-400">Processing Resolution</span>
            <SegmentedTabs
              ariaLabel="Processing resolution"
              options={RESOLUTION_OPTIONS}
              value={toResolutionOption(processingResolution)}
              onChange={handleResolutionChange}
            />
          </div>
        </div>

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
            'group flex cursor-pointer flex-col items-center justify-center rounded-xl border-2 border-dashed px-6 py-12 text-center transition-colors',
            isDragging
              ? 'border-indigo-400 bg-indigo-500/10'
              : 'border-border-strong bg-surface hover:border-indigo-500/60 hover:bg-surface/80',
          ].join(' ')}
        >
          <input
            ref={fileInputRef}
            type="file"
            accept=".jpg,.jpeg,.png,.webp,image/jpeg,image/png,image/webp"
            onChange={handleFileInputChange}
            className="hidden"
            aria-label="Choose image file"
          />

          <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-full border border-border-strong bg-bg text-xl">
            {isLoading ? '⏳' : '🖼️'}
          </div>
          <p className="text-sm font-medium text-white">
            {isLoading
              ? 'Decoding image locally...'
              : isDragging
                ? 'Drop image to analyze'
                : 'Drop an image here or click to browse'}
          </p>
          <p className="mt-1.5 text-xs text-slate-400">
            Accepts <span className="font-mono text-slate-300">.jpg</span>,{' '}
            <span className="font-mono text-slate-300">.jpeg</span>,{' '}
            <span className="font-mono text-slate-300">.png</span>,{' '}
            <span className="font-mono text-slate-300">.webp</span> — decoded at full{' '}
            {processingResolution === 'original' ? 'original' : `${processingResolution}px`}{' '}
            resolution.
          </p>
          <p className="mt-2 max-w-xl text-[11px] text-slate-500">
            Images above <span className="font-mono">2048px</span> trigger a non-blocking
            performance warning because full-resolution Web Worker 2D FFT/IFFT uses extra
            runtime and browser memory. Nothing is ever uploaded.
          </p>
        </div>
      </section>

      {/* Sample Gallery */}
      <section className="space-y-4">
        <div>
          <h2 className="text-lg font-semibold text-white">🖼️ or Choose Sample</h2>
          <p className="text-xs text-slate-400">
            Load a bundled test image to compare AI-generated and real camera signatures.
          </p>
        </div>

        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {SAMPLE_ASSETS.map((sample) => {
            const isAi = sample.category === 'ai';
            const isSampleLoading = loadingSampleId === sample.id;

            return (
              <article
                key={sample.id}
                className="flex flex-col overflow-hidden rounded-xl border border-border bg-surface transition-colors hover:border-border-strong"
              >
                <div className="relative aspect-square w-full overflow-hidden bg-bg">
                  <img
                    src={sample.url}
                    alt={`${sample.title} (${sample.label})`}
                    loading="lazy"
                    className="h-full w-full object-cover"
                  />
                  <span
                    className={[
                      'absolute left-2.5 top-2.5 rounded-full border px-2 py-0.5 font-mono text-[10px] font-medium backdrop-blur-sm',
                      isAi
                        ? 'border-faker/50 bg-bg/80 text-faker'
                        : 'border-scanner/50 bg-bg/80 text-scanner',
                    ].join(' ')}
                  >
                    {sample.label}
                  </span>
                </div>

                <div className="flex flex-1 flex-col justify-between gap-3 p-3.5">
                  <div className="space-y-1">
                    <h3 className="text-sm font-semibold text-white">{sample.title}</h3>
                    <p className="text-[11px] leading-relaxed text-slate-400">
                      {sample.description}
                    </p>
                  </div>

                  <button
                    type="button"
                    disabled={isLoading || isSampleLoading}
                    onClick={() => void handleSampleLoad(sample)}
                    className="cf-cta-btn w-full cursor-pointer rounded-lg px-3 py-2 text-xs font-semibold text-white transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    {isSampleLoading ? 'Loading...' : 'Load'}
                  </button>
                </div>
              </article>
            );
          })}
        </div>
      </section>
    </div>
  );
}
