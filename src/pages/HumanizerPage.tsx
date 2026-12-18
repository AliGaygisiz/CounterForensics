import { EmptyImageGuard } from '../components/ui/EmptyImageGuard.tsx';

export function HumanizerPage() {
  return (
    <div className="mx-auto max-w-6xl">
      <h1 className="text-2xl font-bold tracking-tight text-humanizer">
        The Humanizer
      </h1>
      <EmptyImageGuard />
    </div>
  );
}
