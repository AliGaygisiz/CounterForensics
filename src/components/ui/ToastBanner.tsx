type ToastVariant = 'info' | 'warning' | 'error' | 'success';

interface ToastBannerProps {
  variant?: ToastVariant;
  message: string;
  onDismiss?: () => void;
}

const VARIANT_CLASSES: Record<ToastVariant, string> = {
  info: 'border-border border-l-2 border-l-cyan-400 bg-surface text-cyan-100',
  warning: 'border-border border-l-2 border-l-amber-400 bg-surface text-amber-200',
  error: 'border-border border-l-2 border-l-rose-400 bg-surface text-rose-200',
  success: 'border-border border-l-2 border-l-cyan-400 bg-cyan-500/[0.06] text-cyan-200',
};

const VARIANT_TAG: Record<ToastVariant, string> = {
  info: 'INFO',
  warning: 'WARN',
  error: 'ERR',
  success: 'OK',
};

export function ToastBanner({
  variant = 'info',
  message,
  onDismiss,
}: ToastBannerProps) {
  return (
    <div
      role="status"
      className={[
        'flex items-center justify-between gap-3 rounded border px-3 py-2 text-xs',
        VARIANT_CLASSES[variant],
      ].join(' ')}
    >
      <div className="flex min-w-0 items-center gap-2.5">
        <span className="shrink-0 font-mono text-[10px] font-semibold tracking-wider opacity-80">
          [{VARIANT_TAG[variant]}]
        </span>
        <span className="min-w-0 break-words font-mono text-[11px]">{message}</span>
      </div>
      {onDismiss && (
        <button
          type="button"
          onClick={onDismiss}
          aria-label="Dismiss message"
          className="shrink-0 cursor-pointer rounded border border-transparent px-1.5 py-0.5 font-mono text-[10px] text-slate-400 transition-colors hover:border-border-strong hover:text-slate-100"
        >
          ×
        </button>
      )}
    </div>
  );
}
