import { useState, type ReactNode } from 'react';

interface AccordionProps {
  title: string;
  defaultOpen?: boolean;
  children: ReactNode;
  variant?: 'card' | 'flush';
  badge?: string;
}

export function Accordion({
  title,
  defaultOpen = false,
  children,
  variant = 'card',
  badge,
}: AccordionProps) {
  const [open, setOpen] = useState(defaultOpen);

  const wrapperClass =
    variant === 'flush'
      ? 'border-b border-border bg-surface'
      : 'rounded-md border border-border bg-surface overflow-hidden';

  return (
    <section className={wrapperClass}>
      <button
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        aria-expanded={open}
        className="flex w-full items-center justify-between gap-2 px-3.5 py-2.5 text-left transition-colors hover:bg-white/[0.025]"
      >
        <span className="flex min-w-0 items-center gap-2">
          <svg
            viewBox="0 0 12 12"
            className={[
              'h-3 w-3 shrink-0 text-slate-500 transition-transform duration-150',
              open ? 'rotate-90 text-cyan-400' : '',
            ].join(' ')}
            fill="none"
            stroke="currentColor"
            strokeWidth="1.6"
            aria-hidden="true"
          >
            <path d="M4.2 2.5 7.8 6l-3.6 3.5" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
          <span className="truncate font-mono text-[11px] font-semibold uppercase tracking-wider text-slate-200">
            {title}
          </span>
        </span>
        <span className="flex shrink-0 items-center gap-2">
          {badge && (
            <span className="cf-mono-num rounded border border-border bg-bg px-1.5 py-0.5 text-[10px] text-slate-400">
              {badge}
            </span>
          )}
          <span className="font-mono text-[11px] text-slate-500" aria-hidden="true">
            {open ? '−' : '+'}
          </span>
        </span>
      </button>
      {open && (
        <div className="space-y-3.5 border-t border-border bg-surface/60 px-3.5 py-3.5">
          {children}
        </div>
      )}
    </section>
  );
}
