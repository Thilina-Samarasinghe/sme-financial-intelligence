'use client';

import type { ProfitAndLoss } from '@finsight/shared';
import { useEffect, useState } from 'react';
import { PeriodPicker } from '@/components/period-picker';
import { Amount, Card, ErrorNote, SectionRows, TotalRow, useLoad } from '@/components/ui';
import { api } from '@/lib/api';
import { useBusiness } from '@/lib/business';
import { monthEnd, monthStart } from '@/lib/dates';
import { formatDate } from '@/lib/format';
import { useActivityAnchor } from '@/lib/use-latest-month';

export default function ProfitAndLossPage() {
  const business = useBusiness();
  const anchor = useActivityAnchor(business.id);
  const [period, setPeriod] = useState<{ from: string; to: string } | null>(null);
  const [compare, setCompare] = useState(true);
  useEffect(() => {
    if (anchor && !period) setPeriod({ from: monthStart(anchor), to: monthEnd(anchor) });
  }, [anchor, period]);

  const { data, loading, error } = useLoad(
    () =>
      period
        ? api<ProfitAndLoss>(`/businesses/${business.id}/reports/profit-and-loss`, {
            query: { ...period, compare },
          })
        : Promise.resolve(null),
    [business.id, period?.from, period?.to, compare],
  );
  const c = business.baseCurrency;

  return (
    <div className="mx-auto max-w-3xl">
      <header className="mb-5 flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold">Profit and loss</h1>
          {data && (
            <p className="text-sm text-ink-2">
              {formatDate(data.from)} – {formatDate(data.to)}
            </p>
          )}
        </div>
        <div className="flex flex-wrap items-end gap-3">
          {period && anchor && <PeriodPicker value={period} onChange={setPeriod} anchor={anchor} />}
          <label className="flex items-center gap-2 pb-2 text-sm">
            <input
              type="checkbox"
              checked={compare}
              onChange={(e) => setCompare(e.target.checked)}
            />
            Compare with previous period
          </label>
        </div>
      </header>
      <ErrorNote error={error} />
      {data && (
        <Card className={loading ? 'opacity-60' : ''}>
          <table className="w-full">
            <caption className="sr-only">Profit and loss statement</caption>
            <tbody>
              <SectionRows section={data.revenue} currency={c} />
              <SectionRows section={data.costOfSales} currency={c} />
              <TotalRow label="Gross profit" value={data.grossProfit} currency={c} emphasis />
              <SectionRows section={data.operatingExpenses} currency={c} />
              <TotalRow
                label="Operating profit"
                value={data.operatingProfit}
                currency={c}
                emphasis
              />
              {data.otherIncome.lines.length > 0 && (
                <SectionRows section={data.otherIncome} currency={c} />
              )}
              <TotalRow label="Net profit" value={data.netProfit} currency={c} emphasis />
            </tbody>
          </table>
          <dl className="mt-5 grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
            <div>
              <dt className="text-xs text-ink-2">Gross margin</dt>
              <dd className="tabular font-semibold">
                {data.grossMarginPct === null ? '—' : `${data.grossMarginPct}%`}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-ink-2">Net margin</dt>
              <dd className="tabular font-semibold">
                {data.netMarginPct === null ? '—' : `${data.netMarginPct}%`}
              </dd>
            </div>
            {data.comparison && (
              <>
                <div>
                  <dt className="text-xs text-ink-2">
                    Revenue, {formatDate(data.comparison.from)} – {formatDate(data.comparison.to)}
                  </dt>
                  <dd>
                    <Amount value={data.comparison.revenue} currency={c} strong />
                  </dd>
                </div>
                <div>
                  <dt className="text-xs text-ink-2">Net profit, previous period</dt>
                  <dd>
                    <Amount value={data.comparison.netProfit} currency={c} strong />
                  </dd>
                </div>
              </>
            )}
          </dl>
        </Card>
      )}
    </div>
  );
}
