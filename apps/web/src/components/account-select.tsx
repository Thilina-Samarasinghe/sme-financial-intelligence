'use client';

import type { AccountOption } from '@/lib/use-accounts';

const GROUPS: Array<[AccountOption['type'], string]> = [
  ['EXPENSE', 'Expenses'],
  ['REVENUE', 'Revenue'],
  ['ASSET', 'Assets'],
  ['LIABILITY', 'Liabilities'],
  ['EQUITY', 'Equity'],
];

/** Native select grouped by account type (keyboard and screen-reader friendly). */
export function AccountSelect({
  accounts,
  value,
  onChange,
  exclude = [],
  label,
  className = '',
  placeholder = 'Choose account…',
}: {
  accounts: AccountOption[];
  value: string;
  onChange: (id: string) => void;
  exclude?: string[];
  label: string;
  className?: string;
  placeholder?: string;
}) {
  return (
    <select
      aria-label={label}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      className={`max-w-full rounded-md border border-line bg-surface px-2 py-1 text-sm ${className}`}
    >
      <option value="">{placeholder}</option>
      {GROUPS.map(([type, name]) => {
        const items = accounts.filter((a) => a.type === type && !exclude.includes(a.id));
        return items.length ? (
          <optgroup key={type} label={name}>
            {items.map((a) => (
              <option key={a.id} value={a.id}>
                {a.code} {a.name}
              </option>
            ))}
          </optgroup>
        ) : null;
      })}
    </select>
  );
}
