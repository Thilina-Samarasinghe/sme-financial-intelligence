'use client';

import { useMemo } from 'react';
import { useBusiness } from '@/lib/business';
import { type Period, periodPresets, todayIso } from '@/lib/dates';

/** Preset periods first (the control every reader reaches for), then a custom range. */
export function PeriodPicker({
  value,
  onChange,
  anchor = todayIso(),
}: {
  value: { from: string; to: string };
  onChange: (p: { from: string; to: string }) => void;
  anchor?: string;
}) {
  const { fiscalYearStartMonth } = useBusiness();
  const presets = useMemo<Period[]>(
    () => periodPresets(anchor, fiscalYearStartMonth),
    [anchor, fiscalYearStartMonth],
  );
  const selected = presets.find((p) => p.from === value.from && p.to === value.to)?.key ?? 'custom';

  return (
    <div className="flex flex-wrap items-end gap-2 text-sm">
      <label>
        <span className="mb-1 block text-xs text-ink-2">Period</span>
        <select
          value={selected}
          onChange={(e) => {
            const p = presets.find((x) => x.key === e.target.value);
            if (p) onChange({ from: p.from, to: p.to });
          }}
          className="rounded-lg border border-line bg-surface px-3 py-2"
        >
          {presets.map((p) => (
            <option key={p.key} value={p.key}>
              {p.label}
            </option>
          ))}
          <option value="custom" disabled>
            Custom range
          </option>
        </select>
      </label>
      <label>
        <span className="mb-1 block text-xs text-ink-2">From</span>
        <input
          type="date"
          value={value.from}
          max={value.to}
          onChange={(e) => e.target.value && onChange({ ...value, from: e.target.value })}
          className="rounded-lg border border-line bg-surface px-3 py-2"
        />
      </label>
      <label>
        <span className="mb-1 block text-xs text-ink-2">To</span>
        <input
          type="date"
          value={value.to}
          min={value.from}
          onChange={(e) => e.target.value && onChange({ ...value, to: e.target.value })}
          className="rounded-lg border border-line bg-surface px-3 py-2"
        />
      </label>
    </div>
  );
}
