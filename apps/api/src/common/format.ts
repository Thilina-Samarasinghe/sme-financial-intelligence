import { Money } from '@finsight/shared';
import type { Prisma } from '@prisma/client';

/** NUMERIC from Prisma -> API decimal string at the currency's minor units ("1250.00"). */
export const amount = (value: Prisma.Decimal | string | number, currency = 'LKR'): string =>
  Money.of(value.toString(), currency).toJSON().amount;

/** 'YYYY-MM-DD' -> Date at UTC midnight, for @db.Date columns. */
export const toDbDate = (isoDate: string): Date => new Date(`${isoDate}T00:00:00.000Z`);

/** @db.Date column -> 'YYYY-MM-DD'. */
export const fromDbDate = (date: Date): string => date.toISOString().slice(0, 10);

/** Today's date in the business's timezone, as 'YYYY-MM-DD'. */
export const todayIn = (timezone: string): string =>
  new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
