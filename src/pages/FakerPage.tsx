import { EmptyImageGuard } from '../components/ui/EmptyImageGuard.tsx';

export function FakerPage() {
  return (
    <div className="mx-auto max-w-6xl">
      <h1 className="text-2xl font-bold tracking-tight text-faker">
        The Faker
      </h1>
      <EmptyImageGuard />
    </div>
  );
}
