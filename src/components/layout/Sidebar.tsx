import { NavLink } from 'react-router-dom';

const NAV_ITEMS = [
  { to: '/', label: 'Home', icon: '🏠', accent: 'text-white', activeBg: 'bg-border-strong border-border-strong' },
  { to: '/scanner', label: 'The Scanner', icon: '📊', accent: 'text-scanner', activeBg: 'bg-scanner/10 border-scanner/40' },
  { to: '/humanizer', label: 'The Humanizer', icon: '📷', accent: 'text-humanizer', activeBg: 'bg-humanizer/10 border-humanizer/40' },
  { to: '/faker', label: 'The Faker', icon: '🎭', accent: 'text-faker', activeBg: 'bg-faker/10 border-faker/40' },
] as const;

export function Sidebar() {
  return (
    <aside className="flex w-64 shrink-0 flex-col border-r border-border bg-surface p-5">
      <div className="mb-6 flex items-center gap-2.5 px-1">
        <span className="text-xl" aria-hidden="true">🕵️‍♂️</span>
        <span className="text-lg font-bold tracking-tight text-white">
          CounterForensics
        </span>
      </div>

      <nav className="flex flex-col gap-1.5" aria-label="Main navigation">
        {NAV_ITEMS.map((item) => (
          <NavLink
            key={item.to}
            to={item.to}
            end={item.to === '/'}
            className={({ isActive }) =>
              [
                'flex items-center gap-2.5 rounded-lg border px-3 py-2 text-sm font-medium transition-colors',
                isActive
                  ? `${item.activeBg} ${item.accent}`
                  : 'border-transparent text-slate-300 hover:bg-border/60 hover:text-white',
              ].join(' ')
            }
          >
            <span aria-hidden="true">{item.icon}</span>
            <span>{item.label}</span>
          </NavLink>
        ))}
      </nav>

      <div className="mt-auto pt-6">
        <div className="border-t border-border pt-4">
          <div className="rounded-lg border border-border-strong bg-bg/60 p-3 text-xs leading-relaxed text-slate-300">
            🔒 100% Client-Side. Processed locally in your browser — nothing is uploaded.
          </div>
        </div>
      </div>
    </aside>
  );
}
