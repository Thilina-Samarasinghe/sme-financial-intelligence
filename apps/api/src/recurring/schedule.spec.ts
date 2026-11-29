import { dueDates, nextDueOnOrAfter, type Schedule } from './schedule';

const s = (over: Partial<Schedule>): Schedule => ({
  frequency: 'MONTHLY',
  interval: 1,
  dayOfMonth: null,
  startDate: '2026-01-01',
  endDate: null,
  ...over,
});

describe('recurring schedules', () => {
  it('monthly on a fixed day', () => {
    expect(dueDates(s({ dayOfMonth: 25 }), '2026-01-01', '2026-04-30')).toEqual([
      '2026-01-25',
      '2026-02-25',
      '2026-03-25',
      '2026-04-25',
    ]);
  });

  it('clamps the 31st to the last day of short months (incl. leap years)', () => {
    expect(
      dueDates(s({ dayOfMonth: 31, startDate: '2028-01-31' }), '2028-01-01', '2028-04-30'),
    ).toEqual(['2028-01-31', '2028-02-29', '2028-03-31', '2028-04-30']);
  });

  it('starts in the next month when the day has passed in the start month', () => {
    expect(
      dueDates(s({ dayOfMonth: 5, startDate: '2026-03-10' }), '2026-01-01', '2026-05-31'),
    ).toEqual(['2026-04-05', '2026-05-05']);
  });

  it('quarterly, yearly, every-second-month and weekly schedules', () => {
    expect(
      dueDates(s({ frequency: 'QUARTERLY', dayOfMonth: 15 }), '2026-01-01', '2026-12-31'),
    ).toEqual(['2026-01-15', '2026-04-15', '2026-07-15', '2026-10-15']);
    expect(
      dueDates(s({ frequency: 'YEARLY', startDate: '2026-04-01' }), '2026-01-01', '2028-12-31'),
    ).toEqual(['2026-04-01', '2027-04-01', '2028-04-01']);
    expect(dueDates(s({ interval: 2, dayOfMonth: 1 }), '2026-01-01', '2026-07-31')).toEqual([
      '2026-01-01',
      '2026-03-01',
      '2026-05-01',
      '2026-07-01',
    ]);
    expect(
      dueDates(s({ frequency: 'WEEKLY', startDate: '2026-04-06' }), '2026-04-10', '2026-04-30'),
    ).toEqual(['2026-04-13', '2026-04-20', '2026-04-27']);
  });

  it('respects the end date and finds the next due date', () => {
    expect(
      dueDates(s({ dayOfMonth: 1, endDate: '2026-03-15' }), '2026-01-01', '2026-12-31'),
    ).toEqual(['2026-01-01', '2026-02-01', '2026-03-01']);
    expect(nextDueOnOrAfter(s({ dayOfMonth: 25 }), '2026-02-26')).toBe('2026-03-25');
    expect(nextDueOnOrAfter(s({ dayOfMonth: 1, endDate: '2026-03-15' }), '2026-03-02')).toBeNull();
  });
});
