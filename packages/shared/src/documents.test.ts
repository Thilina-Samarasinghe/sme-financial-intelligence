import { describe, expect, it } from 'vitest';
import {
  addDays,
  agingBucket,
  computeDocument,
  computeLine,
  daysBetween,
  splitInclusive,
} from './documents';

describe('document maths', () => {
  it('computes a VAT line exactly', () => {
    const l = computeLine({ quantity: '3', unitPrice: '1250.50', taxRate: '0.18' });
    expect([l.subtotal, l.taxAmount, l.total].map((m) => m.toJSON().amount)).toEqual([
      '3751.50',
      '675.27',
      '4426.77',
    ]);
  });

  it('rounds tax per line and sums rounded lines', () => {
    const doc = computeDocument([
      { quantity: '1', unitPrice: '0.05', taxRate: '0.18' }, // tax 0.009 -> 0.01
      { quantity: '1', unitPrice: '0.05', taxRate: '0.18' },
    ]);
    expect(doc.taxTotal.toJSON().amount).toBe('0.02');
    expect(doc.total.toJSON().amount).toBe('0.12');
  });

  it('handles fractional quantities', () => {
    const l = computeLine({ quantity: '2.5', unitPrice: '480.00', taxRate: '0' });
    expect(l.total.toJSON().amount).toBe('1200.00');
  });

  it('splits a tax-inclusive receipt so the parts add up exactly', () => {
    const s = splitInclusive('1180.00', '0.18');
    expect(s.subtotal.toJSON().amount).toBe('1000.00');
    expect(s.taxAmount.toJSON().amount).toBe('180.00');
    const odd = splitInclusive('99.99', '0.18');
    expect(odd.subtotal.plus(odd.taxAmount).equals(odd.total)).toBe(true);
  });

  it('buckets days past due', () => {
    expect([-5, 0, 1, 30, 31, 60, 61, 90, 91, 400].map(agingBucket)).toEqual([
      'current',
      'current',
      'd1_30',
      'd1_30',
      'd31_60',
      'd31_60',
      'd61_90',
      'd61_90',
      'd90_plus',
      'd90_plus',
    ]);
  });

  it('does date arithmetic in UTC days', () => {
    expect(addDays('2026-01-31', 30)).toBe('2026-03-02');
    expect(daysBetween('2026-03-01', '2026-03-31')).toBe(30);
  });
});
