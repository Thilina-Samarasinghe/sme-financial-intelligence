'use client';

import type { HealthScoreView } from '@finsight/shared';
import { useState } from 'react';
import { Button, Card, ErrorNote, TableView, useLoad } from '@/components/ui';
import { api, ApiError } from '@/lib/api';
import { useBusiness } from '@/lib/business';
import { formatDate } from '@/lib/format';

/**
 * Health score: a hero number (it is a single headline, not a chart), then one
 * meter per component. Meters use a single hue (series 1) for magnitude; the grade
 * is always written out, so nothing depends on colour.
 */
export default function HealthPage() {
  const business = useBusiness();
  const base = `/businesses/${business.id}/intelligence/health-score`;
  const [version, setVersion] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const { data, error: loadError } = useLoad(
    () => api<HealthScoreView>(`${base}/latest`),
    [base, version],
  );
  const none = loadError instanceof ApiError && loadError.code === 'NO_HEALTH_SCORE';
  const canRun = business.role === 'OWNER' || business.role === 'ACCOUNTANT';

  async function run() {
    setBusy(true);
    setError(null);
    try {
      await api(base, { method: 'POST', body: {} });
      setVersion((v) => v + 1);
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mx-auto max-w-4xl space-y-5">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold">Financial health</h1>
          <p className="text-sm text-ink-2">
            Five ratios from your own books, each explained. The formula is fixed and documented, so
            you can check it.
          </p>
        </div>
        {canRun && (
          <Button onClick={() => void run()} disabled={busy}>
            {busy ? 'Calculating…' : data ? 'Recalculate' : 'Calculate'}
          </Button>
        )}
      </header>
      <ErrorNote error={error ?? (none ? null : loadError)} />
      {none && (
        <Card>
          <p className="text-sm text-ink-2">No score yet.</p>
        </Card>
      )}

      {data && (
        <>
          <Card>
            <div className="flex flex-wrap items-end gap-x-6 gap-y-2">
              <p className="tabular text-6xl font-semibold tracking-tight">
                {data.score}
                <span className="text-xl font-normal text-ink-2"> / 100</span>
              </p>
              <div className="pb-2">
                <p className="text-lg font-semibold">{data.grade}</p>
                <p className="text-xs text-ink-2">
                  as of {formatDate(data.asOf)} · 80+ Strong, 65+ Healthy, 45+ Watch, below 45 At
                  risk
                </p>
              </div>
            </div>
          </Card>

          <Card title="What makes up the score">
            <ul className="space-y-4">
              {data.components.map((c) => (
                <li key={c.key}>
                  <div className="flex flex-wrap items-baseline justify-between gap-2 text-sm">
                    <span className="font-medium">{c.label}</span>
                    <span className="tabular text-ink-2">
                      <span className="text-ink">{c.display}</span> · {Math.round(c.score)}/100 ·
                      weight {Math.round(c.weight * 100)}% ·{' '}
                      <span className="text-ink">+{c.contribution.toFixed(1)}</span>
                    </span>
                  </div>
                  <div
                    className="mt-1.5 h-2 rounded-full bg-hover"
                    role="meter"
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={Math.round(c.score)}
                    aria-label={`${c.label} score`}
                  >
                    <div
                      className="h-2 rounded-full"
                      style={{ width: `${Math.max(2, c.score)}%`, background: 'var(--series-1)' }}
                    />
                  </div>
                  <p className="mt-1 text-xs text-ink-2">{c.explanation}</p>
                </li>
              ))}
            </ul>
            <TableView
              caption="Health score components"
              columns={['Component', 'Value', 'Score', 'Weight', 'Points']}
              rows={data.components.map((c) => [
                c.label,
                c.display,
                String(Math.round(c.score)),
                `${Math.round(c.weight * 100)}%`,
                c.contribution.toFixed(1),
              ])}
            />
            <p className="mt-3 text-xs text-ink-2">{data.method}</p>
          </Card>
        </>
      )}
    </div>
  );
}
