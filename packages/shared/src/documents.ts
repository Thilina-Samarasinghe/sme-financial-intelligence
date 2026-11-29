import Decimal from 'decimal.js';
import { Money } from './money/money';

/**
 * Invoice / bill arithmetic, shared by the API (which stores it) and the web UI
 * (which previews it), so both always agree to the cent.
 *
 * Rounding policy (documented in the README):
 *  - line subtotal = round(quantity x unit price)
 *  - line tax      = round(line subtotal x rate)     (per line, banker's rounding)
 *  - totals        = sums of the rounded line values
 */
export interface DocumentLineAmountsInput {
  quantity: string;
  unitPrice: string;
  /** Fraction, e.g. "0.18". */
  taxRate: string;
}

export interface LineAmounts {
  subtotal: Money;
  taxAmount: Money;
  total: Money;
}

export function computeLine(line: DocumentLineAmountsInput, currency = 'LKR'): LineAmounts {
  const subtotal = Money.of(line.unitPrice, currency).times(line.quantity);
  const taxAmount = subtotal.times(line.taxRate);
  return { subtotal, taxAmount, total: subtotal.plus(taxAmount) };
}

export function computeDocument(lines: DocumentLineAmountsInput[], currency = 'LKR') {
  const computed = lines.map((l) => computeLine(l, currency));
  const subtotal = Money.sum(
    computed.map((c) => c.subtotal),
    currency,
  );
  const taxTotal = Money.sum(
    computed.map((c) => c.taxAmount),
    currency,
  );
  return { lines: computed, subtotal, taxTotal, total: subtotal.plus(taxTotal) };
}

/**
 * Splits a tax-inclusive total (e.g. a receipt) into subtotal + tax so that
 * subtotal + tax === total exactly.
 */
export function splitInclusive(total: string, taxRate: string, currency = 'LKR') {
  const gross = Money.of(total, currency).round();
  const subtotal = Money.of(
    new Decimal(gross.toStorageString()).dividedBy(new Decimal(1).plus(taxRate)),
    currency,
  ).round();
  return { subtotal, taxAmount: gross.minus(subtotal), total: gross };
}

export type AgingBucket = 'current' | 'd1_30' | 'd31_60' | 'd61_90' | 'd90_plus';
export const AGING_BUCKETS: readonly AgingBucket[] = [
  'current',
  'd1_30',
  'd31_60',
  'd61_90',
  'd90_plus',
];

/** Days past due -> aging bucket. Not yet due (<= 0) is "current". */
export function agingBucket(daysPastDue: number): AgingBucket {
  if (daysPastDue <= 0) return 'current';
  if (daysPastDue <= 30) return 'd1_30';
  if (daysPastDue <= 60) return 'd31_60';
  if (daysPastDue <= 90) return 'd61_90';
  return 'd90_plus';
}

/** Whole days between two ISO dates (b - a). */
export function daysBetween(a: string, b: string): number {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);
}

export function addDays(isoDate: string, days: number): string {
  const d = new Date(`${isoDate}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}
