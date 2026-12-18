import { Link } from 'react-router-dom';

export function EmptyImageGuard() {
  return (
    <div className="mx-auto mt-16 max-w-md rounded-xl border border-border-strong bg-surface p-8 text-center">
      <p className="text-sm font-medium text-amber-300">
        ⚠️ No image loaded. Please upload an image on the Home page.
      </p>
      <Link
        to="/"
        className="cf-cta-btn mt-5 inline-flex items-center gap-2 rounded-lg px-4 py-2 text-sm font-medium text-white transition-opacity hover:opacity-90"
      >
        <span aria-hidden="true">🏠</span>
        <span>Go to Home</span>
      </Link>
    </div>
  );
}
