'use client';

import { useState } from 'react';
import { Button, Card, ErrorNote, useLoad } from '@/components/ui';
import { api } from '@/lib/api';
import { useBusiness } from '@/lib/business';

interface Preferences {
  reportEmails: boolean;
  receivesReports: boolean;
}

export default function SettingsPage() {
  const business = useBusiness();
  const base = `/businesses/${business.id}`;
  const [version, setVersion] = useState(0);
  const [error, setError] = useState<unknown>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const { data: prefs } = useLoad(
    () => api<Preferences>(`${base}/me/preferences`),
    [base, version],
  );
  const reportRole = business.role === 'OWNER' || business.role === 'ACCOUNTANT';

  async function run(fn: () => Promise<string>) {
    setBusy(true);
    setError(null);
    try {
      setNotice(await fn());
      setVersion((v) => v + 1);
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mx-auto max-w-3xl space-y-5">
      <header>
        <h1 className="text-xl font-semibold">Settings</h1>
        <p className="text-sm text-ink-2">Your own settings for {business.name}.</p>
      </header>
      {notice && (
        <p role="status" className="text-sm text-good">
          ✓ {notice}
        </p>
      )}
      <ErrorNote error={error} />

      <Card
        title="Monthly report email"
        subtitle="On the 1st of each month: last month's results, your cash position and anything that needs attention."
      >
        {prefs && (
          <label className="flex items-center gap-3 text-sm">
            <input
              type="checkbox"
              className="h-4 w-4 accent-[var(--accent)]"
              checked={prefs.reportEmails}
              disabled={busy}
              onChange={(e) => {
                const on = e.target.checked;
                void run(async () => {
                  await api(`${base}/me/preferences`, {
                    method: 'PATCH',
                    body: { reportEmails: on },
                  });
                  return on
                    ? 'You will receive the monthly report.'
                    : 'Monthly report emails turned off.';
                });
              }}
            />
            Email me the monthly report
          </label>
        )}
        {!reportRole && (
          <p className="mt-2 text-xs text-ink-2">
            Monthly reports go to owners and accountants. You can still send yourself a sample.
          </p>
        )}
        <div className="mt-4">
          <Button
            variant="ghost"
            disabled={busy}
            onClick={() =>
              void run(async () => {
                const r = await api<{ month: string; to: string }>(`${base}/reports/email-test`, {
                  method: 'POST',
                  body: {},
                });
                return `Sample report for ${r.month} sent to ${r.to}.`;
              })
            }
          >
            Email me a sample now
          </Button>
        </div>
      </Card>
    </div>
  );
}
