'use client';

import type { ScenarioAdjustment, ScenarioResult, ScenarioView } from '@finsight/shared';
import { useState } from 'react';
import { ScenarioChart } from '@/components/scenario-chart';
import { Button, Card, ErrorNote, StatTile, useLoad } from '@/components/ui';
import { api } from '@/lib/api';
import { useBusiness } from '@/lib/business';
import { addDaysIso, todayIso } from '@/lib/dates';
import { formatCompactMoney, formatDate, formatMoney, isNegative } from '@/lib/format';

type Kind = ScenarioAdjustment['type'];

const KINDS: Array<{ type: Kind; name: string; hint: string }> = [
  { type: 'sales_change', name: 'Sales change', hint: 'e.g. −20% in a slow season' },
  { type: 'new_hire', name: 'New employee', hint: 'salary + EPF 12% + ETF 3%' },
  { type: 'recurring_cost', name: 'Monthly cost', hint: 'rent increase, a new subscription' },
  { type: 'one_off', name: 'One-off payment or receipt', hint: 'stock purchase, loan received' },
  {
    type: 'collection_delay',
    name: 'Customers pay later',
    hint: 'every open invoice N days later',
  },
];

function blank(type: Kind): ScenarioAdjustment {
  const start = addDaysIso(todayIso(), 7);
  switch (type) {
    case 'sales_change':
      return { type, label: 'Sales change', percent: -20 };
    case 'new_hire':
      return {
        type,
        label: 'New employee',
        monthlySalary: '80000.00',
        dayOfMonth: 25,
        startDate: start,
      };
    case 'recurring_cost':
      return {
        type,
        label: 'Monthly cost',
        monthlyAmount: '25000.00',
        dayOfMonth: 1,
        startDate: start,
      };
    case 'one_off':
      return {
        type,
        label: 'Stock purchase',
        amount: '-500000.00',
        date: addDaysIso(todayIso(), 21),
      };
    case 'collection_delay':
      return { type, label: 'Customers pay later', days: 30 };
  }
}

const input = 'w-full rounded-lg border border-line bg-surface px-2 py-1.5 text-sm';

function Num({
  label,
  value,
  onChange,
  step,
}: {
  label: string;
  value: string | number;
  onChange: (v: string) => void;
  step?: string;
}) {
  return (
    <label className="text-xs text-ink-2">
      {label}
      <input
        className={`${input} tabular mt-1`}
        inputMode="decimal"
        step={step}
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
    </label>
  );
}

function DateField({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
}) {
  return (
    <label className="text-xs text-ink-2">
      {label}
      <input
        type="date"
        className={`${input} mt-1`}
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
    </label>
  );
}

function AdjustmentEditor({
  a,
  onChange,
}: {
  a: ScenarioAdjustment;
  onChange: (a: ScenarioAdjustment) => void;
}) {
  const set = (patch: Record<string, unknown>) =>
    onChange({ ...a, ...patch } as ScenarioAdjustment);
  switch (a.type) {
    case 'sales_change':
      return (
        <>
          <Num
            label="Change %"
            value={a.percent}
            onChange={(v) => set({ percent: Number(v) || 0 })}
          />
          <DateField
            label="From (optional)"
            value={a.startDate ?? ''}
            onChange={(v) => set({ startDate: v || undefined })}
          />
        </>
      );
    case 'new_hire':
      return (
        <>
          <Num
            label="Gross monthly salary"
            value={a.monthlySalary}
            onChange={(v) => set({ monthlySalary: v })}
          />
          <Num
            label="Payday"
            value={a.dayOfMonth}
            onChange={(v) => set({ dayOfMonth: Number(v) || 25 })}
          />
          <DateField label="Starts" value={a.startDate} onChange={(v) => set({ startDate: v })} />
        </>
      );
    case 'recurring_cost':
      return (
        <>
          <Num
            label="Per month"
            value={a.monthlyAmount}
            onChange={(v) => set({ monthlyAmount: v })}
          />
          <Num
            label="Day of month"
            value={a.dayOfMonth}
            onChange={(v) => set({ dayOfMonth: Number(v) || 1 })}
          />
          <DateField label="From" value={a.startDate} onChange={(v) => set({ startDate: v })} />
        </>
      );
    case 'one_off':
      return (
        <>
          <Num label="Amount (− = out)" value={a.amount} onChange={(v) => set({ amount: v })} />
          <DateField label="Date" value={a.date} onChange={(v) => set({ date: v })} />
        </>
      );
    case 'collection_delay':
      return (
        <Num
          label="Days later (− = earlier)"
          value={a.days}
          onChange={(v) => set({ days: Number(v) || 0 })}
        />
      );
  }
}

export default function ScenariosPage() {
  const business = useBusiness();
  const c = business.baseCurrency;
  const base = `/businesses/${business.id}/scenarios`;
  const canRun = business.role === 'OWNER' || business.role === 'ACCOUNTANT';
  const [adjustments, setAdjustments] = useState<ScenarioAdjustment[]>([blank('sales_change')]);
  const [minCash, setMinCash] = useState('0');
  const [name, setName] = useState('');
  const [savedId, setSavedId] = useState<string | null>(null);
  const [result, setResult] = useState<ScenarioResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  const { data: saved } = useLoad(() => api<ScenarioView[]>(base), [base, version]);

  const update = (i: number, a: ScenarioAdjustment) =>
    setAdjustments((xs) => xs.map((x, k) => (k === i ? a : x)));

  async function run(list = adjustments) {
    setBusy(true);
    setError(null);
    try {
      setResult(
        await api<ScenarioResult>(`${base}/run`, {
          method: 'POST',
          body: { adjustments: list, minCash: minCash || '0' },
        }),
      );
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }

  async function save() {
    setError(null);
    try {
      const body = { name: name.trim(), adjustments };
      const s = savedId
        ? await api<ScenarioView>(`${base}/${savedId}`, { method: 'PUT', body })
        : await api<ScenarioView>(base, { method: 'POST', body });
      setSavedId(s.id);
      setNotice(`Saved “${s.name}”.`);
      setVersion((v) => v + 1);
    } catch (e) {
      setError(e);
    }
  }

  async function remove(s: ScenarioView) {
    setError(null);
    try {
      await api(`${base}/${s.id}`, { method: 'DELETE' });
      if (savedId === s.id) setSavedId(null);
      setVersion((v) => v + 1);
    } catch (e) {
      setError(e);
    }
  }

  function load(s: ScenarioView) {
    setAdjustments(s.adjustments);
    setName(s.name);
    setSavedId(s.id);
    setNotice(null);
    void run(s.adjustments);
  }

  const last = result?.impact.at(-1);

  return (
    <div className="mx-auto max-w-5xl space-y-5">
      <header>
        <h1 className="text-xl font-semibold">Scenarios</h1>
        <p className="text-sm text-ink-2">
          What if sales drop, you hire someone or buy stock in bulk? Changes are applied to
          today&rsquo;s cash forecast, so the difference you see comes only from what you changed.
        </p>
      </header>
      {notice && <p className="text-sm text-good">✓ {notice}</p>}
      <ErrorNote error={error} />

      <div className="grid gap-5 lg:grid-cols-[1fr_16rem]">
        <Card title="Changes to test">
          <ul className="space-y-3">
            {adjustments.map((a, i) => (
              <li key={i} className="rounded-lg border border-line p-3">
                <div className="flex items-center justify-between gap-2">
                  <input
                    aria-label="Name of this change"
                    className="min-w-0 flex-1 bg-transparent text-sm font-medium"
                    value={a.label}
                    onChange={(e) => update(i, { ...a, label: e.target.value })}
                  />
                  <span className="text-xs text-ink-2">
                    {KINDS.find((k) => k.type === a.type)?.name}
                  </span>
                  <button
                    type="button"
                    className="rounded px-2 text-ink-2 hover:bg-hover hover:text-ink"
                    aria-label={`Remove ${a.label}`}
                    onClick={() => setAdjustments((xs) => xs.filter((_, k) => k !== i))}
                  >
                    ✕
                  </button>
                </div>
                <div className="mt-2 grid gap-2 sm:grid-cols-3">
                  <AdjustmentEditor a={a} onChange={(n) => update(i, n)} />
                </div>
              </li>
            ))}
          </ul>
          <div className="mt-3 flex flex-wrap gap-2">
            {KINDS.map((k) => (
              <button
                key={k.type}
                type="button"
                title={k.hint}
                disabled={adjustments.length >= 20}
                onClick={() => setAdjustments((xs) => [...xs, blank(k.type)])}
                className="rounded-full border border-line px-3 py-1 text-xs text-ink-2 hover:bg-hover hover:text-ink"
              >
                + {k.name}
              </button>
            ))}
          </div>
          <div className="mt-4 flex flex-wrap items-end gap-2 border-t border-line pt-4">
            <label className="text-xs text-ink-2">
              Warn below ({c})
              <input
                className={`${input} mt-1 w-32`}
                inputMode="decimal"
                value={minCash}
                onChange={(e) => setMinCash(e.target.value)}
              />
            </label>
            {canRun && (
              <Button onClick={() => void run()} disabled={busy || adjustments.length === 0}>
                {busy ? 'Simulating…' : 'Run scenario'}
              </Button>
            )}
            {canRun && (
              <>
                <input
                  aria-label="Scenario name"
                  placeholder="Name, to save it"
                  className={`${input} w-48`}
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                />
                <Button
                  variant="ghost"
                  onClick={() => void save()}
                  disabled={!name.trim() || adjustments.length === 0}
                >
                  {savedId ? 'Save changes' : 'Save'}
                </Button>
              </>
            )}
          </div>
        </Card>

        <Card title="Saved scenarios">
          {saved?.length === 0 && <p className="text-sm text-ink-2">None yet.</p>}
          <ul className="space-y-1">
            {saved?.map((s) => (
              <li key={s.id} className="flex items-center justify-between gap-2">
                <button
                  type="button"
                  className="min-w-0 truncate text-left text-sm hover:underline"
                  onClick={() => load(s)}
                >
                  {s.name}
                  <span className="block text-xs text-ink-2">
                    {s.adjustments.length} change{s.adjustments.length === 1 ? '' : 's'}
                  </span>
                </button>
                {canRun && (
                  <button
                    type="button"
                    aria-label={`Delete ${s.name}`}
                    className="rounded px-2 text-ink-2 hover:bg-hover hover:text-ink"
                    onClick={() => void remove(s)}
                  >
                    ✕
                  </button>
                )}
              </li>
            ))}
          </ul>
        </Card>
      </div>

      {result && (
        <div className={`space-y-5 ${busy ? 'opacity-60' : ''}`}>
          {result.alerts.map((a) => (
            <p
              key={a.date}
              role="alert"
              className={`flex gap-2 rounded-lg bg-warn px-3 py-2 text-sm ${a.severity === 'critical' ? 'text-bad' : 'text-ink'}`}
            >
              <span aria-hidden>{a.severity === 'critical' ? '⛔' : '⚠'}</span>
              <span>
                <strong>In this scenario:</strong> {a.message}
              </span>
            </p>
          ))}
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {result.impact.map((i) => (
              <StatTile
                key={i.days}
                label={`In ${i.days} days`}
                value={formatCompactMoney(i.scenarioP50, c)}
                delta={{
                  text: `${formatCompactMoney(i.difference, c)} vs baseline`,
                  direction:
                    Number(i.difference) > 0 ? 'up' : Number(i.difference) < 0 ? 'down' : 'flat',
                  good: Number(i.difference) === 0 ? null : Number(i.difference) > 0,
                }}
              />
            ))}
            <StatTile
              label="Lowest point"
              value={formatCompactMoney(result.lowest.p50, c)}
              hint={`${formatDate(result.lowest.date)} (could be ${formatCompactMoney(result.lowest.p10, c)})`}
            />
          </div>
          <Card
            title="Cash balance: baseline vs scenario"
            subtitle={
              result.baselineReused
                ? 'Baseline: today’s stored forecast (same data, not recomputed).'
                : 'Baseline: forecast computed for this run.'
            }
          >
            <ScenarioChart result={result} currency={c} minCash={Number(minCash) || 0} />
          </Card>
          <Card title="Where the difference comes from">
            <table className="w-full text-sm">
              <tbody>
                {result.effects.map((e) => (
                  <tr key={e.index} className="border-t border-line align-top first:border-t-0">
                    <td className="py-2">
                      <span className="font-medium">{e.label}</span>
                      <span className="block text-xs text-ink-2">{e.description}</span>
                    </td>
                    <td
                      className={`tabular py-2 text-right whitespace-nowrap ${isNegative(e.total) ? 'text-bad' : ''}`}
                    >
                      {formatMoney(e.total, c)}
                    </td>
                  </tr>
                ))}
                {last && (
                  <tr className="border-t border-line font-semibold">
                    <td className="py-2">Total over {last.days} days</td>
                    <td className="tabular py-2 text-right whitespace-nowrap">
                      {formatMoney(last.difference, c)}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
            {result.notes.map((n) => (
              <p key={n} className="mt-2 text-xs text-ink-2">
                {n}
              </p>
            ))}
          </Card>
        </div>
      )}
    </div>
  );
}
