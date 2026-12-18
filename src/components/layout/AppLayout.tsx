import { useEffect } from 'react';
import { Outlet, useLocation } from 'react-router-dom';
import { TopNav } from './TopNav.tsx';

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

  const isWorkbenchRoute =
    pathname === '/scanner' ||
    pathname === '/humanizer' ||
    pathname === '/faker';

  return (
    <div className="flex min-h-screen flex-col bg-bg text-slate-100">
      <TopNav />
      <main
        className={
          isWorkbenchRoute
            ? 'flex-1 w-full min-w-0'
            : 'flex-1 w-full min-w-0 px-4 py-6 sm:px-6 lg:px-8'
        }
      >
        <Outlet />
      </main>
    </div>
  );
}
