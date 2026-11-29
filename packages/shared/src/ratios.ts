import Decimal from 'decimal.js';

/**
 * Exact ratio helpers for KPIs. Inputs are decimal strings; outputs are decimal
 * strings with one decimal place, or null when the ratio is undefined
 * (division by zero) or not meaningful.
 */
// Displayed ratios round half up (41.25% -> 41.3%); money itself uses banker's rounding.
const D = Decimal.clone({ precision: 34, rounding: Decimal.ROUND_HALF_UP });

const oneDp = (d: Decimal) => d.toDecimalPlaces(1).toFixed(1);

/** numerator / denominator x 100, e.g. margins. */
export function percentOf(numerator: string, denominator: string): string | null {
  const den = new D(denominator);
  if (den.isZero()) return null;
  return oneDp(new D(numerator).dividedBy(den).times(100));
}

/** Percent change from previous to current. Null when previous is zero. */
export function percentChange(current: string, previous: string): string | null {
  const prev = new D(previous);
  if (prev.isZero()) return null;
  return oneDp(new D(current).minus(prev).dividedBy(prev.abs()).times(100));
}

/** Change in percentage points between two percent strings (for margins). */
export function pointChange(current: string | null, previous: string | null): string | null {
  if (current === null || previous === null) return null;
  return oneDp(new D(current).minus(previous));
}

/** balance / flow x days, e.g. DSO = receivables / revenue(90d) x 90. */
export function daysOutstanding(balance: string, flow: string, days: number): string | null {
  const f = new D(flow);
  if (f.lte(0)) return null;
  return oneDp(new D(balance).dividedBy(f).times(days));
}

/** Months of cash left at a monthly net outflow; null when there is no outflow. */
export function runwayMonths(cash: string, monthlyNetFlow: string): string | null {
  const flow = new D(monthlyNetFlow);
  if (flow.gte(0)) return null;
  const c = new D(cash);
  if (c.lte(0)) return '0.0';
  return oneDp(c.dividedBy(flow.negated()));
}
