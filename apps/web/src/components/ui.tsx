'use client';

import type { StatementSection } from '@finsight/shared';
import {
  type ButtonHTMLAttributes,
  type InputHTMLAttributes,
  type ReactNode,
  useEffect,
  useState,
} from 'react';
import { ApiError } from '@/lib/api';
import { formatAmount, isNegative } from '@/lib/format';

export function Card({
  title,
  subtitle,
  actions,
  children,
  className = '',
}: {
  title?: string;
  subtitle?: string;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={`rounded-xl border border-line bg-surface p-5 ${className}`}>
      {(title || actions) && (
        <header className="mb-4 flex items-start justify-between gap-4">
          <div>
            {title && <h2 className="text-sm font-semibold text-ink">{title}</h2>}
            {subtitle && <p className="mt-0.5 text-xs text-ink-2">{subtitle}</p>}
          </div>
          {actions}
        </header>
      )}
      {children}
    </section>
  );
}

export interface Delta {
  text: string;
  direction: 'up' | 'down' | 'flat';
  /** Whether this direction is good for the business (revenue up = good, expenses up = bad). */
  good: boolean | null;
}

/** Stat tile: label, value, optional signed delta vs a named period (icon + colour, never colour alone). */
export function StatTile({
  label,
  value,
  delta,
  hint,
}: {
  label: string;
  value: string;
  delta?: Delta | null;
  hint?: string;
}) {
  const tone =
    delta?.good === null || !delta ? 'text-ink-2' : delta.good ? 'text-good' : 'text-bad';
  const arrow = delta?.direction === 'up' ? '▲' : delta?.direction === 'down' ? '▼' : '■';
  return (
    <div className="rounded-xl border border-line bg-surface p-4">
      <p className="text-xs text-ink-2">{label}</p>
      <p className="tabular mt-1 text-2xl font-semibold tracking-tight text-ink">{value}</p>
      {delta && (
        <p className={`tabular mt-1 text-xs ${tone}`}>
          <span aria-hidden>{arrow}</span> {delta.text}
        </p>
      )}
      {hint && <p className="mt-1 text-xs text-ink-2">{hint}</p>}
    </div>
  );
}

export function Button({
  variant = 'primary',
  className = '',
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: 'primary' | 'ghost' }) {
  const styles =
    variant === 'primary'
      ? 'bg-accent text-white hover:opacity-90 disabled:opacity-50'
      : 'border border-line text-ink hover:bg-hover';
  return (
    <button
      className={`rounded-lg px-3 py-2 text-sm font-medium transition ${styles} ${className}`}
      {...props}
    />
  );
}

export function Field({
  label,
  ...props
}: InputHTMLAttributes<HTMLInputElement> & { label: string }) {
  return (
    <label className="block text-sm">
      <span className="mb-1 block text-xs text-ink-2">{label}</span>
      <input
        className="w-full rounded-lg border border-line bg-surface px-3 py-2 text-ink"
        {...props}
      />
    </label>
  );
}

export function Amount({
  value,
  currency,
  strong = false,
}: {
  value: string;
  currency: string;
  strong?: boolean;
}) {
  return (
    <span
      className={`tabular ${strong ? 'font-semibold' : ''} ${isNegative(value) ? 'text-bad' : ''}`}
    >
      {isNegative(value)
        ? `(${formatAmount(value.slice(1), currency)})`
        : formatAmount(value, currency)}
    </span>
  );
}

/** A statement section: account lines and a total row. Negative amounts in brackets. */
export function SectionRows({
  section,
  currency,
  showTotal = true,
}: {
  section: StatementSection;
  currency: string;
  showTotal?: boolean;
}) {
  return (
    <>
      <tr>
        <th
          colSpan={2}
          className="pt-4 pb-1 text-left text-xs font-semibold uppercase tracking-wide text-ink-2"
        >
          {section.label}
        </th>
      </tr>
      {section.lines.length === 0 && (
        <tr>
          <td className="py-1 pl-3 text-sm text-ink-2 italic" colSpan={2}>
            No activity
          </td>
        </tr>
      )}
      {section.lines.map((l) => (
        <tr key={`${l.accountId ?? l.name}`} className="border-b border-line/50">
          <td className="py-1.5 pl-3 text-sm">
            {l.code && <span className="tabular mr-2 text-ink-2">{l.code}</span>}
            {l.name}
          </td>
          <td className="py-1.5 text-right text-sm">
            <Amount value={l.amount} currency={currency} />
          </td>
        </tr>
      ))}
      {showTotal && (
        <TotalRow
          label={`Total ${section.label.toLowerCase()}`}
          value={section.total}
          currency={currency}
        />
      )}
    </>
  );
}

export function TotalRow({
  label,
  value,
  currency,
  emphasis = false,
}: {
  label: string;
  value: string;
  currency: string;
  emphasis?: boolean;
}) {
  return (
    <tr className={emphasis ? 'border-t-2 border-ink' : 'border-t border-line'}>
      <td className={`py-2 text-sm ${emphasis ? 'font-semibold' : 'font-medium'}`}>{label}</td>
      <td className="py-2 text-right text-sm">
        <Amount value={value} currency={currency} strong />
      </td>
    </tr>
  );
}

export function CheckBadge({
  ok,
  okText,
  failText,
}: {
  ok: boolean;
  okText: string;
  failText: string;
}) {
  return (
    <span
      className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs ${ok ? 'text-good' : 'bg-warn text-bad'}`}
    >
      <span aria-hidden>{ok ? '✓' : '!'}</span>
      {ok ? okText : failText}
    </span>
  );
}

export function ErrorNote({ error }: { error: unknown }) {
  if (!error) return null;
  const message =
    error instanceof ApiError ? `${error.message} (${error.code})` : 'Something went wrong';
  return <p className="rounded-lg bg-warn px-3 py-2 text-sm text-bad">{message}</p>;
}

/**
 * Fetches data and keeps the previous result on screen while refetching
 * (shown at reduced opacity): no skeleton flash, no layout jump.
 */
export function useLoad<T>(load: () => Promise<T>, deps: unknown[]) {
  const [data, setData] = useState<T | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<unknown>(null);
  useEffect(() => {
    let active = true;
    setLoading(true);
    load()
      .then((d) => {
        if (!active) return;
        setData(d);
        setError(null);
      })
      .catch((e: unknown) => active && setError(e))
      .finally(() => active && setLoading(false));
    return () => {
      active = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  return { data, loading, error };
}

/** Every chart offers its numbers as a table (accessibility + low-contrast relief). */
export function TableView({
  caption,
  columns,
  rows,
}: {
  caption: string;
  columns: string[];
  rows: Array<Array<string>>;
}) {
  return (
    <details className="mt-3 text-sm">
      <summary className="cursor-pointer text-xs text-ink-2 hover:text-ink">View as table</summary>
      <div className="mt-2 max-h-72 overflow-auto">
        <table className="w-full">
          <caption className="sr-only">{caption}</caption>
          <thead>
            <tr>
              {columns.map((c, i) => (
                <th
                  key={c}
                  className={`border-b border-line py-1 text-xs font-medium text-ink-2 ${i ? 'text-right' : 'text-left'}`}
                >
                  {c}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r[0]}>
                {r.map((cell, i) => (
                  <td key={i} className={`tabular py-1 ${i ? 'text-right' : ''}`}>
                    {cell}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  );
}
