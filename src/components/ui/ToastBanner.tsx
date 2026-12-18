type ToastVariant = 'info' | 'warning' | 'error' | 'success';

interface ToastBannerProps {
  variant?: ToastVariant;
  message: string;
  onDismiss?: () => void;
}

const VARIANT_CLASSES: Record<ToastVariant, string> = {
  info: 'border-indigo-500/40 bg-indigo-500/10 text-indigo-200',
  warning: 'border-amber-500/40 bg-amber-500/10 text-amber-200',
  error: 'border-rose-500/40 bg-rose-500/10 text-rose-200',
  success: 'border-scanner/40 bg-scanner/10 text-scanner',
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
        'flex items-center justify-between gap-3 rounded-lg border px-4 py-2.5 text-xs',
        VARIANT_CLASSES[variant],
      ].join(' ')}
    >
      <span>{message}</span>
      {onDismiss && (
        <button
          type="button"
          onClick={onDismiss}
          aria-label="Dismiss message"
          className="shrink-0 font-mono text-xs opacity-70 hover:opacity-100"
        >
          ✕
        </button>
      )}
    </div>
  );
}
