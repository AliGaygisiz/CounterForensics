import { useMemo, useState } from 'react';
import type { C2paDetectionResult } from '../../engine/c2paDetector.ts';
import type { MetadataEntry, MetadataGroup } from '../../engine/metadataReader.ts';

interface MetadataPanelProps {
  metadata: MetadataEntry[] | null;
  c2pa: C2paDetectionResult | null;
  maxHeightClass?: string;
}

const GROUP_BADGE_CLASSES: Record<MetadataGroup, string> = {
  EXIF: 'border-cyan-500/35 bg-cyan-500/10 text-cyan-300',
  GPS: 'border-sky-500/35 bg-sky-500/10 text-sky-300',
  XMP: 'border-slate-500/35 bg-slate-500/10 text-slate-300',
  IPTC: 'border-amber-500/35 bg-amber-500/10 text-amber-300',
  PNG: 'border-amber-400/35 bg-amber-400/10 text-amber-200',
  C2PA: 'border-cyan-400/45 bg-cyan-400/15 text-cyan-200',
};

/**
 * Displays the C2PA / JUMBF Content Credentials status badge and a scrollable
 * metadata table grouped by container (`EXIF`, `GPS`, `XMP`, `IPTC`, `PNG`, `C2PA`).
 */
export function MetadataPanel({
  metadata,
  c2pa,
  maxHeightClass = 'max-h-[420px]',
}: MetadataPanelProps) {
  const [query, setQuery] = useState('');
  const [activeGroup, setActiveGroup] = useState<MetadataGroup | 'ALL'>('ALL');
  const isLoading = metadata === null || c2pa === null;

  const groups = useMemo(() => {
    if (!metadata) return [];
    const seen = new Map<MetadataGroup, number>();
    for (const entry of metadata) {
      seen.set(entry.group, (seen.get(entry.group) ?? 0) + 1);
    }
    return Array.from(seen.entries());
  }, [metadata]);

  const filtered = useMemo(() => {
    if (!metadata) return [];
    const q = query.trim().toLowerCase();
    return metadata.filter((entry) => {
      if (activeGroup !== 'ALL' && entry.group !== activeGroup) return false;
      if (!q) return true;
      return (
        entry.tag.toLowerCase().includes(q) ||
        entry.value.toLowerCase().includes(q) ||
        entry.group.toLowerCase().includes(q)
      );
    });
  }, [metadata, query, activeGroup]);

  return (
    <div className="flex h-full min-h-0 flex-col gap-2.5">
      {/* C2PA / JUMBF Status Strip */}
      <div
        className={[
          'rounded border px-3 py-2 text-xs',
          c2pa?.detected
            ? 'border-cyan-500/40 border-l-2 border-l-cyan-400 bg-cyan-500/[0.06] text-cyan-200'
            : 'border-border bg-bg text-slate-300',
        ].join(' ')}
      >
        {isLoading ? (
          <span className="font-mono text-[11px] text-slate-400">
            Scanning C2PA / JUMBF containers…
          </span>
        ) : c2pa.detected ? (
          <div className="space-y-0.5">
            <p className="font-mono text-[11px] font-semibold">
              Content Credentials (C2PA / JUMBF) Detected
            </p>
            <p className="cf-mono-num text-[10px] text-cyan-300/80">
              Container: {c2pa.container ?? 'unknown'}
              {c2pa.markers.length > 0 && ` • Boxes: ${c2pa.markers.join(', ')}`}
            </p>
          </div>
        ) : (
          <p className="font-mono text-[11px] text-slate-400">
            No C2PA / JUMBF Credentials Found
          </p>
        )}
      </div>

      {/* Filter & Group chips (only when metadata has rows) */}
      {!isLoading && metadata.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5">
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Filter tags / values…"
            aria-label="Filter metadata tags"
            className="min-w-[140px] flex-1 rounded border border-border-strong bg-bg px-2.5 py-1 font-mono text-[10px] text-slate-200 placeholder:text-slate-600 focus:border-cyan-400 focus:outline-none"
          />
          <button
            type="button"
            onClick={() => setActiveGroup('ALL')}
            className={[
              'cf-mono-num cursor-pointer rounded border px-1.5 py-1 text-[10px] transition-colors',
              activeGroup === 'ALL'
                ? 'border-cyan-400/60 bg-cyan-500/12 text-cyan-200'
                : 'border-border bg-bg text-slate-400 hover:text-slate-200',
            ].join(' ')}
          >
            ALL ({metadata.length})
          </button>
          {groups.map(([group, count]) => (
            <button
              key={group}
              type="button"
              onClick={() => setActiveGroup((prev) => (prev === group ? 'ALL' : group))}
              className={[
                'cf-mono-num cursor-pointer rounded border px-1.5 py-1 text-[10px] transition-colors',
                activeGroup === group
                  ? GROUP_BADGE_CLASSES[group]
                  : 'border-border bg-bg text-slate-400 hover:text-slate-200',
              ].join(' ')}
            >
              {group} ({count})
            </button>
          ))}
        </div>
      )}

      {/* Metadata Table */}
      {isLoading ? (
        <div className="flex min-h-40 flex-1 items-center justify-center rounded border border-border bg-bg font-mono text-[11px] text-slate-400">
          Extracting metadata…
        </div>
      ) : metadata.length === 0 ? (
        <div className="flex min-h-40 flex-1 items-center justify-center rounded border border-border bg-bg font-mono text-[11px] text-slate-500">
          No Metadata detected.
        </div>
      ) : (
        <div className={`${maxHeightClass} min-h-0 flex-1 overflow-auto rounded border border-border bg-bg`}>
          <table className="w-full border-collapse text-left text-xs">
            <thead className="sticky top-0 z-10 border-b border-border-strong bg-surface font-mono text-[10px] uppercase tracking-wider text-slate-400">
              <tr>
                <th className="w-16 px-2.5 py-1.5 font-medium">Group</th>
                <th className="w-36 px-2.5 py-1.5 font-medium">Tag</th>
                <th className="px-2.5 py-1.5 font-medium">Value</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border/80">
              {filtered.length === 0 ? (
                <tr>
                  <td colSpan={3} className="px-3 py-6 text-center font-mono text-[11px] text-slate-500">
                    No matching tags.
                  </td>
                </tr>
              ) : (
                filtered.map((entry, idx) => (
                  <tr
                    key={`${entry.group}-${entry.tag}-${idx}`}
                    className="transition-colors hover:bg-surface-elevated/60"
                  >
                    <td className="whitespace-nowrap px-2.5 py-1.5 align-top">
                      <span
                        className={[
                          'inline-block rounded-sm border px-1 py-0.5 font-mono text-[9px] font-semibold tracking-wider',
                          GROUP_BADGE_CLASSES[entry.group],
                        ].join(' ')}
                      >
                        {entry.group}
                      </span>
                    </td>
                    <td className="break-words px-2.5 py-1.5 align-top font-mono text-[11px] text-slate-200">
                      {entry.tag}
                    </td>
                    <td className="cf-mono-num break-all px-2.5 py-1.5 align-top text-[11px] text-slate-400">
                      {entry.value}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
