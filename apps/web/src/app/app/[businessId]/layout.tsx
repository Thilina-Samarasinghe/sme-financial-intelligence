'use client';

import Link from 'next/link';
import { useParams, usePathname } from 'next/navigation';
import type { ReactNode } from 'react';
import { RequireAuth } from '@/components/require-auth';
import { ErrorNote, useLoad } from '@/components/ui';
import { api } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { BusinessContext, type BusinessInfo } from '@/lib/business';

const NAV = [
  ['', 'Dashboard'],
  ['/invoices', 'Invoices'],
  ['/forecast', 'Cash forecast'],
  ['/alerts', 'Alerts'],
  ['/health', 'Health score'],
  ['/scenarios', 'Scenarios'],
  ['/reports/profit-and-loss', 'Profit & loss'],
  ['/reports/balance-sheet', 'Balance sheet'],
  ['/reports/cash-flow', 'Cash flow'],
  ['/reports/receivables', 'Receivables'],
  ['/reports/payables', 'Payables'],
  ['/imports', 'Bank imports'],
  ['/recurring', 'Recurring'],
  ['/settings', 'Settings'],
] as const;

function Shell({ children }: { children: ReactNode }) {
  const { businessId } = useParams<{ businessId: string }>();
  const pathname = usePathname();
  const { me, logout, isDemo } = useAuth();
  const { data: business, error } = useLoad(
    () => api<BusinessInfo>(`/businesses/${businessId}`),
    [businessId],
  );
  const base = `/app/${businessId}`;

  return (
    <div className="min-h-screen lg:flex">
      <aside className="border-b border-line bg-surface lg:min-h-screen lg:w-60 lg:border-r lg:border-b-0">
        <div className="p-4">
          <Link href="/app" className="text-xs font-medium tracking-wide text-accent uppercase">
            FinSight SME
          </Link>
          <p className="mt-1 truncate font-semibold" title={business?.name}>
            {business?.name ?? '…'}
          </p>
          {business && (
            <p className="text-xs text-ink-2">
              {business.baseCurrency} · FY starts{' '}
              {new Date(Date.UTC(2000, business.fiscalYearStartMonth - 1, 1)).toLocaleString('en', {
                month: 'long',
                timeZone: 'UTC',
              })}
            </p>
          )}
        </div>
        <nav
          aria-label="Business"
          className="flex gap-1 overflow-x-auto px-2 pb-2 lg:flex-col lg:overflow-visible"
        >
          {NAV.map(([path, label]) => {
            const href = `${base}${path}`;
            const active = pathname === href;
            return (
              <Link
                key={path}
                href={href}
                aria-current={active ? 'page' : undefined}
                className={`rounded-lg px-3 py-2 text-sm whitespace-nowrap ${active ? 'bg-hover font-medium text-ink' : 'text-ink-2 hover:bg-hover hover:text-ink'}`}
              >
                {label}
              </Link>
            );
          })}
        </nav>
        <div className="hidden border-t border-line p-4 text-xs text-ink-2 lg:block">
          <p className="truncate">{me?.fullName}</p>
          <button type="button" className="mt-1 hover:text-ink" onClick={() => void logout()}>
            Sign out
          </button>
        </div>
      </aside>
      <main className="flex-1 px-4 py-6 sm:px-6 lg:px-8">
        {isDemo && (
          <p className="mb-4 rounded-lg border border-line bg-surface px-3 py-2 text-xs text-ink-2">
            <strong className="text-ink">Demo sandbox.</strong> This cafe and its six months of
            history are yours alone: change anything. Forecasts and alerts are prepared in the
            background and appear within a minute.
          </p>
        )}
        <ErrorNote error={error} />
        {business && (
          <BusinessContext.Provider value={business}>{children}</BusinessContext.Provider>
        )}
      </main>
    </div>
  );
}

export default function BusinessLayout({ children }: { children: ReactNode }) {
  return (
    <RequireAuth>
      <Shell>{children}</Shell>
    </RequireAuth>
  );
}
