'use client';

import { type DashboardSummary, type Kpi, Money } from '@finsight/shared';
import Link from 'next/link';
import { useState } from 'react';
import { CashChart, RevenueExpensesChart, TopExpensesChart } from '@/components/charts';
import { Card, type Delta, ErrorNote, StatTile, useLoad } from '@/components/ui';
import { api } from '@/lib/api';
import { useBusiness } from '@/lib/business';
import { addMonths, todayIso } from '@/lib/dates';
import { formatCompactMoney, formatDate, formatMoney, longMonth } from '@/lib/format';

/** Delta for a money KPI. `upIsGood` decides the colour; the arrow and sign carry direction. */
function moneyDelta(k: Kpi, upIsGood: boolean, vs: string): Delta | null {
  if (k.changePct === null)
    return k.previous === null
      ? null
      : { text: `no ${vs} comparison`, direction: 'flat', good: null };
  const n = Number(k.changePct);
  const direction = n > 0 ? 'up' : n < 0 ? 'down' : 'flat';
  return {
    text: `${n > 0 ? '+' : ''}${k.changePct}% vs ${vs}`,
    direction,
    good: direction === 'flat' ? null : n > 0 === upIsGood,
  };
}

function pointsDelta(k: Kpi, vs: string): Delta | null {
  if (k.changePct === null) return null;
  const n = Number(k.changePct);
  const direction = n > 0 ? 'up' : n < 0 ? 'down' : 'flat';
  return {
    text: `${n > 0 ? '+' : ''}${k.changePct} pts vs ${vs}`,
    direction,
    good: direction === 'flat' ? null : n > 0,
  };
}

export default function DashboardPage() {
  const business = useBusiness();
  const [month, setMonth] = useState<string | undefined>(undefined);
  const { data, loading, error } = useLoad(
    () => api<DashboardSummary>(`/businesses/${business.id}/dashboard`, { query: { month } }),
    [business.id, month],
  );

  const current = todayIso().slice(0, 7);
  const options = Array.from({ length: 24 }, (_, i) => addMonths(`${current}-01`, -i).slice(0, 7));
  const c = business.baseCurrency;

  return (
    <div className="mx-auto max-w-6xl">
      <header className="mb-5 flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold">Dashboard</h1>
          {data && (
            <p className="text-sm text-ink-2">
              {longMonth(data.month)} · position as of {formatDate(data.position.asOf)}
            </p>
          )}
        </div>
        {/* Filters: one row, above everything they scope. */}
        <label className="text-sm">
          <span className="sr-only">Month</span>
          <select
            value={month ?? data?.month ?? ''}
            onChange={(e) => setMonth(e.target.value)}
            className="rounded-lg border border-line bg-surface px-3 py-2"
          >
            {options.map((m) => (
              <option key={m} value={m}>
                {longMonth(m)}
                {m === data?.latestActivityMonth ? ' (latest activity)' : ''}
              </option>
            ))}
          </select>
        </label>
      </header>

      <ErrorNote error={error} />
      {data && (
        <div
          className={`space-y-5 transition-opacity ${loading ? 'opacity-60' : ''}`}
          aria-busy={loading}
        >
          <section aria-label="This month" className="grid grid-cols-2 gap-3 lg:grid-cols-5">
            <StatTile
              label="Revenue"
              value={formatCompactMoney(data.kpis.revenue.value ?? '0', c)}
              delta={moneyDelta(data.kpis.revenue, true, 'last month')}
            />
            <StatTile
              label="Expenses"
              value={formatCompactMoney(data.kpis.expenses.value ?? '0', c)}
              delta={moneyDelta(data.kpis.expenses, false, 'last month')}
            />
            <StatTile
              label="Net profit"
              value={formatCompactMoney(data.kpis.netProfit.value ?? '0', c)}
              delta={moneyDelta(data.kpis.netProfit, true, 'last month')}
            />
            <StatTile
              label="Gross margin"
              value={
                data.kpis.grossMarginPct.value === null ? '—' : `${data.kpis.grossMarginPct.value}%`
              }
              delta={pointsDelta(data.kpis.grossMarginPct, 'last month')}
            />
            <StatTile
              label="Net margin"
              value={
                data.kpis.netMarginPct.value === null ? '—' : `${data.kpis.netMarginPct.value}%`
              }
              delta={pointsDelta(data.kpis.netMarginPct, 'last month')}
            />
          </section>

          <section
            aria-label="Financial position"
            className="grid grid-cols-2 gap-3 lg:grid-cols-5"
          >
            <StatTile
              label="Cash and bank"
              value={formatCompactMoney(data.position.cash, c)}
              hint={
                data.position.runwayMonths
                  ? `≈ ${data.position.runwayMonths} months runway`
                  : 'Cash-generative (last 3 months)'
              }
            />
            <StatTile
              label="Receivables"
              value={formatCompactMoney(data.position.receivables, c)}
              hint={`${formatCompactMoney(data.position.receivablesOverdue, c)} overdue`}
            />
            <StatTile
              label="Payables"
              value={formatCompactMoney(data.position.payables, c)}
              hint={`${formatCompactMoney(data.position.payablesDueNext30Days, c)} due in 30 days`}
            />
            <StatTile
              label="Days sales outstanding"
              value={data.position.dso === null ? '—' : `${data.position.dso} days`}
              hint="Receivables vs last 90 days' revenue"
            />
            <StatTile
              label="Net profit (12 months)"
              value={formatCompactMoney(
                Money.sum(
                  data.monthly.map((m) => Money.of(m.netProfit, c)),
                  c,
                ).toJSON().amount,
                c,
              )}
              hint="Sum of the 12 months charted below"
            />
          </section>

          <div className="grid gap-5 lg:grid-cols-2">
            <Card title="Revenue and expenses" subtitle="Last 12 months">
              <RevenueExpensesChart months={data.monthly} currency={c} />
            </Card>
            <Card title="Cash and bank balance" subtitle="At each month end">
              <CashChart months={data.monthly} currency={c} />
            </Card>
          </div>

          <div className="grid gap-5 lg:grid-cols-3">
            <Card title="Largest expenses" subtitle={longMonth(data.month)}>
              <TopExpensesChart lines={data.topExpenses} currency={c} />
            </Card>
            <Card
              title="Overdue invoices"
              subtitle={`As of ${formatDate(data.position.asOf)}`}
              actions={
                <Link
                  className="text-xs text-accent"
                  href={`/app/${business.id}/reports/receivables`}
                >
                  Aging →
                </Link>
              }
            >
              {data.overdueInvoices.length === 0 ? (
                <p className="text-sm text-ink-2">Nothing overdue.</p>
              ) : (
                <ul className="divide-y divide-line text-sm">
                  {data.overdueInvoices.map((i) => (
                    <li key={i.id} className="flex justify-between gap-3 py-2">
                      <span>
                        <span className="block">{i.customer}</span>
                        <span className="text-xs text-ink-2">
                          {i.number} · {i.daysOverdue} days overdue
                        </span>
                      </span>
                      <span className="tabular whitespace-nowrap">{formatMoney(i.balance, c)}</span>
                    </li>
                  ))}
                </ul>
              )}
            </Card>
            <Card
              title="Bills due in 30 days"
              subtitle="Including overdue"
              actions={
                <Link className="text-xs text-accent" href={`/app/${business.id}/reports/payables`}>
                  Aging →
                </Link>
              }
            >
              {data.upcomingBills.length === 0 ? (
                <p className="text-sm text-ink-2">No bills due.</p>
              ) : (
                <ul className="divide-y divide-line text-sm">
                  {data.upcomingBills.map((b) => (
                    <li key={b.id} className="flex justify-between gap-3 py-2">
                      <span>
                        <span className="block">{b.supplier}</span>
                        <span className="text-xs text-ink-2">
                          {b.reference ?? 'Bill'} · due {formatDate(b.dueDate)}
                        </span>
                      </span>
                      <span className="tabular whitespace-nowrap">{formatMoney(b.balance, c)}</span>
                    </li>
                  ))}
                </ul>
              )}
            </Card>
          </div>
        </div>
      )}
    </div>
  );
}
