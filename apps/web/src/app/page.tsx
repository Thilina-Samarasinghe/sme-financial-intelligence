'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect } from 'react';
import { useAuth } from '@/lib/auth';

const MODULES = [
  ['Financial overview', 'Revenue, expenses, profit and KPIs'],
  ['Invoicing & payments', 'Invoices, partial payments, PDF'],
  ['Receivables & payables', 'Aging reconciled to the ledger'],
  ['Financial statements', 'P&L, balance sheet, cash flow'],
  ['Cash flow intelligence', '30/60/90-day forecasts (coming)'],
  ['Financial health', 'Explainable health score (coming)'],
] as const;

export default function Home() {
  const { status } = useAuth();
  const router = useRouter();
  useEffect(() => {
    if (status === 'authenticated') router.replace('/app');
  }, [status, router]);

  return (
    <main className="mx-auto max-w-5xl px-4 py-16 sm:px-6">
      <p className="text-sm font-medium tracking-wide text-accent uppercase">FinSight SME</p>
      <h1 className="mt-2 max-w-2xl text-3xl font-semibold sm:text-4xl">
        Understand what happened. Predict what happens next.
      </h1>
      <p className="mt-3 max-w-2xl text-ink-2">
        Financial intelligence for small and medium-sized businesses, built on a double-entry
        ledger.
      </p>
      <div className="mt-6 flex gap-3">
        <Link
          href="/login"
          className="rounded-lg bg-accent px-4 py-2 text-sm font-medium text-white"
        >
          Sign in
        </Link>
        <Link
          href="/login?mode=register"
          className="rounded-lg border border-line px-4 py-2 text-sm font-medium"
        >
          Create an account
        </Link>
      </div>
      <ol className="mt-12 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {MODULES.map(([name, desc]) => (
          <li key={name} className="rounded-xl border border-line bg-surface p-4">
            <p className="font-medium">{name}</p>
            <p className="text-sm text-ink-2">{desc}</p>
          </li>
        ))}
      </ol>
    </main>
  );
}
