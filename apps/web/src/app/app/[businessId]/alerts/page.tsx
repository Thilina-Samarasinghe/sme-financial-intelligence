'use client';

import type { AlertView } from '@finsight/shared';
import { useState } from 'react';
import { Button, Card, ErrorNote, useLoad } from '@/components/ui';
import { api } from '@/lib/api';
import { useBusiness } from '@/lib/business';
import { formatDate, formatMoney } from '@/lib/format';

const TABS = [
  ['OPEN', 'Open'],
  ['DISMISSED', 'Dismissed'],
  ['RESOLVED', 'Resolved'],
  ['', 'All'],
] as const;

/** Severity always carries an icon and a word, never colour alone. */
const SEVERITY: Record<AlertView['severity'], { icon: string; label: string; tone: string }> = {
  critical: { icon: '⛔', label: 'Critical', tone: 'text-bad' },
  warning: { icon: '⚠', label: 'Warning', tone: 'text-ink' },
  info: { icon: 'ℹ', label: 'Info', tone: 'text-ink-2' },
};

export default function AlertsPage() {
  const business = useBusiness();
  const c = business.baseCurrency;
  const [status, setStatus] = useState<string>('OPEN');
  const [version, setVersion] = useState(0);
  const [error, setError] = useState<unknown>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const base = `/businesses/${business.id}`;
  const { data: alerts, loading } = useLoad(
    () => api<AlertView[]>(`${base}/alerts`, { query: { status } }),
    [base, status, version],
  );
  const canAct = business.role === 'OWNER' || business.role === 'ACCOUNTANT';

  async function scan() {
    setBusy(true);
    setError(null);
    try {
      const r = await api<{ scanned: number; flagged: number; newAlerts: number }>(
        `${base}/intelligence/anomalies/scan`,
        {
          method: 'POST',
          body: {},
        },
      );
      setNotice(
        `Checked ${r.scanned} payments and 90 days of sales: ${r.newAlerts} new alert${r.newAlerts === 1 ? '' : 's'}.`,
      );
      setVersion((v) => v + 1);
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }

  async function review(a: AlertView, next: AlertView['status']) {
    setError(null);
    try {
      await api(`${base}/alerts/${a.id}`, { method: 'PATCH', body: { status: next } });
      setVersion((v) => v + 1);
    } catch (e) {
      setError(e);
    }
  }

  return (
    <div className="mx-auto max-w-4xl space-y-5">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold">Alerts</h1>
          <p className="text-sm text-ink-2">
            Things worth a second look: unusual payments, possible duplicates, slow sales days and
            cash shortfalls. An alert means &ldquo;please check&rdquo;, not &ldquo;something is
            wrong&rdquo;.
          </p>
        </div>
        {canAct && (
          <Button onClick={() => void scan()} disabled={busy}>
            {busy ? 'Checking…' : 'Check for anomalies'}
          </Button>
        )}
      </header>
      {notice && <p className="text-sm text-good">✓ {notice}</p>}
      <ErrorNote error={error} />

      <div role="tablist" aria-label="Alert status" className="flex gap-1">
        {TABS.map(([value, label]) => (
          <button
            key={label}
            role="tab"
            type="button"
            aria-selected={status === value}
            onClick={() => setStatus(value)}
            className={`rounded-lg px-3 py-1.5 text-sm ${status === value ? 'bg-hover font-medium text-ink' : 'text-ink-2 hover:bg-hover'}`}
          >
            {label}
          </button>
        ))}
      </div>

      <div className={`space-y-3 ${loading ? 'opacity-60' : ''}`}>
        {alerts?.length === 0 && (
          <Card>
            <p className="text-sm text-ink-2">
              {status === 'OPEN' ? 'Nothing needs your attention right now.' : 'No alerts here.'}
            </p>
          </Card>
        )}
        {alerts?.map((a) => {
          const s = SEVERITY[a.severity];
          return (
            <article key={a.id} className="rounded-xl border border-line bg-surface p-4">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0 flex-1">
                  <p className={`text-xs font-medium ${s.tone}`}>
                    <span aria-hidden>{s.icon}</span> {s.label}
                    <span className="font-normal text-ink-2">
                      {' · '}
                      {a.type === 'CASH_SHORTFALL' ? 'Cash forecast' : 'Anomaly'}
                      {a.date ? ` · ${formatDate(a.date)}` : ''}
                    </span>
                  </p>
                  <h2 className="mt-1 font-semibold">{a.title}</h2>
                  <p className="mt-0.5 text-sm text-ink-2">{a.message}</p>
                  {a.note && <p className="mt-1 text-xs text-ink-2">Note: {a.note}</p>}
                </div>
                {a.amount && (
                  <p className="tabular text-sm font-semibold">{formatMoney(a.amount, c)}</p>
                )}
              </div>
              {canAct && (
                <div className="mt-3 flex flex-wrap gap-2">
                  {a.status === 'OPEN' ? (
                    <>
                      <Button variant="ghost" onClick={() => void review(a, 'RESOLVED')}>
                        Dealt with
                      </Button>
                      <Button variant="ghost" onClick={() => void review(a, 'DISMISSED')}>
                        Not a problem
                      </Button>
                    </>
                  ) : (
                    <Button variant="ghost" onClick={() => void review(a, 'OPEN')}>
                      Reopen
                    </Button>
                  )}
                </div>
              )}
            </article>
          );
        })}
      </div>
    </div>
  );
}
