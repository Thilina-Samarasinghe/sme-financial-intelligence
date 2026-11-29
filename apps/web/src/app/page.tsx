import { Money } from '@finsight/shared';
import { getApiHealth } from '@/lib/api';

export const dynamic = 'force-dynamic';

const MODULES = [
  ['Financial Overview', 'Revenue, expenses, profit and KPIs'],
  ['Invoicing & Payments', 'Invoices, partial payments, reminders'],
  ['Income & Expenses', 'Categorised transactions and bank imports'],
  ['Receivables & Payables', 'Aging reports and upcoming obligations'],
  ['Cash Flow Intelligence', '30/60/90-day forecasts with intervals'],
  ['AI Insights', 'Anomalies, classification, trends'],
  ['Financial Health', 'Transparent, explainable health score'],
  ['Scenario Simulator', 'What-if analysis on projected cash'],
] as const;

function Dot({ ok }: { ok: boolean }) {
  return (
    <span
      aria-hidden
      className={`inline-block h-2 w-2 rounded-full ${ok ? 'bg-emerald-500' : 'bg-rose-500'}`}
    />
  );
}

export default async function Home() {
  const health = await getApiHealth();
  const sample = Money.of('1250000');

  return (
    <main className="mx-auto max-w-5xl px-4 py-12 sm:px-6">
      <header className="mb-10">
        <p className="text-sm font-medium tracking-wide text-brand-700 uppercase dark:text-brand-500">
          FinSight SME
        </p>
        <h1 className="mt-2 text-3xl font-semibold sm:text-4xl">
          Understand what happened. Predict what happens next.
        </h1>
        <p className="mt-3 max-w-2xl text-slate-600 dark:text-slate-400">
          Financial intelligence for small and medium-sized businesses, built on a double-entry
          ledger.
        </p>
      </header>

      <section
        aria-label="System status"
        className="mb-10 rounded-xl border border-slate-200 p-5 dark:border-slate-800"
      >
        <h2 className="mb-3 text-sm font-semibold text-slate-500">Development status</h2>
        <ul className="space-y-2 text-sm">
          <li className="flex items-center gap-2">
            <Dot ok={health.reachable} /> API{' '}
            {health.reachable ? `(${health.status})` : 'unreachable'}
          </li>
          {health.reachable &&
            Object.entries(health.checks).map(([name, state]) => (
              <li key={name} className="flex items-center gap-2 pl-4">
                <Dot ok={state === 'up'} /> {name}: {state}
              </li>
            ))}
          <li className="tabular pt-2 text-slate-500">
            Money formatting: {sample.format()} · {sample.format({ grouping: 'lakh' })}
          </li>
        </ul>
      </section>

      <section aria-label="Modules">
        <h2 className="mb-4 text-lg font-semibold">Planned modules</h2>
        <ol className="grid gap-3 sm:grid-cols-2">
          {MODULES.map(([name, desc], i) => (
            <li key={name} className="rounded-lg border border-slate-200 p-4 dark:border-slate-800">
              <span className="tabular text-xs text-slate-400">
                {String(i + 1).padStart(2, '0')}
              </span>
              <p className="font-medium">{name}</p>
              <p className="text-sm text-slate-600 dark:text-slate-400">{desc}</p>
            </li>
          ))}
        </ol>
      </section>
    </main>
  );
}
