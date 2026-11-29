import { describe, expect, it } from 'vitest';
import { Money } from './money';

describe('Money', () => {
  it('avoids floating point errors', () => {
    expect(Money.of('0.1').plus(Money.of('0.2')).equals(Money.of('0.3'))).toBe(true);
  });

  it('defaults to LKR', () => {
    expect(Money.of(100).currency).toBe('LKR');
  });

  it('rejects mixed currencies', () => {
    expect(() => Money.of(1, 'LKR').plus(Money.of(1, 'USD'))).toThrow(/Currency mismatch/);
  });

  it('applies tax rates with banker rounding to minor units', () => {
    expect(Money.of('1000.25').times('0.18').toJSON()).toEqual({
      amount: '180.04',
      currency: 'LKR',
    });
    expect(Money.of('0.125').round().toStorageString()).toBe('0.1200');
    expect(Money.of('0.135').round().toStorageString()).toBe('0.1400');
  });

  it('allocates without losing cents', () => {
    const parts = Money.of('100.00').allocate(3);
    expect(parts.map((p) => p.toJSON().amount)).toEqual(['33.34', '33.33', '33.33']);
    expect(Money.sum(parts).equals(Money.of(100))).toBe(true);
  });

  it('allocates negative amounts exactly', () => {
    const parts = Money.of('-10.00').allocate(3);
    expect(Money.sum(parts).equals(Money.of(-10))).toBe(true);
  });

  it('serialises at storage scale', () => {
    expect(Money.of('1250000').toStorageString()).toBe('1250000.0000');
  });

  it('formats with western and lakh grouping', () => {
    expect(Money.of('1250000').format()).toBe('LKR 1,250,000.00');
    expect(Money.of('1250000').format({ grouping: 'lakh' })).toBe('LKR 12,50,000.00');
  });
});
