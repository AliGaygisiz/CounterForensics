import { NavLink } from 'react-router-dom';
import { useImageSession } from '../../context/ImageSessionContext.tsx';
import type { ProcessingResolution } from '../../engine/types.ts';

interface NavItem {
  to: string;
  label: string;
  shortLabel: string;
  accentLine: string;
  activeText: string;
  icon: 'home' | 'scanner' | 'humanizer' | 'faker';
}

const NAV_ITEMS: readonly NavItem[] = [
  {
    to: '/',
    label: 'Home',
    shortLabel: 'Home',
    accentLine: 'bg-cyan-400',
    activeText: 'text-slate-100',
    icon: 'home',
  },
  {
    to: '/scanner',
    label: 'The Scanner',
    shortLabel: 'Scanner',
    accentLine: 'bg-cyan-400',
    activeText: 'text-cyan-300',
    icon: 'scanner',
  },
  {
    to: '/humanizer',
    label: 'The Humanizer',
    shortLabel: 'Humanizer',
    accentLine: 'bg-sky-400',
    activeText: 'text-sky-300',
    icon: 'humanizer',
  },
  {
    to: '/faker',
    label: 'The Faker',
    shortLabel: 'Faker',
    accentLine: 'bg-amber-400',
    activeText: 'text-amber-300',
    icon: 'faker',
  },
] as const;

function NavIcon({ kind }: { kind: NavItem['icon'] }) {
  switch (kind) {
    case 'home':
      return (
        <svg viewBox="0 0 16 16" className="h-3.5 w-3.5 shrink-0" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
          <path d="M2.5 7.2 8 2.5l5.5 4.7V13a.8.8 0 0 1-.8.8H3.3a.8.8 0 0 1-.8-.8V7.2Z" />
          <path d="M6.2 13.8V9.5h3.6v4.3" />
        </svg>
      );
    case 'scanner':
      return (
        <svg viewBox="0 0 16 16" className="h-3.5 w-3.5 shrink-0" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
          <path d="M2.5 5.5V3.5a1 1 0 0 1 1-1h2M10.5 2.5h2a1 1 0 0 1 1 1v2M13.5 10.5v2a1 1 0 0 1-1 1h-2M5.5 13.5h-2a1 1 0 0 1-1-1v-2" />
          <path d="M4.5 8h2l1.2-2.5 1.6 5L10.5 8h1" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      );
    case 'humanizer':
      return (
        <svg viewBox="0 0 16 16" className="h-3.5 w-3.5 shrink-0" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
          <rect x="2" y="4.2" width="12" height="8.8" rx="1.2" />
          <circle cx="8" cy="8.6" r="2.4" />
          <path d="M5.5 4.2 6.5 2.7h3l1 1.5" strokeLinejoin="round" />
        </svg>
      );
    case 'faker':
      return (
        <svg viewBox="0 0 16 16" className="h-3.5 w-3.5 shrink-0" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
          <path d="M2 12.5 5.2 4.5l2.8 5 2.6-3.5L14 12.5" strokeLinecap="round" strokeLinejoin="round" />
          <circle cx="8" cy="9.5" r="0.7" fill="currentColor" stroke="none" />
        </svg>
      );
  }
}

function formatResolutionBadge(res: ProcessingResolution): string {
  if (res === 'original') return 'ORIG';
  return `${res}px`;
}

export function TopNav() {
  const {
    session,
    processingResolution,
    isLoading,
    isAnalyzing,
    setProcessingResolution,
  } = useImageSession();

  const workerStatus = isLoading
    ? { label: 'DECODING', dot: 'bg-amber-400 animate-pulse', text: 'text-amber-300', border: 'border-amber-500/35 bg-amber-500/10' }
    : isAnalyzing
      ? { label: 'DSP BUSY', dot: 'bg-amber-400 animate-pulse', text: 'text-amber-300', border: 'border-amber-500/35 bg-amber-500/10' }
      : { label: 'WORKER IDLE', dot: 'bg-cyan-400', text: 'text-cyan-300/90', border: 'border-border bg-bg' };

  return (
    <header className="sticky top-0 z-40 border-b border-border bg-surface/95 backdrop-blur-md">
      <div className="flex h-12 w-full items-center justify-between gap-3 px-3 sm:px-4">
        {/* Left: Brand + Route tabs */}
        <div className="flex min-w-0 items-center gap-4 lg:gap-6">
          <NavLink
            to="/"
            className="flex shrink-0 items-center gap-2 text-slate-100 transition-opacity hover:opacity-90"
          >
            <span className="flex h-6 w-6 items-center justify-center rounded border border-cyan-500/40 bg-cyan-500/10 text-cyan-400">
              <svg viewBox="0 0 16 16" className="h-3.5 w-3.5" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
                <circle cx="8" cy="8" r="4.5" />
                <path d="M8 1.5v2.2M8 12.3v2.2M1.5 8h2.2M12.3 8h2.2" strokeLinecap="round" />
                <circle cx="8" cy="8" r="1.2" fill="currentColor" stroke="none" />
              </svg>
            </span>
            <span className="text-sm font-semibold tracking-tight text-slate-100">
              CounterForensics
            </span>
            <span className="hidden rounded border border-border-strong bg-bg px-1.5 py-0.5 font-mono text-[9px] font-medium tracking-widest text-slate-400 sm:inline-block">
              LAB
            </span>
          </NavLink>

          <nav
            aria-label="Main navigation"
            className="flex h-12 min-w-0 items-stretch overflow-x-auto"
          >
            {NAV_ITEMS.map((item) => (
              <NavLink
                key={item.to}
                to={item.to}
                end={item.to === '/'}
                className={({ isActive }) =>
                  [
                    'relative flex shrink-0 items-center gap-1.5 px-2.5 text-xs font-medium transition-colors sm:px-3',
                    isActive
                      ? item.activeText
                      : 'text-slate-400 hover:bg-white/[0.03] hover:text-slate-200',
                  ].join(' ')
                }
              >
                {({ isActive }) => (
                  <>
                    <NavIcon kind={item.icon} />
                    <span className="hidden md:inline">{item.label}</span>
                    <span className="md:hidden">{item.shortLabel}</span>
                    {isActive && (
                      <span
                        className={[
                          'absolute inset-x-0 bottom-0 h-[2px]',
                          item.accentLine,
                        ].join(' ')}
                        aria-hidden="true"
                      />
                    )}
                  </>
                )}
              </NavLink>
            ))}
          </nav>
        </div>

        {/* Right: Active resolution & Worker status telemetry */}
        <div className="flex shrink-0 items-center gap-2">
          {/* Active Resolution Readout / Quick Switch */}
          <div
            className="hidden items-center gap-1.5 rounded border border-border bg-bg px-2 py-1 sm:flex"
            title="Active processing resolution"
          >
            <span className="font-mono text-[10px] uppercase tracking-wider text-slate-500">
              RES
            </span>
            {session && (
              <span className="cf-mono-num text-[11px] font-medium text-slate-200">
                {session.width}×{session.height}
              </span>
            )}
            <span className="text-border-strong" aria-hidden="true">
              {session ? '·' : ''}
            </span>
            <select
              aria-label="Global processing resolution cap"
              value={String(processingResolution)}
              onChange={(e) => {
                const raw = e.target.value;
                const next: ProcessingResolution =
                  raw === 'original' ? 'original' : (Number(raw) as 2048 | 1024);
                void setProcessingResolution(next);
              }}
              className="cf-mono-num cursor-pointer bg-transparent text-[10px] font-medium text-cyan-300 focus:outline-none"
            >
              <option value="original" className="bg-surface text-slate-100">
                ORIG
              </option>
              <option value="2048" className="bg-surface text-slate-100">
                2048px
              </option>
              <option value="1024" className="bg-surface text-slate-100">
                1024px
              </option>
            </select>
          </div>

          {/* Mobile compact res badge */}
          <span className="cf-mono-num rounded border border-border bg-bg px-1.5 py-0.5 text-[10px] text-slate-300 sm:hidden">
            {session ? `${session.width}×${session.height}` : formatResolutionBadge(processingResolution)}
          </span>

          {/* Worker Status Pill */}
          <div
            className={[
              'flex items-center gap-1.5 rounded border px-2 py-1 font-mono text-[10px] font-medium tracking-wider',
              workerStatus.border,
              workerStatus.text,
            ].join(' ')}
            role="status"
            aria-live="polite"
          >
            <span
              className={['h-1.5 w-1.5 shrink-0 rounded-full', workerStatus.dot].join(' ')}
              aria-hidden="true"
            />
            <span className="hidden lg:inline">{workerStatus.label}</span>
            <span className="lg:hidden">{isLoading ? 'LOAD' : isAnalyzing ? 'DSP' : 'IDLE'}</span>
          </div>

          {/* Client-side badge */}
          <div
            className="hidden items-center gap-1 rounded border border-border bg-bg px-2 py-1 font-mono text-[10px] tracking-wider text-slate-400 xl:flex"
            title="100% Client-Side. Processed locally in your browser — nothing is uploaded."
          >
            <svg viewBox="0 0 16 16" className="h-3 w-3 text-slate-500" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
              <rect x="3.5" y="7" width="9" height="6.5" rx="1" />
              <path d="M5.5 7V5.2a2.5 2.5 0 0 1 5 0V7" />
            </svg>
            <span>LOCAL</span>
          </div>
        </div>
      </div>
    </header>
  );
}
