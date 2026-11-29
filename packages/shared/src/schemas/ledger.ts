import { z } from 'zod';
import { currencySchema, isoDateSchema, moneyAmountSchema, uuidSchema } from './common';

export const ACCOUNT_TYPES = ['ASSET', 'LIABILITY', 'EQUITY', 'REVENUE', 'EXPENSE'] as const;
export const accountTypeSchema = z.enum(ACCOUNT_TYPES);
export type AccountType = z.infer<typeof accountTypeSchema>;

/** Accounts whose balance normally increases with a debit. */
export const DEBIT_NORMAL: ReadonlySet<AccountType> = new Set<AccountType>(['ASSET', 'EXPENSE']);

// ---------------------------------------------------------------------------
// Chart of accounts
// ---------------------------------------------------------------------------

export const accountCodeSchema = z
  .string()
  .trim()
  .regex(/^[0-9A-Z][0-9A-Z.-]{0,19}$/, 'Code: up to 20 chars of digits, capitals, "." or "-"');

export const createAccountSchema = z.object({
  code: accountCodeSchema,
  name: z.string().trim().min(2).max(120),
  type: accountTypeSchema,
  subtype: z.string().trim().max(40).optional(),
  parentId: uuidSchema.optional(),
  description: z.string().trim().max(500).optional(),
});
export type CreateAccountInput = z.infer<typeof createAccountSchema>;

/** Code and type are immutable: reports and posting rules depend on them. */
export const updateAccountSchema = z
  .object({
    name: z.string().trim().min(2).max(120),
    description: z.string().trim().max(500).nullable(),
    parentId: uuidSchema.nullable(),
    isActive: z.boolean(),
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'At least one field is required');
export type UpdateAccountInput = z.infer<typeof updateAccountSchema>;

// ---------------------------------------------------------------------------
// Journal entries
// ---------------------------------------------------------------------------

const positiveAmount = moneyAmountSchema.refine(
  (v) => !v.startsWith('-') && !/^0+(\.0+)?$/.test(v),
  { message: 'Amount must be positive' },
);

export const journalLineInputSchema = z
  .object({
    accountId: uuidSchema,
    debit: positiveAmount.optional(),
    credit: positiveAmount.optional(),
    description: z.string().trim().max(255).optional(),
  })
  .refine((l) => (l.debit === undefined) !== (l.credit === undefined), {
    message: 'Each line must have exactly one of debit or credit',
  });
export type JournalLineInput = z.infer<typeof journalLineInputSchema>;

export const journalEntryInputSchema = z.object({
  date: isoDateSchema,
  memo: z.string().trim().max(500).optional(),
  currency: currencySchema,
  lines: z.array(journalLineInputSchema).min(2).max(200),
});
export type JournalEntryInput = z.infer<typeof journalEntryInputSchema>;

export const reverseEntrySchema = z.object({
  /** Accounting date of the reversal; defaults to today. */
  date: isoDateSchema.optional(),
  memo: z.string().trim().max(500).optional(),
});
export type ReverseEntryInput = z.infer<typeof reverseEntrySchema>;

export const listJournalEntriesQuerySchema = z.object({
  from: isoDateSchema.optional(),
  to: isoDateSchema.optional(),
  accountId: uuidSchema.optional(),
  sourceType: z.string().max(40).optional(),
  cursor: uuidSchema.optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});
export type ListJournalEntriesQuery = z.infer<typeof listJournalEntriesQuerySchema>;

export const trialBalanceQuerySchema = z.object({
  asOf: isoDateSchema.optional(),
});
