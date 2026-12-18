import { EmptyImageGuard } from '../components/ui/EmptyImageGuard.tsx';

export function ScannerPage() {
  return (
    <div className="mx-auto max-w-6xl">
      <h1 className="text-2xl font-bold tracking-tight text-scanner">
        The Scanner: Spectral &amp; Forensic Analysis
      </h1>
      <EmptyImageGuard />
    </div>
  );
}
