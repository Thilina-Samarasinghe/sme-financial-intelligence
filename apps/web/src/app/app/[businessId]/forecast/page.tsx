'use client';

import type { StoredForecast } from '@finsight/shared';
import Link from 'next/link';
import { useState } from 'react';
import { ForecastChart } from '@/components/forecast-chart';
import { Button, Card, ErrorNote, StatTile, useLoad } from '@/components/ui';
import { api, ApiError } from '@/lib/api';
import { useBusiness } from '@/lib/business';
import { formatCompactMoney, formatDate, formatMoney } from '@/lib/format';

const MODEL_NAMES: Record<string, string> = {
  weekday_average: 'same-weekday average',
  holt_winters: 'Holt-Winters (weekly seasonality)',
  naive_mean: 'recent daily average',
  sarima: 'seasonal ARIMA (weekly)',
  calendar_gbm: 'calendar gradient boosting (paydays, month ends, holidays)',
};

const BASIS: Record<string, string> = {
  customer: "this customer's usual delay",
  all_customers: 'typical delay across customers',
  due_date: 'due date (no payment history yet)',
};

export default function ForecastPage() {
  const business = useBusiness();
  const c = business.baseCurrency;
  const base = `/businesses/${business.id}/intelligence`;
  const [version, setVersion] = useState(0);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [horizon, setHorizon] = useState(90);
  const [minCash, setMinCash] = useState('0');
  const { data, error: loadError } = useLoad(
    () => api<StoredForecast>(`${base}/forecast/latest`),
    [base, version],
  );
  const canRun = business.role === 'OWNER' || business.role === 'ACCOUNTANT';
  const none = loadError instanceof ApiError && loadError.code === 'NO_FORECAST';

  async function run() {
    setRunning(true);
    setError(null);
    try {
      await api(`${base}/forecast`, {
        method: 'POST',
        body: { horizonDays: horizon, minCash: minCash || '0' },
      });
      setVersion((v) => v + 1);
    } catch (e) {
      setError(e);
    } finally {
      setRunning(false);
    }
  }

  const r = data?.result;
  const bt = r?.backtest;
  const best = bt?.candidates[0];
  const naive = bt?.candidates.find((m) => m.model === 'naive_mean');

  return (
    <div className="mx-auto max-w-5xl space-y-5">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold">Cash forecast</h1>
          <p className="text-sm text-ink-2">
            Known money in and out (invoices, bills, recurring items) plus the day-to-day pattern
            learned from your history, with a range instead of a single guess.
          </p>
        </div>
        {canRun && (
          <div className="flex flex-wrap items-end gap-2">
            <label className="text-sm">
              <span className="mb-1 block text-xs text-ink-2">Horizon</span>
              <select
                value={horizon}
                onChange={(e) => setHorizon(Number(e.target.value))}
                className="rounded-lg border border-line bg-surface px-3 py-2"
              >
                <option value={30}>30 days</option>
                <option value={60}>60 days</option>
                <option value={90}>90 days</option>
              </select>
            </label>
            <label className="text-sm">
              <span className="mb-1 block text-xs text-ink-2">Warn below ({c})</span>
              <input
                value={minCash}
                onChange={(e) => setMinCash(e.target.value)}
                inputMode="decimal"
                className="w-32 rounded-lg border border-line bg-surface px-3 py-2"
              />
            </label>
            <Button onClick={() => void run()} disabled={running}>
              {running ? 'Forecasting…' : data ? 'Run again' : 'Run forecast'}
            </Button>
          </div>
        )}
      </header>
      <ErrorNote error={error ?? (none ? null : loadError)} />
      {none && !running && (
        <Card>
          <p className="text-sm text-ink-2">
            No forecast yet.{' '}
            {canRun ? 'Run one to see the next 90 days.' : 'An owner or accountant can run one.'}
          </p>
        </Card>
      )}

      {data && r && (
        <>
          {r.alerts.map((a) => (
            <p
              key={a.date}
              role="alert"
              className={`flex gap-2 rounded-lg bg-warn px-3 py-2 text-sm ${a.severity === 'critical' ? 'text-bad' : 'text-ink'}`}
            >
              <span aria-hidden>{a.severity === 'critical' ? '⛔' : '⚠'}</span>
              <span>
                <strong>{a.severity === 'critical' ? 'Critical' : 'Warning'}:</strong> {a.message}{' '}
                <Link href={`/app/${business.id}/alerts`} className="underline">
                  See alerts
                </Link>
              </span>
            </p>
          ))}

          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <StatTile
              label="Cash today"
              value={formatCompactMoney(data.openingCash, c)}
              hint={`as of ${formatDate(data.asOf)}`}
            />
            {r.horizons.map((h) => (
              <StatTile
                key={h.days}
                label={`In ${h.days} days (most likely)`}
                value={formatCompactMoney(h.p50, c)}
                hint={`80% range ${formatCompactMoney(h.p10, c)} to ${formatCompactMoney(h.p90, c)}`}
              />
            ))}
          </div>

          <Card
            title="Cash balance"
            subtitle={`Lowest point: ${formatMoney(r.lowest.p50, c)} on ${formatDate(r.lowest.date)} (could be ${formatMoney(r.lowest.p10, c)})`}
          >
            <ForecastChart forecast={data} currency={c} minCash={Number(minCash) || 0} />
          </Card>

          <div className="grid gap-5 lg:grid-cols-2">
            <Card
              title="Expected from customers"
              subtitle="When open invoices are likely to be paid"
            >
              {r.expectedCollections.length === 0 ? (
                <p className="text-sm text-ink-2">No open invoices.</p>
              ) : (
                <div className="max-h-96 overflow-y-auto">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="text-xs text-ink-2">
                        <th className="py-1 text-left font-medium">Invoice</th>
                        <th className="py-1 text-left font-medium">Expected</th>
                        <th className="py-1 text-right font-medium">Amount</th>
                      </tr>
                    </thead>
                    <tbody>
                      {r.expectedCollections.map((e) => (
                        <tr key={e.id} className="border-t border-line align-top">
                          <td className="py-1.5">{e.label}</td>
                          <td className="py-1.5">
                            {formatDate(e.expectedDate)}
                            <span className="block text-xs text-ink-2">
                              {e.delayDays > 0
                                ? `${e.delayDays} day${e.delayDays === 1 ? '' : 's'} after due, `
                                : ''}
                              {BASIS[e.basis]}
                            </span>
                          </td>
                          <td className="tabular py-1.5 text-right whitespace-nowrap">
                            {formatMoney(e.amount, c)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </Card>

            <Card title="Going out" subtitle="Open bills and recurring items in the forecast">
              {data.payables.length + data.scheduled.length === 0 ? (
                <p className="text-sm text-ink-2">Nothing scheduled.</p>
              ) : (
                <table className="w-full text-sm">
                  <tbody>
                    {[
                      ...data.payables.map((p) => ({
                        key: p.id,
                        label: p.label,
                        date: p.dueDate,
                        amount: `-${p.balance}`,
                        kind: 'Bill',
                      })),
                      ...data.scheduled.map((s, i) => ({
                        key: `s${i}`,
                        label: s.label,
                        date: s.date,
                        amount: s.amount,
                        kind: 'Recurring',
                      })),
                    ]
                      .sort((a, b) => a.date.localeCompare(b.date))
                      .map((x) => (
                        <tr key={x.key} className="border-t border-line first:border-t-0">
                          <td className="py-1.5">
                            {x.label}
                            <span className="block text-xs text-ink-2">{x.kind}</span>
                          </td>
                          <td className="px-2 py-1.5 whitespace-nowrap">{formatDate(x.date)}</td>
                          <td className="tabular py-1.5 text-right whitespace-nowrap">
                            {formatMoney(x.amount, c)}
                          </td>
                        </tr>
                      ))}
                  </tbody>
                </table>
              )}
            </Card>
          </div>

          <Card title="How this forecast was made">
            <ul className="space-y-1.5 text-sm text-ink-2">
              <li>
                Day-to-day pattern:{' '}
                <span className="text-ink">{MODEL_NAMES[r.model] ?? r.model}</span>
                {bt && bt.origins > 0 && best
                  ? `, chosen because it was the most accurate of ${bt.candidates.length} methods when replayed on ${bt.origins} past ${bt.horizonDays}-day periods`
                  : ''}
                .
              </li>
              {best && naive && best.model !== naive.model && (
                <li>
                  Its typical {bt!.horizonDays}-day error was {formatMoney(best.mae.toFixed(2), c)},
                  against {formatMoney(naive.mae.toFixed(2), c)} for a simple average.
                </li>
              )}
              {bt?.coverage80 != null && (
                <li>
                  In those past periods the real balance landed inside the 80% range{' '}
                  {Math.round(bt.coverage80 * 100)}% of the time.
                </li>
              )}
              {r.notes.map((n) => (
                <li key={n}>{n}</li>
              ))}
              <li className="text-xs">
                Computed{' '}
                {new Date(data.createdAt).toLocaleString('en-GB', {
                  dateStyle: 'medium',
                  timeStyle: 'short',
                })}{' '}
                · input fingerprint <code>{data.inputHash.slice(0, 12)}</code>
              </li>
            </ul>
          </Card>
        </>
      )}
    </div>
  );
}
