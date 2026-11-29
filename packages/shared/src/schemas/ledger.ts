import { z } from 'zod';
import { currencySchema, isoDateSchema, moneyAmountSchema, uuidSchema } from './common';

export const ACCOUNT_TYPES = ['ASSET', 'LIABILITY', 'EQUITY', 'REVENUE', 'EXPENSE'] as const;
export const accountTypeSchema = z.enum(ACCOUNT_TYPES);
export type AccountType = z.infer<typeof accountTypeSchema>;

/** Accounts whose balance normally increases with a debit. */
export const DEBIT_NORMAL: ReadonlySet<AccountType> = new Set<AccountType>(['ASSET', 'EXPENSE']);

const positiveAmount = moneyAmountSchema.refine(
  (v) => !v.startsWith('-') && !/^0+(\.0+)?$/.test(v),
  {
    message: 'Amount must be positive',
  },
);

export const journalLineInputSchema = z
  .object({
    accountId: uuidSchema,
    debit: positiveAmount.optional(),
    credit: positiveAmount.optional(),
    description: z.string().max(255).optional(),
  })
  .refine((l) => (l.debit === undefined) !== (l.credit === undefined), {
    message: 'Each line must have exactly one of debit or credit',
  });

export const journalEntryInputSchema = z.object({
  date: isoDateSchema,
  memo: z.string().max(500).optional(),
  currency: currencySchema,
  lines: z.array(journalLineInputSchema).min(2),
});
export type JournalEntryInput = z.infer<typeof journalEntryInputSchema>;
