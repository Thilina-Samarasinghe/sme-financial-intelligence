'use client';

import { Money } from '@finsight/shared';
import { type FormEvent, useState } from 'react';
import { AccountSelect } from '@/components/account-select';
import { Button, Card, ErrorNote, Field, useLoad } from '@/components/ui';
import { api } from '@/lib/api';
import { useBusiness } from '@/lib/business';
import { todayIso } from '@/lib/dates';
import { formatDate, formatMoney } from '@/lib/format';
import { isCashAccount, useAccounts } from '@/lib/use-accounts';

interface Template {
  id: string;
  name: string;
  kind: 'EXPENSE' | 'JOURNAL';
  frequency: string;
  interval: number;
  dayOfMonth: number | null;
  nextRunDate: string;
  lastRunDate: string | null;
  isActive: boolean;
}

interface Upcoming {
  items: Array<{
    templateId: string;
    name: string;
    dueDate: string;
    overdue: boolean;
    cashImpact: string;
  }>;
  totalCashImpact: string;
}

const FREQ: Record<string, string> = {
  WEEKLY: 'week',
  MONTHLY: 'month',
  QUARTERLY: 'quarter',
  YEARLY: 'year',
};

export default function RecurringPage() {
  const business = useBusiness();
  const accounts = useAccounts(business.id);
  const [version, setVersion] = useState(0);
  const [error, setError] = useState<unknown>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [expenseAccount, setExpenseAccount] = useState('');
  const [paidFrom, setPaidFrom] = useState('');
  const base = `/businesses/${business.id}/recurring-templates`;
  const { data: templates } = useLoad(() => api<Template[]>(base), [base, version]);
  const { data: upcoming } = useLoad(
    () => api<Upcoming>(`${base}/upcoming`, { query: { days: 90 } }),
    [base, version],
  );
  const c = business.baseCurrency;
  const canManage = business.role === 'OWNER' || business.role === 'ACCOUNTANT';

  async function create(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    setError(null);
    try {
      await api(base, {
        method: 'POST',
        body: {
          name: String(f.get('name')),
          kind: 'EXPENSE',
          frequency: String(f.get('frequency')),
          dayOfMonth: Number(f.get('day')),
          startDate: String(f.get('start')),
          payload: {
            description: String(f.get('name')),
            total: String(f.get('total')),
            accountId: expenseAccount,
            paidFromAccountId: paidFrom || accounts.find((a) => a.subtype === 'BANK')?.id,
            method: 'BANK_TRANSFER',
          },
        },
      });
      e.currentTarget.reset();
      setVersion((v) => v + 1);
    } catch (err) {
      setError(err);
    }
  }

  async function runDue() {
    setError(null);
    try {
      const r = await api<{ posted: unknown[] }>(`${base}/run-due`, { method: 'POST' });
      setNotice(`Posted ${r.posted.length} occurrence${r.posted.length === 1 ? '' : 's'}.`);
      setVersion((v) => v + 1);
    } catch (err) {
      setError(err);
    }
  }

  return (
    <div className="mx-auto max-w-5xl space-y-5">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold">Recurring</h1>
          <p className="text-sm text-ink-2">
            Rent, subscriptions and payroll that repeat. Each occurrence is posted exactly once.
          </p>
        </div>
        {canManage && <Button onClick={() => void runDue()}>Post everything due</Button>}
      </header>
      {notice && <p className="text-sm text-good">✓ {notice}</p>}
      <ErrorNote error={error} />

      <div className="grid gap-5 lg:grid-cols-2">
        <Card title="Templates">
          {templates?.length === 0 && <p className="text-sm text-ink-2">No recurring items yet.</p>}
          <ul className="divide-y divide-line text-sm">
            {templates?.map((t) => (
              <li key={t.id} className="flex items-center justify-between gap-3 py-2">
                <span>
                  <span className="block font-medium">{t.name}</span>
                  <span className="text-xs text-ink-2">
                    Every {t.interval > 1 ? `${t.interval} ` : ''}
                    {FREQ[t.frequency]}
                    {t.interval > 1 ? 's' : ''}
                    {t.dayOfMonth ? ` on day ${t.dayOfMonth}` : ''} · next{' '}
                    {formatDate(t.nextRunDate)}
                    {t.lastRunDate ? ` · last ${formatDate(t.lastRunDate)}` : ''}
                  </span>
                </span>
                {canManage && (
                  <button
                    type="button"
                    className="text-xs text-accent"
                    onClick={() =>
                      void api(`${base}/${t.id}`, {
                        method: 'PATCH',
                        body: { isActive: !t.isActive },
                      }).then(() => setVersion((v) => v + 1))
                    }
                  >
                    {t.isActive ? 'Pause' : 'Resume'}
                  </button>
                )}
              </li>
            ))}
          </ul>
        </Card>

        <Card
          title="Next 90 days"
          subtitle={
            upcoming ? `Cash impact ${formatMoney(upcoming.totalCashImpact, c)}` : undefined
          }
        >
          {upcoming?.items.length === 0 && <p className="text-sm text-ink-2">Nothing scheduled.</p>}
          <ul className="divide-y divide-line text-sm">
            {upcoming?.items.map((i) => (
              <li key={`${i.templateId}-${i.dueDate}`} className="flex justify-between gap-3 py-2">
                <span>
                  {i.name}
                  <span className="block text-xs text-ink-2">
                    {formatDate(i.dueDate)}
                    {i.overdue && <span className="text-bad"> · overdue, not posted yet</span>}
                  </span>
                </span>
                <span className="tabular whitespace-nowrap">
                  {formatMoney(Money.of(i.cashImpact, c).toJSON().amount, c)}
                </span>
              </li>
            ))}
          </ul>
        </Card>
      </div>

      {canManage && (
        <Card title="Add a recurring expense">
          <form onSubmit={create} className="grid gap-3 sm:grid-cols-3">
            <Field label="Name" name="name" required minLength={2} placeholder="Shop rent" />
            <Field
              label="Amount (incl. tax)"
              name="total"
              required
              inputMode="decimal"
              pattern="^\d+(\.\d{1,2})?$"
              placeholder="165000.00"
            />
            <label className="text-sm">
              <span className="mb-1 block text-xs text-ink-2">Every</span>
              <select
                name="frequency"
                className="w-full rounded-lg border border-line bg-surface px-3 py-2"
              >
                <option value="MONTHLY">Month</option>
                <option value="QUARTERLY">Quarter</option>
                <option value="YEARLY">Year</option>
              </select>
            </label>
            <Field
              label="Day of month (31 = last day)"
              name="day"
              type="number"
              min={1}
              max={31}
              defaultValue={1}
              required
            />
            <Field label="Starting" name="start" type="date" defaultValue={todayIso()} required />
            <label className="text-sm">
              <span className="mb-1 block text-xs text-ink-2">Expense account</span>
              <AccountSelect
                accounts={accounts.filter((a) => a.type === 'EXPENSE')}
                value={expenseAccount}
                onChange={setExpenseAccount}
                label="Expense account"
                className="w-full py-2"
              />
            </label>
            <label className="text-sm">
              <span className="mb-1 block text-xs text-ink-2">Paid from</span>
              <AccountSelect
                accounts={accounts.filter(isCashAccount)}
                value={paidFrom}
                onChange={setPaidFrom}
                label="Paid from"
                placeholder="Bank (default)"
                className="w-full py-2"
              />
            </label>
            <div className="self-end">
              <Button type="submit" disabled={!expenseAccount}>
                Add
              </Button>
            </div>
          </form>
        </Card>
      )}
    </div>
  );
}
