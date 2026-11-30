'use client';

import Link from 'next/link';
import { useState } from 'react';
import { Card, ErrorNote, useLoad } from '@/components/ui';
import { api } from '@/lib/api';
import { useBusiness } from '@/lib/business';
import { formatDate, formatMoney } from '@/lib/format';
import { type Invoice, statusLabel } from '@/lib/invoices';

const TABS = [
  ['', 'All'],
  ['DRAFT', 'Drafts'],
  ['open', 'Unpaid'],
  ['overdue', 'Overdue'],
  ['PAID', 'Paid'],
] as const;

export default function InvoicesPage() {
  const business = useBusiness();
  const c = business.baseCurrency;
  const [tab, setTab] = useState<string>('');
  const canCreate = business.role !== 'VIEWER';
  const query =
    tab === 'overdue' ? { overdue: true } : tab === 'open' ? {} : tab ? { status: tab } : {};
  const { data, error, loading } = useLoad(
    () =>
      api<{ items: Invoice[] }>(`/businesses/${business.id}/invoices`, {
        query: { limit: 200, ...query },
      }),
    [business.id, tab],
  );
  const items = (data?.items ?? []).filter(
    (i) => tab !== 'open' || i.status === 'ISSUED' || i.status === 'PARTIALLY_PAID',
  );

  return (
    <div className="mx-auto max-w-5xl space-y-5">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold">Invoices</h1>
          <p className="text-sm text-ink-2">
            Bill your customers, track what is owed and record payments.
          </p>
        </div>
        {canCreate && (
          <Link
            href={`/app/${business.id}/invoices/new`}
            className="rounded-lg bg-accent px-3 py-2 text-sm font-medium text-white hover:opacity-90"
          >
            New invoice
          </Link>
        )}
      </header>
      <ErrorNote error={error} />

      <div role="tablist" aria-label="Invoice status" className="flex flex-wrap gap-1">
        {TABS.map(([value, label]) => (
          <button
            key={label}
            role="tab"
            type="button"
            aria-selected={tab === value}
            onClick={() => setTab(value)}
            className={`rounded-lg px-3 py-1.5 text-sm ${tab === value ? 'bg-hover font-medium text-ink' : 'text-ink-2 hover:bg-hover'}`}
          >
            {label}
          </button>
        ))}
      </div>

      <Card>
        {items.length === 0 && !loading ? (
          <p className="text-sm text-ink-2">No invoices here.</p>
        ) : (
          <div className={`overflow-x-auto ${loading ? 'opacity-60' : ''}`}>
            <table className="w-full min-w-[640px] text-sm">
              <thead>
                <tr className="text-xs text-ink-2">
                  <th className="py-1 text-left font-medium">Number</th>
                  <th className="py-1 text-left font-medium">Customer</th>
                  <th className="py-1 text-left font-medium">Issued</th>
                  <th className="py-1 text-left font-medium">Due</th>
                  <th className="py-1 text-right font-medium">Total</th>
                  <th className="py-1 text-right font-medium">Balance</th>
                  <th className="py-1 pl-4 text-left font-medium">Status</th>
                </tr>
              </thead>
              <tbody>
                {items.map((i) => {
                  const s = statusLabel(i);
                  return (
                    <tr key={i.id} className="border-t border-line hover:bg-hover">
                      <td className="py-2">
                        <Link
                          href={`/app/${business.id}/invoices/${i.id}`}
                          className="font-medium hover:underline"
                        >
                          {i.number ?? 'Draft'}
                        </Link>
                      </td>
                      <td className="py-2">{i.customer.name}</td>
                      <td className="py-2 whitespace-nowrap">{formatDate(i.issueDate)}</td>
                      <td className="py-2 whitespace-nowrap">{formatDate(i.dueDate)}</td>
                      <td className="tabular py-2 text-right whitespace-nowrap">
                        {formatMoney(i.total, c)}
                      </td>
                      <td className="tabular py-2 text-right whitespace-nowrap">
                        {formatMoney(i.balanceDue, c)}
                      </td>
                      <td className={`py-2 pl-4 whitespace-nowrap ${s.tone}`}>{s.text}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </div>
  );
}
