'use client';

import type { BalanceSheet } from '@finsight/shared';
import { useEffect, useState } from 'react';
import { Card, CheckBadge, ErrorNote, SectionRows, TotalRow, useLoad } from '@/components/ui';
import { api } from '@/lib/api';
import { useBusiness } from '@/lib/business';
import { formatDate } from '@/lib/format';
import { useActivityAnchor } from '@/lib/use-latest-month';

export default function BalanceSheetPage() {
  const business = useBusiness();
  const anchor = useActivityAnchor(business.id);
  const [asOf, setAsOf] = useState<string | null>(null);
  useEffect(() => {
    if (anchor && !asOf) setAsOf(anchor);
  }, [anchor, asOf]);

  const { data, loading, error } = useLoad(
    () =>
      asOf
        ? api<BalanceSheet>(`/businesses/${business.id}/reports/balance-sheet`, { query: { asOf } })
        : Promise.resolve(null),
    [business.id, asOf],
  );
  const c = business.baseCurrency;

  return (
    <div className="mx-auto max-w-5xl">
      <header className="mb-5 flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold">Balance sheet</h1>
          {data && (
            <p className="text-sm text-ink-2">
              As of {formatDate(data.asOf)} · fiscal year from {formatDate(data.fiscalYearStart)}{' '}
              <CheckBadge
                ok={data.balanced}
                okText="Assets = liabilities + equity"
                failText="Does not balance"
              />
            </p>
          )}
        </div>
        {asOf && (
          <label className="text-sm">
            <span className="mb-1 block text-xs text-ink-2">As of</span>
            <input
              type="date"
              value={asOf}
              onChange={(e) => e.target.value && setAsOf(e.target.value)}
              className="rounded-lg border border-line bg-surface px-3 py-2"
            />
          </label>
        )}
      </header>
      <ErrorNote error={error} />
      {data && (
        <div className={`grid gap-5 lg:grid-cols-2 ${loading ? 'opacity-60' : ''}`}>
          <Card title="Assets">
            <table className="w-full">
              <tbody>
                <SectionRows section={data.currentAssets} currency={c} />
                <SectionRows section={data.nonCurrentAssets} currency={c} />
                <TotalRow label="Total assets" value={data.totalAssets} currency={c} emphasis />
              </tbody>
            </table>
          </Card>
          <Card title="Liabilities and equity">
            <table className="w-full">
              <tbody>
                <SectionRows section={data.currentLiabilities} currency={c} />
                <SectionRows section={data.nonCurrentLiabilities} currency={c} />
                <TotalRow label="Total liabilities" value={data.totalLiabilities} currency={c} />
                <SectionRows section={data.equity} currency={c} />
                <TotalRow
                  label="Total liabilities and equity"
                  value={data.totalLiabilitiesAndEquity}
                  currency={c}
                  emphasis
                />
              </tbody>
            </table>
            <p className="mt-3 text-xs text-ink-2">
              Earnings are derived from revenue and expense balances (no closing entries): prior
              fiscal years and the current fiscal year are shown separately.
            </p>
          </Card>
        </div>
      )}
    </div>
  );
}
