import { Link } from 'react-router-dom';

export function EmptyImageGuard() {
  return (
    <div className="mx-auto mt-16 max-w-md rounded-md border border-border-strong bg-surface p-7 text-center">
      <div className="mx-auto mb-4 flex h-10 w-10 items-center justify-center rounded border border-amber-500/35 bg-amber-500/10 text-amber-400">
        <svg viewBox="0 0 20 20" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
          <path d="M10 3.2 18 16.8H2L10 3.2Z" strokeLinejoin="round" />
          <path d="M10 8v4" strokeLinecap="round" />
          <circle cx="10" cy="14.2" r="0.7" fill="currentColor" stroke="none" />
        </svg>
      </div>
      <p className="font-mono text-[10px] uppercase tracking-widest text-amber-400/90">
        No Active Session
      </p>
      <p className="mt-2 text-xs leading-relaxed text-slate-200">
        No image loaded. Please upload an image on the Home page.
      </p>
      <Link
        to="/"
        className="cf-cta-btn mt-5 inline-flex items-center gap-2 rounded px-4 py-1.5 text-xs font-semibold"
      >
        <svg viewBox="0 0 16 16" className="h-3.5 w-3.5" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true">
          <path d="M9.5 3.5 5 8l4.5 4.5" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
        <span>Go to Home</span>
      </Link>
    </div>
  );
}
