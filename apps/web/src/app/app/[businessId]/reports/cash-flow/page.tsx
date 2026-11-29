'use client';

import type { CashFlowStatement } from '@finsight/shared';
import { useEffect, useState } from 'react';
import { PeriodPicker } from '@/components/period-picker';
import { Card, CheckBadge, ErrorNote, SectionRows, TotalRow, useLoad } from '@/components/ui';
import { api } from '@/lib/api';
import { useBusiness } from '@/lib/business';
import { monthEnd, monthStart } from '@/lib/dates';
import { formatDate } from '@/lib/format';
import { useActivityAnchor } from '@/lib/use-latest-month';

export default function CashFlowPage() {
  const business = useBusiness();
  const anchor = useActivityAnchor(business.id);
  const [period, setPeriod] = useState<{ from: string; to: string } | null>(null);
  useEffect(() => {
    if (anchor && !period) setPeriod({ from: monthStart(anchor), to: monthEnd(anchor) });
  }, [anchor, period]);

  const { data, loading, error } = useLoad(
    () =>
      period
        ? api<CashFlowStatement>(`/businesses/${business.id}/reports/cash-flow`, { query: period })
        : Promise.resolve(null),
    [business.id, period?.from, period?.to],
  );
  const c = business.baseCurrency;

  return (
    <div className="mx-auto max-w-3xl">
      <header className="mb-5 flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold">Cash flow</h1>
          {data && (
            <p className="text-sm text-ink-2">
              {formatDate(data.from)} – {formatDate(data.to)} · direct method{' '}
              <CheckBadge
                ok={data.reconciled}
                okText="Reconciled to cash and bank"
                failText="Not reconciled"
              />
            </p>
          )}
        </div>
        {period && anchor && <PeriodPicker value={period} onChange={setPeriod} anchor={anchor} />}
      </header>
      <ErrorNote error={error} />
      {data && (
        <Card className={loading ? 'opacity-60' : ''}>
          <table className="w-full">
            <caption className="sr-only">Cash flow statement</caption>
            <tbody>
              <TotalRow label="Opening cash and bank" value={data.openingCash} currency={c} />
              <SectionRows section={data.operating} currency={c} />
              <SectionRows section={data.investing} currency={c} />
              <SectionRows section={data.financing} currency={c} />
              <TotalRow label="Net change in cash" value={data.netChange} currency={c} emphasis />
              <TotalRow
                label="Closing cash and bank"
                value={data.closingCash}
                currency={c}
                emphasis
              />
            </tbody>
          </table>
          <p className="mt-3 text-xs text-ink-2">
            Inflows are positive. Transfers between your own cash and bank accounts are excluded.
          </p>
        </Card>
      )}
    </div>
  );
}
