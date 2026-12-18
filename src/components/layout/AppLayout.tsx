import { useEffect } from 'react';
import { Outlet, useLocation } from 'react-router-dom';
import { Sidebar } from './Sidebar.tsx';

const ROUTE_TITLES: Record<string, string> = {
  '/': 'CounterForensics — Home',
  '/scanner': 'The Scanner — CounterForensics',
  '/humanizer': 'The Humanizer — CounterForensics',
  '/faker': 'The Faker — CounterForensics',
};

export function AppLayout() {
  const { pathname } = useLocation();

  useEffect(() => {
    document.title = ROUTE_TITLES[pathname] ?? 'CounterForensics';
  }, [pathname]);

  return (
    <div className="flex min-h-screen bg-bg text-slate-100">
      <Sidebar />
      <main className="flex-1 overflow-y-auto p-6 lg:p-8">
        <Outlet />
      </main>
    </div>
  );
}
