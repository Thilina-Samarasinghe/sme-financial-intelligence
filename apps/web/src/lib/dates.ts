/** Date helpers on ISO strings (YYYY-MM-DD), all in UTC days to avoid timezone drift. */

export const todayIso = () => {
  const d = new Date();
  return new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate())).toISOString().slice(0, 10);
};

export const monthStart = (iso: string) => `${iso.slice(0, 7)}-01`;

export const monthEnd = (iso: string) => {
  const [y, m] = [Number(iso.slice(0, 4)), Number(iso.slice(5, 7))];
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
};

export const addMonths = (iso: string, n: number) => {
  const [y, m] = [Number(iso.slice(0, 4)), Number(iso.slice(5, 7))];
  return new Date(Date.UTC(y, m - 1 + n, 1)).toISOString().slice(0, 10);
};

export const addDaysIso = (iso: string, n: number) => {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};

/** First day of the fiscal year containing `iso` (Sri Lanka: April). */
export const fiscalYearStart = (iso: string, startMonth: number) => {
  const y = Number(iso.slice(0, 4));
  const m = Number(iso.slice(5, 7));
  return `${m >= startMonth ? y : y - 1}-${String(startMonth).padStart(2, '0')}-01`;
};

export interface Period {
  key: string;
  label: string;
  from: string;
  to: string;
}

/** Preset periods relative to an anchor date (usually the latest month with activity). */
export function periodPresets(anchor: string, fyStartMonth: number): Period[] {
  const thisMonth = { from: monthStart(anchor), to: monthEnd(anchor) };
  const lastMonthStart = addMonths(anchor, -1);
  const fy = fiscalYearStart(anchor, fyStartMonth);
  const prevFy = fiscalYearStart(addDaysIso(fy, -1), fyStartMonth);
  return [
    { key: 'month', label: 'This month', ...thisMonth },
    { key: 'last-month', label: 'Last month', from: lastMonthStart, to: monthEnd(lastMonthStart) },
    { key: 'last-3', label: 'Last 3 months', from: addMonths(anchor, -2), to: thisMonth.to },
    { key: 'fy', label: 'This fiscal year', from: fy, to: thisMonth.to },
    { key: 'prev-fy', label: 'Last fiscal year', from: prevFy, to: addDaysIso(fy, -1) },
    { key: 'last-12', label: 'Last 12 months', from: addMonths(anchor, -11), to: thisMonth.to },
  ];
}
