/** Due-date arithmetic for recurring templates, on ISO dates in UTC days. */

export type Frequency = 'WEEKLY' | 'MONTHLY' | 'QUARTERLY' | 'YEARLY';

export interface Schedule {
  frequency: Frequency;
  interval: number;
  dayOfMonth: number | null;
  startDate: string;
  endDate: string | null;
}

const MONTHS: Record<Exclude<Frequency, 'WEEKLY'>, number> = {
  MONTHLY: 1,
  QUARTERLY: 3,
  YEARLY: 12,
};

const daysInMonth = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();

/** Day `day` of month `m` (1-based, may overflow into later years), clamped to the month length. */
function monthDate(y: number, m: number, day: number): string {
  const d = new Date(Date.UTC(y, m - 1, 1));
  const yy = d.getUTCFullYear();
  const mm = d.getUTCMonth() + 1;
  const dd = Math.min(day, daysInMonth(yy, mm));
  return `${yy}-${String(mm).padStart(2, '0')}-${String(dd).padStart(2, '0')}`;
}

function addDaysIso(iso: string, n: number): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/**
 * Every due date of the schedule within [from, to], in order.
 * Weekly: start date, then every 7 x interval days.
 * Month based: the configured day (default: the start date's day) in the first
 * month on or after the start date, then every 1/3/12 x interval months. Short
 * months clamp the day, so 31 means "the last day of the month".
 */
export function dueDates(s: Schedule, from: string, to: string, limit = 400): string[] {
  const out: string[] = [];
  const end = s.endDate && s.endDate < to ? s.endDate : to;

  if (s.frequency === 'WEEKLY') {
    for (let d = s.startDate; d <= end && out.length < limit; d = addDaysIso(d, 7 * s.interval)) {
      if (d >= from) out.push(d);
    }
    return out;
  }

  const step = MONTHS[s.frequency] * s.interval;
  const sy = Number(s.startDate.slice(0, 4));
  const sm = Number(s.startDate.slice(5, 7));
  const day = s.dayOfMonth ?? Number(s.startDate.slice(8, 10));
  const firstMonth = monthDate(sy, sm, day) < s.startDate ? 1 : 0;
  for (let n = 0; out.length < limit; n++) {
    const d = monthDate(sy, sm + firstMonth + n * step, day);
    if (d > end) break;
    if (d >= from) out.push(d);
  }
  return out;
}

/** The first due date on or after `date`, or null when the schedule has ended. */
export function nextDueOnOrAfter(s: Schedule, date: string): string | null {
  return dueDates(s, date, addDaysIso(date, 3700), 1)[0] ?? null;
}
