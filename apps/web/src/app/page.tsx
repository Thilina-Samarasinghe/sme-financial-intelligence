'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { ApiError } from '@/lib/api';
import { useAuth } from '@/lib/auth';

const MODULES = [
  ['Double-entry ledger', 'Every number ties to a balanced, immutable journal'],
  ['Invoicing & payments', 'VAT invoices, partial payments, PDF, AR/AP aging'],
  ['Bank import', 'Sri Lankan bank CSVs, auto-classified, learns from you'],
  ['Cash forecast', '30/60/90 days with an honest 80% range'],
  ['Alerts', 'Unusual payments, duplicates, slow sales days, shortfalls'],
  ['Scenarios & health', 'What-if planning and an explained 0–100 score'],
] as const;

const DEMO = process.env.NEXT_PUBLIC_DEMO_ENABLED === 'true';

export default function Home() {
  const { status, startDemo } = useAuth();
  const router = useRouter();
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (status === 'authenticated' && !starting) router.replace('/app');
  }, [status, router, starting]);

  async function demo() {
    setStarting(true);
    setError(null);
    try {
      const businessId = await startDemo();
      router.push(`/app/${businessId}`);
    } catch (e) {
      setStarting(false);
      setError(
        e instanceof ApiError && e.status === 429
          ? 'Too many demos from your network in the last hour. Please try again later.'
          : 'The demo could not be started. Please try again.',
      );
    }
  }

  return (
    <main className="mx-auto max-w-5xl px-4 py-16 sm:px-6">
      <p className="text-sm font-medium tracking-wide text-accent uppercase">FinSight SME</p>
      <h1 className="mt-2 max-w-2xl text-3xl font-semibold sm:text-4xl">
        Understand what happened. Predict what happens next.
      </h1>
      <p className="mt-3 max-w-2xl text-ink-2">
        Financial intelligence for Sri Lankan small businesses, built on a double-entry ledger:
        books you can trust, a cash forecast that admits its uncertainty, and alerts that explain
        themselves.
      </p>
      <div className="mt-6 flex flex-wrap gap-3">
        {DEMO && (
          <button
            type="button"
            onClick={() => void demo()}
            disabled={starting}
            className="rounded-lg bg-accent px-4 py-2 text-sm font-medium text-white hover:opacity-90 disabled:opacity-60"
          >
            {starting ? 'Preparing your demo cafe…' : 'Try the live demo'}
          </button>
        )}
        <Link
          href="/login"
          className={`rounded-lg px-4 py-2 text-sm font-medium ${DEMO ? 'border border-line' : 'bg-accent text-white'}`}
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
      {DEMO && (
        <p className="mt-2 text-xs text-ink-2" role={error ? 'alert' : undefined}>
          {error ??
            (starting
              ? 'Posting six months of a Colombo cafe’s sales, bills and payroll to your private ledger…'
              : 'No sign-up: you get your own private cafe with six months of history to explore and change.')}
        </p>
      )}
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
