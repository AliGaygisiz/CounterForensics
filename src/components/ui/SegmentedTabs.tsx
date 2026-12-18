export interface TabOption<T extends string> {
  value: T;
  label: string;
  disabled?: boolean;
  title?: string;
}

interface SegmentedTabsProps<T extends string> {
  options: readonly TabOption<T>[];
  value: T;
  onChange: (value: T) => void;
  ariaLabel?: string;
  accent?: 'cyan' | 'amber';
}

export function SegmentedTabs<T extends string>({
  options,
  value,
  onChange,
  ariaLabel,
  accent = 'cyan',
}: SegmentedTabsProps<T>) {
  const activeClass =
    accent === 'amber'
      ? 'bg-surface-elevated text-amber-200 border border-amber-500/35'
      : 'bg-surface-elevated text-cyan-200 border border-cyan-500/35';

  return (
    <div
      role="tablist"
      aria-label={ariaLabel}
      className="inline-flex items-center rounded border border-border bg-bg p-0.5"
    >
      {options.map((opt) => {
        const active = opt.value === value;
        return (
          <button
            key={opt.value}
            type="button"
            role="tab"
            aria-selected={active}
            disabled={opt.disabled}
            title={opt.title}
            onClick={() => onChange(opt.value)}
            className={[
              'cursor-pointer whitespace-nowrap rounded-sm px-2.5 py-1 font-mono text-[10px] font-medium transition-colors',
              active
                ? activeClass
                : 'border border-transparent text-slate-400 hover:text-slate-200',
              opt.disabled ? 'cursor-not-allowed opacity-35' : '',
            ].join(' ')}
          >
            {opt.label}
          </button>
        );
      })}
    </div>
  );
}
