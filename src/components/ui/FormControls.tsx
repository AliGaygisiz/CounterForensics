import type { CSSProperties } from 'react';

interface SliderFieldProps {
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  onChange: (value: number) => void;
  formatValue?: (value: number) => string;
  hint?: string;
  accent?: 'cyan' | 'amber';
}

export function SliderField({
  label,
  value,
  min,
  max,
  step = 0.01,
  onChange,
  formatValue = (v) => v.toFixed(2),
  hint,
  accent = 'cyan',
}: SliderFieldProps) {
  const accentHex = accent === 'amber' ? '#f59e0b' : '#22d3ee';
  const style = { '--range-accent': accentHex } as CSSProperties;

  return (
    <label className="block space-y-1">
      <div className="flex items-center justify-between gap-2 text-xs">
        <span className="font-medium text-slate-300">{label}</span>
        <span
          className={[
            'cf-mono-num rounded border border-border bg-bg px-1.5 py-0.5 text-[10px] font-medium',
            accent === 'amber' ? 'text-amber-300' : 'text-cyan-300',
          ].join(' ')}
        >
          {formatValue(value)}
        </span>
      </div>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        style={style}
        onChange={(e) => onChange(Number(e.target.value))}
        className="cf-range"
      />
      {hint && <p className="text-[11px] leading-snug text-slate-500">{hint}</p>}
    </label>
  );
}

interface CheckboxFieldProps {
  label: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  hint?: string;
  accent?: 'cyan' | 'amber';
}

export function CheckboxField({
  label,
  checked,
  onChange,
  hint,
  accent = 'cyan',
}: CheckboxFieldProps) {
  return (
    <label className="flex cursor-pointer items-start gap-2.5">
      <input
        type="checkbox"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
        className={[
          'mt-0.5 h-3.5 w-3.5 rounded-sm border border-border-strong bg-bg',
          accent === 'amber' ? 'accent-amber-500' : 'accent-cyan-400',
        ].join(' ')}
      />
      <span className="space-y-0.5">
        <span className="block text-xs font-medium text-slate-200">{label}</span>
        {hint && <span className="block text-[11px] leading-snug text-slate-500">{hint}</span>}
      </span>
    </label>
  );
}

export interface SelectOption<T extends string> {
  value: T;
  label: string;
}

interface SelectFieldProps<T extends string> {
  label: string;
  value: T;
  options: readonly SelectOption<T>[];
  onChange: (value: T) => void;
  accent?: 'cyan' | 'amber';
}

export function SelectField<T extends string>({
  label,
  value,
  options,
  onChange,
  accent = 'cyan',
}: SelectFieldProps<T>) {
  return (
    <label className="block space-y-1">
      <span className="block text-xs font-medium text-slate-300">{label}</span>
      <select
        value={value}
        onChange={(e) => onChange(e.target.value as T)}
        className={[
          'cf-mono-num w-full rounded border border-border-strong bg-bg px-2.5 py-1.5 text-[11px] text-slate-100 focus:outline-none',
          accent === 'amber' ? 'focus:border-amber-400' : 'focus:border-cyan-400',
        ].join(' ')}
      >
        {options.map((opt) => (
          <option key={opt.value} value={opt.value} className="bg-surface text-slate-100">
            {opt.label}
          </option>
        ))}
      </select>
    </label>
  );
}
