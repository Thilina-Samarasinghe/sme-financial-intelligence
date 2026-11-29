import { z } from 'zod';

/** Decimal amount as a string (never a JS number) with up to 4 fractional digits. */
export const moneyAmountSchema = z
  .string()
  .regex(/^-?\d{1,15}(\.\d{1,4})?$/, 'Must be a decimal string with up to 4 decimal places');

export const currencySchema = z
  .string()
  .regex(/^[A-Z]{3}$/, 'Must be an ISO 4217 currency code')
  .default('LKR');

export const moneySchema = z.object({ amount: moneyAmountSchema, currency: currencySchema });

export const uuidSchema = z.uuid();
export const isoDateSchema = z.iso.date();
