'use client';

import { useRouter, useSearchParams } from 'next/navigation';
import { type FormEvent, Suspense, useEffect, useState } from 'react';
import { Button, ErrorNote, Field } from '@/components/ui';
import { useAuth } from '@/lib/auth';

function LoginForm() {
  const params = useSearchParams();
  const [mode, setMode] = useState<'login' | 'register'>(
    params.get('mode') === 'register' ? 'register' : 'login',
  );
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const { login, register, status } = useAuth();
  const router = useRouter();

  useEffect(() => {
    if (status === 'authenticated') router.replace('/app');
  }, [status, router]);

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    setBusy(true);
    setError(null);
    try {
      if (mode === 'login') await login(String(f.get('email')), String(f.get('password')));
      else
        await register(
          String(f.get('fullName')),
          String(f.get('email')),
          String(f.get('password')),
        );
      router.replace('/app');
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="mx-auto flex min-h-screen max-w-sm flex-col justify-center px-4">
      <p className="text-sm font-medium tracking-wide text-accent uppercase">FinSight SME</p>
      <h1 className="mt-1 mb-6 text-2xl font-semibold">
        {mode === 'login' ? 'Sign in' : 'Create your account'}
      </h1>
      <form onSubmit={submit} className="space-y-3 rounded-xl border border-line bg-surface p-5">
        {mode === 'register' && (
          <Field label="Full name" name="fullName" required minLength={2} autoComplete="name" />
        )}
        <Field
          label="Email"
          name="email"
          type="email"
          required
          autoComplete="email"
          defaultValue={mode === 'login' ? 'demo@finsight.lk' : ''}
        />
        <Field
          label="Password"
          name="password"
          type="password"
          required
          minLength={mode === 'register' ? 10 : 1}
          autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
        />
        <ErrorNote error={error} />
        <Button type="submit" disabled={busy} className="w-full">
          {busy ? 'Please wait…' : mode === 'login' ? 'Sign in' : 'Create account'}
        </Button>
      </form>
      <button
        type="button"
        className="mt-4 text-sm text-ink-2 hover:text-ink"
        onClick={() => {
          setMode(mode === 'login' ? 'register' : 'login');
          setError(null);
        }}
      >
        {mode === 'login' ? 'New here? Create an account' : 'Already registered? Sign in'}
      </button>
      {mode === 'login' && (
        <p className="mt-6 text-xs text-ink-2">
          Demo: demo@finsight.lk / demo-password-123 (after running the data generator)
        </p>
      )}
    </main>
  );
}

export default function LoginPage() {
  return (
    <Suspense>
      <LoginForm />
    </Suspense>
  );
}
