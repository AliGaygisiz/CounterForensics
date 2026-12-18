export interface PresetChipOption<T extends string> {
  id: T;
  label: string;
}

interface PresetChipsProps<T extends string> {
  presets: readonly PresetChipOption<T>[];
  activeId?: T | null;
  onSelect: (id: T) => void;
  accent?: 'cyan' | 'amber';
}

export function PresetChips<T extends string>({
  presets,
  activeId,
  onSelect,
  accent = 'cyan',
}: PresetChipsProps<T>) {
  const activeClasses =
    accent === 'amber'
      ? 'border-amber-400/70 bg-amber-500/12 text-amber-200'
      : 'border-cyan-400/70 bg-cyan-500/12 text-cyan-200';

  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {presets.map((preset) => {
        const active = preset.id === activeId;
        return (
          <button
            key={preset.id}
            type="button"
            onClick={() => onSelect(preset.id)}
            className={[
              'cursor-pointer rounded border px-2 py-1 font-mono text-[10px] font-medium transition-colors',
              active
                ? activeClasses
                : 'border-border-strong bg-bg text-slate-400 hover:border-slate-500 hover:text-slate-100',
            ].join(' ')}
          >
            {preset.label}
          </button>
        );
      })}
    </div>
  );
}
