'use client';

import { can } from '@finsight/shared';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { type FormEvent, useState } from 'react';
import { Button, Card, ErrorNote, Field, useLoad } from '@/components/ui';
import { api, apiDownload } from '@/lib/api';
import { useBusiness } from '@/lib/business';
import { todayIso } from '@/lib/dates';
import { formatDate, formatMoney } from '@/lib/format';
import { type Invoice, statusLabel } from '@/lib/invoices';
import { isCashAccount, useAccounts } from '@/lib/use-accounts';

const METHODS = [
  ['BANK_TRANSFER', 'Bank transfer'],
  ['CASH', 'Cash'],
  ['CARD', 'Card'],
  ['CHEQUE', 'Cheque'],
] as const;

export default function InvoicePage() {
  const business = useBusiness();
  const { invoiceId } = useParams<{ invoiceId: string }>();
  const c = business.baseCurrency;
  const base = `/businesses/${business.id}/invoices/${invoiceId}`;
  const role = business.role as Parameters<typeof can>[0];
  const [version, setVersion] = useState(0);
  const [error, setError] = useState<unknown>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const { data: inv, error: loadError } = useLoad(() => api<Invoice>(base), [base, version]);
  const cash = useAccounts(business.id).filter(isCashAccount);

  async function act(fn: () => Promise<unknown>, done: string) {
    setBusy(true);
    setError(null);
    try {
      await fn();
      setNotice(done);
      setVersion((v) => v + 1);
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }

  function pay(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!inv) return;
    const f = new FormData(e.currentTarget);
    const amount = String(f.get('amount'));
    void act(
      () =>
        api(`/businesses/${business.id}/payments`, {
          method: 'POST',
          body: {
            direction: 'RECEIVED',
            date: String(f.get('date')),
            amount,
            accountId: String(f.get('accountId')),
            method: String(f.get('method')),
            customerId: inv.customer.id,
            allocations: [{ invoiceId: inv.id, amount }],
          },
        }),
      `Payment of ${formatMoney(amount, c)} recorded.`,
    );
  }

  if (!inv) return <ErrorNote error={loadError} />;
  const s = statusLabel(inv);
  const open = inv.status === 'ISSUED' || inv.status === 'PARTIALLY_PAID';

  return (
    <div className="mx-auto max-w-4xl space-y-5">
      <Link href={`/app/${business.id}/invoices`} className="text-sm text-ink-2 hover:text-ink">
        ← Invoices
      </Link>
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold">
            {inv.number ?? 'Draft invoice'}{' '}
            <span className={`ml-2 text-sm font-medium ${s.tone}`}>{s.text}</span>
          </h1>
          <p className="text-sm text-ink-2">
            {inv.customer.name} · issued {formatDate(inv.issueDate)} · due {formatDate(inv.dueDate)}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {inv.status === 'DRAFT' && can(role, 'sales.manage') && (
            <Button
              disabled={busy}
              onClick={() =>
                void act(
                  () => api(`${base}/issue`, { method: 'POST', body: {} }),
                  'Invoice issued and posted.',
                )
              }
            >
              Issue invoice
            </Button>
          )}
          {inv.status !== 'DRAFT' && (
            <Button
              variant="ghost"
              onClick={() =>
                void apiDownload(`${base}/pdf`, `${inv.number ?? 'invoice'}.pdf`).catch(setError)
              }
            >
              Download PDF
            </Button>
          )}
          {inv.status !== 'VOID' &&
            inv.status !== 'PAID' &&
            can(role, 'sales.void') &&
            inv.amountPaid === '0.00' && (
              <Button
                variant="ghost"
                disabled={busy}
                onClick={() => {
                  if (window.confirm('Void this invoice? Its ledger entries are reversed.'))
                    void act(
                      () => api(`${base}/void`, { method: 'POST', body: {} }),
                      'Invoice voided.',
                    );
                }}
              >
                Void
              </Button>
            )}
        </div>
      </header>
      {notice && (
        <p role="status" className="text-sm text-good">
          ✓ {notice}
        </p>
      )}
      <ErrorNote error={error} />

      <Card>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[520px] text-sm">
            <thead>
              <tr className="text-xs text-ink-2">
                <th className="py-1 text-left font-medium">Item</th>
                <th className="py-1 text-right font-medium">Qty</th>
                <th className="py-1 text-right font-medium">Unit price</th>
                <th className="py-1 pl-4 text-left font-medium">Tax</th>
              </tr>
            </thead>
            <tbody>
              {inv.lines.map((l) => (
                <tr key={l.lineNo} className="border-t border-line">
                  <td className="py-2">
                    {l.description}
                    <span className="block text-xs text-ink-2">
                      {l.accountCode} {l.accountName}
                    </span>
                  </td>
                  <td className="tabular py-2 text-right">{Number(l.quantity)}</td>
                  <td className="tabular py-2 text-right whitespace-nowrap">
                    {formatMoney(l.unitPrice, c)}
                  </td>
                  <td className="py-2 pl-4">{l.taxCode ?? '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <dl className="tabular mt-4 ml-auto max-w-xs space-y-1 border-t border-line pt-3 text-sm">
          {[
            ['Subtotal', inv.subtotal],
            ['Tax', inv.taxTotal],
            ['Total', inv.total],
            ['Paid', inv.amountPaid],
          ].map(([k, v]) => (
            <div key={k} className="flex justify-between">
              <dt className="text-ink-2">{k}</dt>
              <dd>{formatMoney(v!, c)}</dd>
            </div>
          ))}
          <div className="flex justify-between font-semibold">
            <dt>Balance due</dt>
            <dd data-testid="balance-due">{formatMoney(inv.balanceDue, c)}</dd>
          </div>
        </dl>
        {inv.notes && <p className="mt-3 text-sm text-ink-2">{inv.notes}</p>}
      </Card>

      {open && can(role, 'sales.manage') && (
        <Card title="Record a payment">
          <form onSubmit={pay} className="grid gap-3 sm:grid-cols-4">
            <Field
              label="Amount"
              name="amount"
              required
              inputMode="decimal"
              defaultValue={inv.balanceDue}
              key={inv.balanceDue}
            />
            <Field label="Date" name="date" type="date" required defaultValue={todayIso()} />
            <label className="text-sm">
              <span className="mb-1 block text-xs text-ink-2">Received into</span>
              <select
                name="accountId"
                required
                className="w-full rounded-lg border border-line bg-surface px-3 py-2"
              >
                {cash.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="text-sm">
              <span className="mb-1 block text-xs text-ink-2">Method</span>
              <select
                name="method"
                className="w-full rounded-lg border border-line bg-surface px-3 py-2"
              >
                {METHODS.map(([v, l]) => (
                  <option key={v} value={v}>
                    {l}
                  </option>
                ))}
              </select>
            </label>
            <div className="sm:col-span-4">
              <Button type="submit" disabled={busy}>
                Record payment
              </Button>
            </div>
          </form>
        </Card>
      )}
    </div>
  );
}
