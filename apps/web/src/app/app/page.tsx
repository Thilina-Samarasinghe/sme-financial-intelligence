'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { type FormEvent, useState } from 'react';
import { RequireAuth } from '@/components/require-auth';
import { Button, ErrorNote, Field } from '@/components/ui';
import { api } from '@/lib/api';
import { useAuth } from '@/lib/auth';

const TYPES = ['GENERAL', 'RETAIL', 'RESTAURANT', 'SERVICES', 'DISTRIBUTION'] as const;

function Businesses() {
  const { me, reload, logout } = useAuth();
  const router = useRouter();
  const [error, setError] = useState<unknown>(null);
  const [creating, setCreating] = useState(false);

  async function create(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    setCreating(true);
    try {
      const b = await api<{ id: string }>('/businesses', {
        method: 'POST',
        body: {
          name: String(f.get('name')),
          type: String(f.get('type')),
          ...(f.get('vatNo') ? { vatNo: String(f.get('vatNo')) } : {}),
        },
      });
      await reload();
      router.push(`/app/${b.id}`);
    } catch (err) {
      setError(err);
    } finally {
      setCreating(false);
    }
  }

  return (
    <main className="mx-auto max-w-3xl px-4 py-10">
      <header className="mb-6 flex items-center justify-between">
        <div>
          <p className="text-sm font-medium tracking-wide text-accent uppercase">FinSight SME</p>
          <h1 className="text-2xl font-semibold">Your businesses</h1>
        </div>
        <Button variant="ghost" onClick={() => void logout()}>
          Sign out
        </Button>
      </header>
      <ul className="grid gap-3 sm:grid-cols-2">
        {me?.businesses.map((b) => (
          <li key={b.id}>
            <Link
              href={`/app/${b.id}`}
              className="block rounded-xl border border-line bg-surface p-4 hover:bg-hover"
            >
              <p className="font-medium">{b.name}</p>
              <p className="text-xs text-ink-2">
                {b.type.toLowerCase()} · {b.baseCurrency} · {b.role.toLowerCase()}
              </p>
            </Link>
          </li>
        ))}
      </ul>
      <form
        onSubmit={create}
        className="mt-8 space-y-3 rounded-xl border border-line bg-surface p-5"
      >
        <h2 className="text-sm font-semibold">Add a business</h2>
        <Field label="Business name" name="name" required minLength={2} />
        <label className="block text-sm">
          <span className="mb-1 block text-xs text-ink-2">
            Business type (sets the chart of accounts)
          </span>
          <select name="type" className="w-full rounded-lg border border-line bg-surface px-3 py-2">
            {TYPES.map((t) => (
              <option key={t} value={t}>
                {t[0] + t.slice(1).toLowerCase()}
              </option>
            ))}
          </select>
        </label>
        <Field label="VAT number (optional)" name="vatNo" />
        <ErrorNote error={error} />
        <Button type="submit" disabled={creating}>
          {creating ? 'Creating…' : 'Create business'}
        </Button>
      </form>
    </main>
  );
}

export default function BusinessesPage() {
  return (
    <RequireAuth>
      <Businesses />
    </RequireAuth>
  );
}
