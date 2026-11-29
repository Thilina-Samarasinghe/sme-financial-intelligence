'use client';

import { DATE_FORMATS } from '@finsight/shared';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { AccountSelect } from '@/components/account-select';
import { Button, Card, ErrorNote } from '@/components/ui';
import { api } from '@/lib/api';
import { useBusiness } from '@/lib/business';
import { formatDate, formatMoney, isNegative } from '@/lib/format';
import { useAccounts } from '@/lib/use-accounts';
import type { ImportSummary } from '../page';

type Status = 'PENDING' | 'READY' | 'DUPLICATE' | 'SKIPPED' | 'POSTED';

interface Row {
  id: string;
  rowNo: number;
  date: string;
  description: string;
  reference: string | null;
  amount: string;
  status: Status;
  suggestion: {
    type: string;
    label: string;
    confidence: number;
    source: string;
    reason: string;
  } | null;
  decision: {
    type: 'ACCOUNT' | 'INVOICE' | 'BILL';
    accountId: string | null;
    label: string | null;
  } | null;
  duplicate: { reason: string } | null;
}

interface Detail extends ImportSummary {
  headers: string[];
  preview?: string[][];
}

const TABS: Array<[Status | 'ALL', string]> = [
  ['PENDING', 'Needs a decision'],
  ['READY', 'Ready'],
  ['DUPLICATE', 'Duplicates'],
  ['SKIPPED', 'Skipped'],
  ['POSTED', 'Posted'],
  ['ALL', 'All'],
];

const SOURCE_TEXT: Record<string, string> = {
  RULE: 'your rule',
  MATCH: 'open document',
  HISTORY: 'your history',
  KEYWORD: 'keyword',
  ML: 'learned from your history',
};

export default function ImportReviewPage() {
  const business = useBusiness();
  const { importId } = useParams<{ importId: string }>();
  const accounts = useAccounts(business.id);
  const base = `/businesses/${business.id}/bank-imports/${importId}`;
  const [detail, setDetail] = useState<Detail | null>(null);
  const [rows, setRows] = useState<Row[]>([]);
  const [tab, setTab] = useState<Status | 'ALL'>('PENDING');
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [bulkAccount, setBulkAccount] = useState('');
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{
    posted: number;
    failed: Array<{ rowNo: number; message: string }>;
  } | null>(null);
  const c = business.baseCurrency;
  const canManage = business.role === 'OWNER' || business.role === 'ACCOUNTANT';
  const editable = canManage && detail?.status === 'STAGED';

  const reload = useCallback(async () => {
    const d = await api<Detail>(base);
    setDetail(d);
    if (d.status !== 'NEEDS_MAPPING') setRows(await api<Row[]>(`${base}/rows`));
  }, [base]);

  useEffect(() => {
    reload().catch(setError);
  }, [reload]);

  // Open on the tab that needs attention.
  useEffect(() => {
    if (detail && tab === 'PENDING' && detail.counts.PENDING === 0)
      setTab(detail.status === 'COMPLETED' ? 'POSTED' : 'READY');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [detail?.id]);

  const visible = useMemo(
    () => (tab === 'ALL' ? rows : rows.filter((r) => r.status === tab)),
    [rows, tab],
  );

  async function act(fn: () => Promise<unknown>) {
    setBusy(true);
    setError(null);
    try {
      await fn();
      await reload();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }

  const decide = (row: Row, decision: object, remember = false) =>
    act(() => api(`${base}/rows/${row.id}`, { method: 'PATCH', body: { decision, remember } }));

  if (!detail) return <ErrorNote error={error} />;
  if (detail.status === 'NEEDS_MAPPING')
    return <MappingEditor detail={detail} base={base} onDone={reload} />;

  const readyCount = detail.counts.READY;
  return (
    <div className="mx-auto max-w-6xl space-y-5">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <Link href={`/app/${business.id}/imports`} className="text-xs text-accent">
            ← Bank imports
          </Link>
          <h1 className="text-xl font-semibold">{detail.fileName}</h1>
          <p className="text-sm text-ink-2">
            {detail.bankAccount.code} {detail.bankAccount.name}
            {detail.period.from &&
              ` · ${formatDate(detail.period.from)} – ${formatDate(detail.period.to!)}`}{' '}
            · in {formatMoney(detail.totals.in, c)} · out {formatMoney(detail.totals.out, c)}
          </p>
        </div>
        {canManage && detail.status === 'STAGED' && (
          <Button
            disabled={busy || readyCount === 0}
            onClick={() =>
              act(async () => {
                setResult(await api(`${base}/commit`, { method: 'POST' }));
                setTab('POSTED');
              })
            }
          >
            {readyCount
              ? `Post ${readyCount} ready row${readyCount > 1 ? 's' : ''}`
              : 'Nothing ready to post'}
          </Button>
        )}
      </header>

      {result && (
        <p className="rounded-lg border border-line bg-surface px-3 py-2 text-sm">
          <span className="text-good">✓</span> Posted {result.posted} row
          {result.posted === 1 ? '' : 's'} to the ledger.
          {result.failed.length > 0 && (
            <span className="text-bad">
              {' '}
              {result.failed.length} failed:{' '}
              {result.failed.map((f) => `line ${f.rowNo}: ${f.message}`).join('; ')}
            </span>
          )}
        </p>
      )}
      <ErrorNote error={error} />

      <nav aria-label="Row status" className="flex flex-wrap gap-1 text-sm">
        {TABS.map(([key, label]) => {
          const n = key === 'ALL' ? rows.length : detail.counts[key];
          return (
            <button
              key={key}
              type="button"
              aria-pressed={tab === key}
              onClick={() => {
                setTab(key);
                setSelected(new Set());
              }}
              className={`rounded-lg px-3 py-1.5 ${tab === key ? 'bg-surface font-medium text-ink shadow-sm ring-1 ring-line' : 'text-ink-2 hover:bg-hover'}`}
            >
              {label} <span className="tabular text-ink-2">{n}</span>
            </button>
          );
        })}
      </nav>

      {editable && selected.size > 0 && (
        <div className="flex flex-wrap items-center gap-2 rounded-lg border border-line bg-surface px-3 py-2 text-sm">
          <span>{selected.size} selected</span>
          <AccountSelect
            accounts={accounts}
            value={bulkAccount}
            onChange={setBulkAccount}
            exclude={[detail.bankAccount.id]}
            label="Account for selected rows"
          />
          <Button
            disabled={!bulkAccount || busy}
            onClick={() =>
              act(async () => {
                await api(`${base}/rows/bulk`, {
                  method: 'POST',
                  body: {
                    rowIds: [...selected],
                    decision: { type: 'ACCOUNT', accountId: bulkAccount },
                  },
                });
                setSelected(new Set());
              })
            }
          >
            Apply
          </Button>
          <Button
            variant="ghost"
            disabled={busy}
            onClick={() =>
              act(async () => {
                await api(`${base}/rows/bulk`, {
                  method: 'POST',
                  body: { rowIds: [...selected], decision: { type: 'SKIP' } },
                });
                setSelected(new Set());
              })
            }
          >
            Skip selected
          </Button>
        </div>
      )}

      <Card>
        <div className={`overflow-x-auto ${busy ? 'opacity-60' : ''}`}>
          <table className="w-full min-w-[900px] text-sm">
            <caption className="sr-only">Statement lines</caption>
            <thead>
              <tr className="border-b border-line text-left text-xs text-ink-2">
                {editable && <th className="w-8 py-2" aria-label="Select" />}
                <th className="py-2 font-medium">Date</th>
                <th className="py-2 font-medium">Description</th>
                <th className="py-2 text-right font-medium">Amount</th>
                <th className="py-2 pl-4 font-medium">Goes to</th>
                {editable && <th className="py-2 font-medium">Change</th>}
              </tr>
            </thead>
            <tbody>
              {visible.length === 0 && (
                <tr>
                  <td colSpan={6} className="py-6 text-center text-ink-2">
                    Nothing here.
                  </td>
                </tr>
              )}
              {visible.map((r) => (
                <RowLine
                  key={r.id}
                  row={r}
                  currency={c}
                  showControls={editable}
                  canManage={editable && r.status !== 'POSTED'}
                  selected={selected.has(r.id)}
                  onSelect={(on) => {
                    const next = new Set(selected);
                    if (on) next.add(r.id);
                    else next.delete(r.id);
                    setSelected(next);
                  }}
                  accounts={accounts}
                  bankAccountId={detail.bankAccount.id}
                  onDecide={decide}
                />
              ))}
            </tbody>
          </table>
        </div>
      </Card>
    </div>
  );
}

function RowLine({
  row,
  currency,
  showControls,
  canManage,
  selected,
  onSelect,
  accounts,
  bankAccountId,
  onDecide,
}: {
  row: Row;
  currency: string;
  /** The page shows the select and change columns (the viewer may manage imports). */
  showControls: boolean;
  /** This row can still be changed. */
  canManage: boolean;
  selected: boolean;
  onSelect: (on: boolean) => void;
  accounts: ReturnType<typeof useAccounts>;
  bankAccountId: string;
  onDecide: (row: Row, decision: object, remember?: boolean) => void;
}) {
  const [remember, setRemember] = useState(true);
  const money = (
    <span className={`tabular whitespace-nowrap ${isNegative(row.amount) ? '' : 'text-good'}`}>
      {isNegative(row.amount) ? '−' : '+'}
      {formatMoney(row.amount.replace('-', ''), currency).replace(`${currency} `, '')}
    </span>
  );
  return (
    <tr className="border-b border-line/60 align-top">
      {showControls && (
        <td className="py-2">
          {canManage && (
            <input
              type="checkbox"
              aria-label={`Select line ${row.rowNo}`}
              checked={selected}
              onChange={(e) => onSelect(e.target.checked)}
            />
          )}
        </td>
      )}
      <td className="tabular py-2 whitespace-nowrap text-ink-2">{formatDate(row.date)}</td>
      <td className="py-2">
        {row.description}
        {row.duplicate && (
          <span className="mt-0.5 block text-xs text-bad">⚠ {row.duplicate.reason}</span>
        )}
      </td>
      <td className="py-2 text-right">{money}</td>
      <td className="py-2 pl-4">
        {row.decision ? (
          <span className="block">{row.decision.label}</span>
        ) : row.status === 'SKIPPED' ? (
          <span className="text-ink-2">Skipped</span>
        ) : (
          <span className="text-ink-2">—</span>
        )}
        {row.suggestion && (
          <span className="block text-xs text-ink-2">
            {row.decision ? '' : `Suggested: ${row.suggestion.label} · `}
            {SOURCE_TEXT[row.suggestion.source] ?? row.suggestion.source} ·{' '}
            {Math.round(row.suggestion.confidence * 100)}% · {row.suggestion.reason}
          </span>
        )}
      </td>
      {showControls && (
        <td className="py-2">
          {canManage && (
            <div className="flex flex-wrap items-center gap-2">
              <AccountSelect
                accounts={accounts}
                value={row.decision?.type === 'ACCOUNT' ? (row.decision.accountId ?? '') : ''}
                onChange={(id) => id && onDecide(row, { type: 'ACCOUNT', accountId: id }, remember)}
                exclude={[bankAccountId]}
                label={`Account for line ${row.rowNo}`}
                placeholder={
                  row.decision?.type && row.decision.type !== 'ACCOUNT'
                    ? 'Post to an account instead…'
                    : 'Choose account…'
                }
                className="w-52"
              />
              <label
                className="flex items-center gap-1 text-xs text-ink-2"
                title="Create a rule and apply it to similar lines"
              >
                <input
                  type="checkbox"
                  checked={remember}
                  onChange={(e) => setRemember(e.target.checked)}
                />{' '}
                Remember
              </label>
              {row.status !== 'SKIPPED' ? (
                <button
                  type="button"
                  className="text-xs text-ink-2 hover:text-ink"
                  onClick={() => onDecide(row, { type: 'SKIP' })}
                >
                  Skip
                </button>
              ) : null}
              {(row.status === 'SKIPPED' || row.status === 'DUPLICATE') && (
                <button
                  type="button"
                  className="text-xs text-accent"
                  onClick={() => onDecide(row, { type: 'CLEAR' })}
                >
                  {row.status === 'DUPLICATE' ? 'Not a duplicate' : 'Undo skip'}
                </button>
              )}
            </div>
          )}
        </td>
      )}
    </tr>
  );
}

function MappingEditor({
  detail,
  base,
  onDone,
}: {
  detail: Detail;
  base: string;
  onDone: () => Promise<void>;
}) {
  const preview = detail.preview ?? [];
  const width = Math.max(0, ...preview.map((r) => r.length));
  const cols = Array.from({ length: width }, (_, i) => i);
  const [m, setM] = useState({
    headerRow: 0,
    dateColumn: 0,
    descriptionColumn: 1,
    amountMode: 'single',
    amountColumn: 2,
    debitColumn: 2,
    creditColumn: 3,
    dateFormat: 'DD/MM/YYYY',
    invertAmount: false,
  });
  const [error, setError] = useState<unknown>(null);
  const colName = (i: number) =>
    `${String.fromCharCode(65 + i)}${preview[m.headerRow]?.[i] ? ` · ${preview[m.headerRow]![i]}` : ''}`;
  const pick = (key: keyof typeof m, label: string) => (
    <label className="text-sm">
      <span className="mb-1 block text-xs text-ink-2">{label}</span>
      <select
        value={String(m[key])}
        onChange={(e) => setM({ ...m, [key]: Number(e.target.value) })}
        className="rounded-lg border border-line bg-surface px-2 py-1.5"
      >
        {cols.map((i) => (
          <option key={i} value={i}>
            {colName(i)}
          </option>
        ))}
      </select>
    </label>
  );

  async function save() {
    setError(null);
    try {
      await api(`${base}/mapping`, {
        method: 'PUT',
        body: {
          headerRow: m.headerRow,
          dateColumn: m.dateColumn,
          descriptionColumns: [m.descriptionColumn],
          ...(m.amountMode === 'single'
            ? { amountColumn: m.amountColumn }
            : { debitColumn: m.debitColumn, creditColumn: m.creditColumn }),
          dateFormat: m.dateFormat,
          invertAmount: m.invertAmount,
        },
      });
      await onDone();
    } catch (e) {
      setError(e);
    }
  }

  return (
    <div className="mx-auto max-w-5xl space-y-5">
      <h1 className="text-xl font-semibold">Map the columns of {detail.fileName}</h1>
      <p className="text-sm text-ink-2">
        The layout of this file was not recognised. Tell us which column holds what.
      </p>
      <Card title="File preview">
        <div className="overflow-x-auto">
          <table className="text-xs">
            <tbody>
              {preview.map((r, i) => (
                <tr key={i} className={i === m.headerRow ? 'font-semibold' : ''}>
                  <td className="pr-3 text-ink-2">{i}</td>
                  {r.map((cell, j) => (
                    <td key={j} className="border border-line px-2 py-1 whitespace-nowrap">
                      {cell}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>
      <Card title="Mapping">
        <div className="flex flex-wrap gap-3">
          <label className="text-sm">
            <span className="mb-1 block text-xs text-ink-2">Header row</span>
            <input
              type="number"
              min={0}
              max={20}
              value={m.headerRow}
              onChange={(e) => setM({ ...m, headerRow: Number(e.target.value) })}
              className="w-20 rounded-lg border border-line bg-surface px-2 py-1.5"
            />
          </label>
          {pick('dateColumn', 'Date')}
          {pick('descriptionColumn', 'Description')}
          <label className="text-sm">
            <span className="mb-1 block text-xs text-ink-2">Amounts</span>
            <select
              value={m.amountMode}
              onChange={(e) => setM({ ...m, amountMode: e.target.value })}
              className="rounded-lg border border-line bg-surface px-2 py-1.5"
            >
              <option value="single">One signed column</option>
              <option value="split">Separate debit and credit</option>
            </select>
          </label>
          {m.amountMode === 'single' ? (
            pick('amountColumn', 'Amount')
          ) : (
            <>
              {pick('debitColumn', 'Money out (debit)')}
              {pick('creditColumn', 'Money in (credit)')}
            </>
          )}
          <label className="text-sm">
            <span className="mb-1 block text-xs text-ink-2">Date format</span>
            <select
              value={m.dateFormat}
              onChange={(e) => setM({ ...m, dateFormat: e.target.value })}
              className="rounded-lg border border-line bg-surface px-2 py-1.5"
            >
              {DATE_FORMATS.map((f) => (
                <option key={f}>{f}</option>
              ))}
            </select>
          </label>
          <label className="flex items-center gap-2 self-end pb-2 text-sm">
            <input
              type="checkbox"
              checked={m.invertAmount}
              onChange={(e) => setM({ ...m, invertAmount: e.target.checked })}
            />{' '}
            Money out is shown as positive
          </label>
        </div>
        <div className="mt-4 flex items-center gap-3">
          <Button onClick={() => void save()}>Read the file</Button>
          <ErrorNote error={error} />
        </div>
      </Card>
    </div>
  );
}
