export interface PresetChipOption<T extends string> {
  id: T;
  label: string;
}

interface PresetChipsProps<T extends string> {
  presets: readonly PresetChipOption<T>[];
  activeId?: T | null;
  onSelect: (id: T) => void;
}

export function PresetChips<T extends string>({
  presets,
  activeId,
  onSelect,
}: PresetChipsProps<T>) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      {presets.map((preset) => {
        const active = preset.id === activeId;
        return (
          <button
            key={preset.id}
            type="button"
            onClick={() => onSelect(preset.id)}
            className={[
              'rounded-full border px-3 py-1 text-xs font-medium transition-colors',
              active
                ? 'border-indigo-400 bg-indigo-500/20 text-indigo-200'
                : 'border-border-strong bg-surface text-slate-300 hover:border-slate-500 hover:text-white',
            ].join(' ')}
          >
            {preset.label}
          </button>
        );
      })}
    </div>
  );
}
