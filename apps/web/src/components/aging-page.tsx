'use client';

import { AGING_BUCKETS, type AgingBucket } from '@finsight/shared';
import { useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { useBusiness } from '@/lib/business';
import { formatDate } from '@/lib/format';
import { useActivityAnchor } from '@/lib/use-latest-month';
import { Amount, Card, CheckBadge, ErrorNote, useLoad } from './ui';

const BUCKET_LABELS: Record<AgingBucket, string> = {
  current: 'Not yet due',
  d1_30: '1–30 days',
  d31_60: '31–60 days',
  d61_90: '61–90 days',
  d90_plus: '90+ days',
};

interface AgingDoc {
  id: string;
  label: string | null;
  date: string;
  dueDate: string;
  daysPastDue: number;
  bucket: AgingBucket;
  total: string;
  paid: string;
  balance: string;
}

type Buckets = Record<AgingBucket, string> & { total: string };

interface AgingReport {
  asOf: string;
  totals: Buckets;
  parties: Array<Buckets & { partyId: string; name: string; documents: AgingDoc[] }>;
  ledger: { accountCode: string | null; balance: string; difference: string; reconciled: boolean };
}

export function AgingPage({ kind }: { kind: 'ar' | 'ap' }) {
  const business = useBusiness();
  const anchor = useActivityAnchor(business.id);
  const [asOf, setAsOf] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  useEffect(() => {
    if (anchor && !asOf) setAsOf(anchor);
  }, [anchor, asOf]);

  const { data, loading, error } = useLoad(
    () =>
      asOf
        ? api<AgingReport>(`/businesses/${business.id}/reports/${kind}-aging`, { query: { asOf } })
        : Promise.resolve(null),
    [business.id, asOf, kind],
  );
  const c = business.baseCurrency;
  const title = kind === 'ar' ? 'Receivables aging' : 'Payables aging';
  const party = kind === 'ar' ? 'Customer' : 'Supplier';

  return (
    <div className="mx-auto max-w-6xl">
      <header className="mb-5 flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold">{title}</h1>
          {data && (
            <p className="text-sm text-ink-2">
              As of {formatDate(data.asOf)}{' '}
              <CheckBadge
                ok={data.ledger.reconciled}
                okText={`Matches ledger account ${data.ledger.accountCode}`}
                failText={`Differs from ledger by ${data.ledger.difference}`}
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
        <Card className={loading ? 'opacity-60' : ''}>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[720px] text-sm">
              <caption className="sr-only">
                {title} by {party.toLowerCase()} and days past due
              </caption>
              <thead>
                <tr className="border-b border-line text-xs text-ink-2">
                  <th className="py-2 text-left font-medium">{party}</th>
                  {AGING_BUCKETS.map((b) => (
                    <th key={b} className="py-2 text-right font-medium">
                      {BUCKET_LABELS[b]}
                    </th>
                  ))}
                  <th className="py-2 text-right font-medium">Total</th>
                </tr>
              </thead>
              <tbody>
                {data.parties.length === 0 && (
                  <tr>
                    <td colSpan={7} className="py-6 text-center text-ink-2">
                      Nothing outstanding.
                    </td>
                  </tr>
                )}
                {data.parties.map((p) => (
                  <PartyRows
                    key={p.partyId}
                    party={p}
                    currency={c}
                    open={open === p.partyId}
                    onToggle={() => setOpen(open === p.partyId ? null : p.partyId)}
                  />
                ))}
              </tbody>
              <tfoot>
                <tr className="border-t-2 border-ink font-semibold">
                  <td className="py-2">Total</td>
                  {AGING_BUCKETS.map((b) => (
                    <td key={b} className="py-2 text-right">
                      <Amount value={data.totals[b]} currency={c} />
                    </td>
                  ))}
                  <td className="py-2 text-right">
                    <Amount value={data.totals.total} currency={c} strong />
                  </td>
                </tr>
              </tfoot>
            </table>
          </div>
        </Card>
      )}
    </div>
  );
}

function PartyRows({
  party,
  currency,
  open,
  onToggle,
}: {
  party: AgingReport['parties'][number];
  currency: string;
  open: boolean;
  onToggle: () => void;
}) {
  return (
    <>
      <tr className="border-b border-line/60">
        <td className="py-2">
          <button
            type="button"
            onClick={onToggle}
            aria-expanded={open}
            className="text-left hover:text-accent"
          >
            <span aria-hidden className="mr-1 inline-block w-3 text-ink-2">
              {open ? '▾' : '▸'}
            </span>
            {party.name}
          </button>
        </td>
        {AGING_BUCKETS.map((b) => (
          <td key={b} className="py-2 text-right">
            {party[b] === '0.00' ? (
              <span className="text-ink-2">—</span>
            ) : (
              <Amount value={party[b]} currency={currency} />
            )}
          </td>
        ))}
        <td className="py-2 text-right font-medium">
          <Amount value={party.total} currency={currency} />
        </td>
      </tr>
      {open &&
        party.documents.map((d) => (
          <tr key={d.id} className="bg-hover text-xs">
            <td className="py-1.5 pl-6">
              {d.label ?? 'Document'} · {formatDate(d.date)} · due {formatDate(d.dueDate)}
              {d.daysPastDue > 0 && (
                <span className="ml-1 text-bad">({d.daysPastDue} days overdue)</span>
              )}
            </td>
            {AGING_BUCKETS.map((b) => (
              <td key={b} className="py-1.5 text-right">
                {d.bucket === b ? <Amount value={d.balance} currency={currency} /> : ''}
              </td>
            ))}
            <td className="py-1.5 text-right text-ink-2">
              of <Amount value={d.total} currency={currency} />
            </td>
          </tr>
        ))}
    </>
  );
}
