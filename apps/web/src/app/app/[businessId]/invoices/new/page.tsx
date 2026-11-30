'use client';

import { computeDocument } from '@finsight/shared';
import { useRouter } from 'next/navigation';
import { type FormEvent, useMemo, useState } from 'react';
import { Button, Card, ErrorNote, Field, useLoad } from '@/components/ui';
import { api } from '@/lib/api';
import { useBusiness } from '@/lib/business';
import { todayIso } from '@/lib/dates';
import { formatMoney } from '@/lib/format';
import type { Customer, Invoice, TaxCode } from '@/lib/invoices';
import { useAccounts } from '@/lib/use-accounts';

interface Line {
  description: string;
  quantity: string;
  unitPrice: string;
  accountId: string;
  taxCodeId: string;
}

const input = 'w-full rounded-lg border border-line bg-surface px-2 py-1.5 text-sm';
const isAmount = (s: string) => /^\d+(\.\d{1,4})?$/.test(s.trim());

export default function NewInvoicePage() {
  const business = useBusiness();
  const router = useRouter();
  const c = business.baseCurrency;
  const base = `/businesses/${business.id}`;
  const accounts = useAccounts(business.id);
  const revenue = accounts.filter((a) => a.type === 'REVENUE');
  const [version, setVersion] = useState(0);
  const { data: customers } = useLoad(
    () => api<Customer[]>(`${base}/customers`, { query: { limit: 200 } }),
    [base, version],
  );
  const { data: taxCodes } = useLoad(() => api<TaxCode[]>(`${base}/tax-codes`), [base]);
  const [customerId, setCustomerId] = useState('');
  const [newCustomer, setNewCustomer] = useState('');
  const [issueDate, setIssueDate] = useState(todayIso());
  const [notes, setNotes] = useState('');
  const [lines, setLines] = useState<Line[]>([
    { description: '', quantity: '1', unitPrice: '', accountId: '', taxCodeId: '' },
  ]);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);

  const defaultAccount = revenue.find((a) => a.code === '4000')?.id ?? revenue[0]?.id ?? '';
  const rate = (id: string) => taxCodes?.find((t) => t.id === id)?.rate ?? '0';
  const totals = useMemo(() => {
    const valid = lines.filter((l) => isAmount(l.quantity) && isAmount(l.unitPrice));
    return computeDocument(
      valid.map((l) => ({
        quantity: l.quantity,
        unitPrice: l.unitPrice,
        taxRate: rate(l.taxCodeId),
      })),
      c,
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lines, taxCodes, c]);
  const set = (i: number, patch: Partial<Line>) =>
    setLines((xs) => xs.map((x, k) => (k === i ? { ...x, ...patch } : x)));

  async function addCustomer() {
    if (!newCustomer.trim()) return;
    setError(null);
    try {
      const cust = await api<Customer>(`${base}/customers`, {
        method: 'POST',
        body: { name: newCustomer.trim() },
      });
      setCustomerId(cust.id);
      setNewCustomer('');
      setVersion((v) => v + 1);
    } catch (e) {
      setError(e);
    }
  }

  async function save(e: FormEvent<HTMLFormElement>, issue: boolean) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const inv = await api<Invoice>(`${base}/invoices`, {
        method: 'POST',
        body: {
          customerId,
          issueDate,
          ...(notes.trim() ? { notes: notes.trim() } : {}),
          lines: lines.map((l) => ({
            description: l.description,
            quantity: l.quantity,
            unitPrice: l.unitPrice,
            accountId: l.accountId || defaultAccount,
            ...(l.taxCodeId ? { taxCodeId: l.taxCodeId } : {}),
          })),
        },
      });
      if (issue) await api(`${base}/invoices/${inv.id}/issue`, { method: 'POST', body: {} });
      router.push(`/app/${business.id}/invoices/${inv.id}`);
    } catch (err) {
      setError(err);
      setBusy(false);
    }
  }

  const submitter = (e: FormEvent<HTMLFormElement>) =>
    (e.nativeEvent as SubmitEvent).submitter?.getAttribute('value') === 'issue';

  return (
    <div className="mx-auto max-w-4xl space-y-5">
      <header>
        <h1 className="text-xl font-semibold">New invoice</h1>
        <p className="text-sm text-ink-2">
          Save it as a draft, or issue it now to give it a number and post it to your books.
        </p>
      </header>
      <ErrorNote error={error} />

      <form onSubmit={(e) => void save(e, submitter(e))} className="space-y-5">
        <Card title="Customer">
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="text-sm">
              <span className="mb-1 block text-xs text-ink-2">Customer</span>
              <select
                aria-label="Customer"
                required
                value={customerId}
                onChange={(e) => setCustomerId(e.target.value)}
                className={input}
              >
                <option value="">Choose a customer…</option>
                {customers?.map((cu) => (
                  <option key={cu.id} value={cu.id}>
                    {cu.name}
                  </option>
                ))}
              </select>
            </label>
            <div className="flex items-end gap-2">
              <label className="flex-1 text-sm">
                <span className="mb-1 block text-xs text-ink-2">Or add a new customer</span>
                <input
                  className={input}
                  value={newCustomer}
                  onChange={(e) => setNewCustomer(e.target.value)}
                  placeholder="Customer name"
                />
              </label>
              <Button
                type="button"
                variant="ghost"
                onClick={() => void addCustomer()}
                disabled={!newCustomer.trim()}
              >
                Add customer
              </Button>
            </div>
            <Field
              label="Issue date"
              type="date"
              required
              value={issueDate}
              onChange={(e) => setIssueDate(e.target.value)}
            />
          </div>
        </Card>

        <Card title="Items">
          <div className="space-y-3">
            {lines.map((l, i) => (
              <div
                key={i}
                className="grid gap-2 rounded-lg border border-line p-3 sm:grid-cols-[2fr_0.6fr_1fr_1fr_auto]"
              >
                <label className="text-xs text-ink-2">
                  Description
                  <input
                    required
                    aria-label={`Line ${i + 1} description`}
                    className={`${input} mt-1`}
                    value={l.description}
                    onChange={(e) => set(i, { description: e.target.value })}
                  />
                </label>
                <label className="text-xs text-ink-2">
                  Qty
                  <input
                    required
                    aria-label={`Line ${i + 1} quantity`}
                    inputMode="decimal"
                    className={`${input} tabular mt-1`}
                    value={l.quantity}
                    onChange={(e) => set(i, { quantity: e.target.value })}
                  />
                </label>
                <label className="text-xs text-ink-2">
                  Unit price ({c})
                  <input
                    required
                    aria-label={`Line ${i + 1} unit price`}
                    inputMode="decimal"
                    className={`${input} tabular mt-1`}
                    value={l.unitPrice}
                    onChange={(e) => set(i, { unitPrice: e.target.value })}
                  />
                </label>
                <label className="text-xs text-ink-2">
                  Tax
                  <select
                    aria-label={`Line ${i + 1} tax`}
                    className={`${input} mt-1`}
                    value={l.taxCodeId}
                    onChange={(e) => set(i, { taxCodeId: e.target.value })}
                  >
                    <option value="">No tax</option>
                    {taxCodes
                      ?.filter((t) => t.isActive)
                      .map((t) => (
                        <option key={t.id} value={t.id}>
                          {t.name}
                        </option>
                      ))}
                  </select>
                </label>
                <div className="flex items-end">
                  <button
                    type="button"
                    aria-label={`Remove line ${i + 1}`}
                    disabled={lines.length === 1}
                    onClick={() => setLines((xs) => xs.filter((_, k) => k !== i))}
                    className="rounded px-2 py-1.5 text-ink-2 hover:bg-hover hover:text-ink disabled:opacity-30"
                  >
                    ✕
                  </button>
                </div>
                {revenue.length > 1 && (
                  <label className="text-xs text-ink-2 sm:col-span-2">
                    Income account
                    <select
                      className={`${input} mt-1`}
                      value={l.accountId || defaultAccount}
                      onChange={(e) => set(i, { accountId: e.target.value })}
                    >
                      {revenue.map((a) => (
                        <option key={a.id} value={a.id}>
                          {a.code} {a.name}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
              </div>
            ))}
          </div>
          <button
            type="button"
            className="mt-3 rounded-full border border-line px-3 py-1 text-xs text-ink-2 hover:bg-hover hover:text-ink"
            onClick={() =>
              setLines((xs) => [
                ...xs,
                { description: '', quantity: '1', unitPrice: '', accountId: '', taxCodeId: '' },
              ])
            }
          >
            + Add item
          </button>

          <dl className="tabular mt-4 ml-auto max-w-xs space-y-1 border-t border-line pt-3 text-sm">
            <div className="flex justify-between">
              <dt className="text-ink-2">Subtotal</dt>
              <dd>{formatMoney(totals.subtotal.toJSON().amount, c)}</dd>
            </div>
            <div className="flex justify-between">
              <dt className="text-ink-2">Tax</dt>
              <dd>{formatMoney(totals.taxTotal.toJSON().amount, c)}</dd>
            </div>
            <div className="flex justify-between font-semibold">
              <dt>Total</dt>
              <dd data-testid="invoice-total">{formatMoney(totals.total.toJSON().amount, c)}</dd>
            </div>
          </dl>
        </Card>

        <Card title="Notes">
          <textarea
            className={input}
            rows={2}
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="Shown on the invoice (optional)"
          />
        </Card>

        <div className="flex flex-wrap gap-2">
          <Button type="submit" name="action" value="issue" disabled={busy || !customerId}>
            {busy ? 'Saving…' : 'Issue invoice'}
          </Button>
          <Button
            type="submit"
            name="action"
            value="draft"
            variant="ghost"
            disabled={busy || !customerId}
          >
            Save draft
          </Button>
        </div>
      </form>
    </div>
  );
}
