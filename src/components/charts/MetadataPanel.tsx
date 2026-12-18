import type { C2paDetectionResult } from '../../engine/c2paDetector.ts';
import type { MetadataEntry, MetadataGroup } from '../../engine/metadataReader.ts';

interface MetadataPanelProps {
  metadata: MetadataEntry[] | null;
  c2pa: C2paDetectionResult | null;
}

const GROUP_BADGE_CLASSES: Record<MetadataGroup, string> = {
  EXIF: 'border-indigo-500/40 bg-indigo-500/15 text-indigo-200',
  GPS: 'border-emerald-500/40 bg-emerald-500/15 text-emerald-200',
  XMP: 'border-sky-500/40 bg-sky-500/15 text-sky-200',
  IPTC: 'border-amber-500/40 bg-amber-500/15 text-amber-200',
  PNG: 'border-pink-500/40 bg-pink-500/15 text-pink-200',
  C2PA: 'border-scanner/40 bg-scanner/15 text-scanner',
};

/**
 * Displays the C2PA / JUMBF Content Credentials status badge and a scrollable
 * metadata table grouped by container (`EXIF`, `GPS`, `XMP`, `IPTC`, `PNG`, `C2PA`).
 */
export function MetadataPanel({ metadata, c2pa }: MetadataPanelProps) {
  const isLoading = metadata === null || c2pa === null;

  return (
    <div className="flex h-full flex-col gap-3">
      {/* C2PA / JUMBF Status Badge */}
      <div
        className={[
          'rounded-lg border px-3 py-2 text-xs',
          c2pa?.detected
            ? 'border-scanner/40 bg-scanner/10 text-scanner'
            : 'border-border-strong bg-bg text-slate-300',
        ].join(' ')}
      >
        {isLoading ? (
          <span className="font-mono text-slate-400">
            Scanning C2PA / JUMBF containers…
          </span>
        ) : c2pa.detected ? (
          <div className="space-y-1">
            <p className="font-semibold">
              ✅ Content Credentials (C2PA / JUMBF) Detected
            </p>
            <p className="font-mono text-[11px] text-emerald-200/90">
              Container: {c2pa.container ?? 'unknown'}
              {c2pa.markers.length > 0 && ` • Boxes: ${c2pa.markers.join(', ')}`}
            </p>
          </div>
        ) : (
          <p className="font-medium text-slate-300">
            ⚪ No C2PA / JUMBF Credentials Found
          </p>
        )}
      </div>

      {/* Metadata Table */}
      {isLoading ? (
        <div className="flex min-h-48 flex-1 items-center justify-center rounded-lg border border-border bg-bg font-mono text-xs text-slate-400">
          Extracting metadata…
        </div>
      ) : metadata.length === 0 ? (
        <div className="flex min-h-48 flex-1 items-center justify-center rounded-lg border border-border bg-bg text-xs text-slate-400">
          No Metadata detected.
        </div>
      ) : (
        <div className="max-h-96 flex-1 overflow-auto rounded-lg border border-border bg-bg">
          <table className="w-full border-collapse text-left text-xs">
            <thead className="sticky top-0 z-10 border-b border-border-strong bg-surface text-[11px] uppercase tracking-wider text-slate-400">
              <tr>
                <th className="w-20 px-3 py-2 font-semibold">Group</th>
                <th className="w-40 px-3 py-2 font-semibold">Tag</th>
                <th className="px-3 py-2 font-semibold">Value</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border/70">
              {metadata.map((entry, idx) => (
                <tr
                  key={`${entry.group}-${entry.tag}-${idx}`}
                  className="hover:bg-surface/60"
                >
                  <td className="whitespace-nowrap px-3 py-2 align-top">
                    <span
                      className={[
                        'inline-block rounded border px-1.5 py-0.5 font-mono text-[10px] font-medium',
                        GROUP_BADGE_CLASSES[entry.group],
                      ].join(' ')}
                    >
                      {entry.group}
                    </span>
                  </td>
                  <td className="break-words px-3 py-2 align-top font-mono text-[11px] text-slate-200">
                    {entry.tag}
                  </td>
                  <td className="break-all px-3 py-2 align-top font-mono text-[11px] text-slate-300">
                    {entry.value}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
