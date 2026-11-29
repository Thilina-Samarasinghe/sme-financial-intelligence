import { describe, expect, it } from 'vitest';
import { daysOutstanding, percentChange, percentOf, pointChange, runwayMonths } from './ratios';

describe('ratios', () => {
  it('computes margins and handles zero revenue', () => {
    expect(percentOf('41250.00', '100000.00')).toBe('41.3');
    expect(percentOf('-5000', '100000')).toBe('-5.0');
    expect(percentOf('1', '0')).toBeNull();
  });

  it('computes percent change against the absolute previous value', () => {
    expect(percentChange('120', '100')).toBe('20.0');
    expect(percentChange('-50', '-100')).toBe('50.0'); // a loss halved is an improvement
    expect(percentChange('10', '0')).toBeNull();
  });

  it('computes margin changes in points', () => {
    expect(pointChange('41.3', '38.0')).toBe('3.3');
    expect(pointChange(null, '1.0')).toBeNull();
  });

  it('computes days outstanding', () => {
    expect(daysOutstanding('300000', '900000', 90)).toBe('30.0');
    expect(daysOutstanding('1', '0', 90)).toBeNull();
  });

  it('computes runway only when cash is flowing out', () => {
    expect(runwayMonths('1200000', '-200000')).toBe('6.0');
    expect(runwayMonths('1200000', '50000')).toBeNull();
    expect(runwayMonths('-10', '-5')).toBe('0.0');
  });
});
