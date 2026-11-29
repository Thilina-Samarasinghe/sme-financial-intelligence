'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { type FormEvent, useState } from 'react';
import { Button, Card, ErrorNote, useLoad } from '@/components/ui';
import { api, apiUpload } from '@/lib/api';
import { useBusiness } from '@/lib/business';
import { formatDate, formatMoney } from '@/lib/format';
import { isCashAccount, useAccounts } from '@/lib/use-accounts';

export interface ImportSummary {
  id: string;
  fileName: string;
  status: 'NEEDS_MAPPING' | 'STAGED' | 'COMPLETED';
  bankAccount: { id: string; code: string; name: string };
  rowCount: number;
  counts: Record<'PENDING' | 'READY' | 'DUPLICATE' | 'SKIPPED' | 'POSTED', number>;
  totals: { in: string; out: string };
  period: { from: string | null; to: string | null };
  createdAt: string;
}

const STATUS_TEXT: Record<ImportSummary['status'], string> = {
  NEEDS_MAPPING: 'Needs column mapping',
  STAGED: 'In review',
  COMPLETED: 'Completed',
};

export default function ImportsPage() {
  const business = useBusiness();
  const router = useRouter();
  const accounts = useAccounts(business.id);
  const banks = accounts.filter(isCashAccount);
  const [bankId, setBankId] = useState('');
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const { data: imports, error: listError } = useLoad(
    () => api<ImportSummary[]>(`/businesses/${business.id}/bank-imports`),
    [business.id],
  );
  const c = business.baseCurrency;
  const canManage = business.role === 'OWNER' || business.role === 'ACCOUNTANT';

  async function upload(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    form.set('bankAccountId', bankId || banks.find((b) => b.subtype === 'BANK')?.id || '');
    setBusy(true);
    setError(null);
    try {
      const imp = await apiUpload<{ id: string }>(`/businesses/${business.id}/bank-imports`, form);
      router.push(`/app/${business.id}/imports/${imp.id}`);
    } catch (err) {
      setError(err);
      setBusy(false);
    }
  }

  return (
    <div className="mx-auto max-w-5xl space-y-5">
      <header>
        <h1 className="text-xl font-semibold">Bank imports</h1>
        <p className="text-sm text-ink-2">
          Upload a CSV statement from your bank. Columns, duplicates and categories are detected for
          you; you review and post.
        </p>
      </header>

      {canManage && (
        <Card title="Import a statement">
          <form onSubmit={upload} className="flex flex-wrap items-end gap-3">
            <label className="text-sm">
              <span className="mb-1 block text-xs text-ink-2">Account</span>
              <select
                value={bankId || banks.find((b) => b.subtype === 'BANK')?.id || ''}
                onChange={(e) => setBankId(e.target.value)}
                className="rounded-lg border border-line bg-surface px-3 py-2"
              >
                {banks.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.code} {b.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="text-sm">
              <span className="mb-1 block text-xs text-ink-2">CSV file (max 2 MB)</span>
              <input
                name="file"
                type="file"
                accept=".csv,text/csv"
                required
                className="text-sm file:mr-3 file:rounded-md file:border file:border-line file:bg-surface file:px-3 file:py-1.5"
              />
            </label>
            <Button type="submit" disabled={busy}>
              {busy ? 'Reading…' : 'Upload and review'}
            </Button>
          </form>
          <div className="mt-3">
            <ErrorNote error={error} />
          </div>
        </Card>
      )}

      <Card title="Previous imports">
        <ErrorNote error={listError} />
        {imports && imports.length === 0 && (
          <p className="text-sm text-ink-2">No statements imported yet.</p>
        )}
        {imports && imports.length > 0 && (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[640px] text-sm">
              <thead>
                <tr className="border-b border-line text-left text-xs text-ink-2">
                  <th className="py-2 font-medium">File</th>
                  <th className="py-2 font-medium">Period</th>
                  <th className="py-2 text-right font-medium">Rows</th>
                  <th className="py-2 text-right font-medium">Money in</th>
                  <th className="py-2 text-right font-medium">Money out</th>
                  <th className="py-2 pl-4 font-medium">Status</th>
                </tr>
              </thead>
              <tbody>
                {imports.map((i) => (
                  <tr key={i.id} className="border-b border-line/60">
                    <td className="py-2">
                      <Link
                        href={`/app/${business.id}/imports/${i.id}`}
                        className="hover:text-accent"
                      >
                        {i.fileName}
                      </Link>
                      <span className="block text-xs text-ink-2">
                        {i.bankAccount.code} {i.bankAccount.name}
                      </span>
                    </td>
                    <td className="py-2 text-ink-2">
                      {i.period.from
                        ? `${formatDate(i.period.from)} – ${formatDate(i.period.to!)}`
                        : '—'}
                    </td>
                    <td className="tabular py-2 text-right">{i.rowCount}</td>
                    <td className="tabular py-2 text-right">{formatMoney(i.totals.in, c)}</td>
                    <td className="tabular py-2 text-right">{formatMoney(i.totals.out, c)}</td>
                    <td className="py-2 pl-4">
                      {STATUS_TEXT[i.status]}
                      {i.status === 'STAGED' && (
                        <span className="block text-xs text-ink-2">
                          {i.counts.PENDING} need a decision
                        </span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </div>
  );
}
