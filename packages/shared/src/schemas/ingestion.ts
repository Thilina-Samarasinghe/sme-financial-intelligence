import { z } from 'zod';
import { journalLineInputSchema } from './ledger';
import { isoDateSchema, uuidSchema } from './common';
import { expenseSchema } from './documents';

// ---------------------------------------------------------------------------
// Bank statement import
// ---------------------------------------------------------------------------

export const DATE_FORMATS = [
  'YYYY-MM-DD',
  'DD/MM/YYYY',
  'MM/DD/YYYY',
  'DD-MM-YYYY',
  'DD.MM.YYYY',
  'DD/MM/YY',
  'DD-MMM-YYYY',
  'DD MMM YYYY',
] as const;
export type DateFormat = (typeof DATE_FORMATS)[number];

const col = z.number().int().min(0).max(100);

/** Which CSV column holds what. Amounts come either as one signed column or as debit + credit columns. */
export const bankMappingSchema = z
  .object({
    /** 0-based index of the header row (bank exports often start with a few title lines). */
    headerRow: z.number().int().min(0).max(50).default(0),
    dateColumn: col,
    /** Some banks split the narration over two columns; they are joined with a space. */
    descriptionColumns: z.array(col).min(1).max(3),
    amountColumn: col.optional(),
    debitColumn: col.optional(),
    creditColumn: col.optional(),
    referenceColumn: col.optional(),
    balanceColumn: col.optional(),
    dateFormat: z.enum(DATE_FORMATS),
    /** Flip signs for exports that show money out as positive. */
    invertAmount: z.boolean().default(false),
  })
  .refine(
    (m) =>
      (m.amountColumn !== undefined) !==
      (m.debitColumn !== undefined || m.creditColumn !== undefined),
    {
      message: 'Use either amountColumn or debitColumn/creditColumn',
      path: ['amountColumn'],
    },
  );
export type BankMapping = z.infer<typeof bankMappingSchema>;

export const rowDecisionSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('ACCOUNT'), accountId: uuidSchema, taxCodeId: uuidSchema.optional() }),
  z.object({ type: z.literal('INVOICE'), invoiceId: uuidSchema }),
  z.object({ type: z.literal('BILL'), billId: uuidSchema }),
  /** Exclude the row from posting. */
  z.object({ type: z.literal('SKIP') }),
  /** Back to "needs a decision" (also un-flags a duplicate). */
  z.object({ type: z.literal('CLEAR') }),
]);
export type RowDecision = z.infer<typeof rowDecisionSchema>;

export const updateRowSchema = z.object({
  decision: rowDecisionSchema,
  /** For ACCOUNT decisions: create a rule so similar descriptions are classified the same way next time. */
  remember: z.boolean().optional(),
});
export type UpdateRowInput = z.infer<typeof updateRowSchema>;

export const bulkDecisionSchema = z.object({
  rowIds: z.array(uuidSchema).min(1).max(1000),
  decision: rowDecisionSchema,
});
export type BulkDecisionInput = z.infer<typeof bulkDecisionSchema>;

export const BANK_ROW_STATUSES = ['PENDING', 'READY', 'DUPLICATE', 'SKIPPED', 'POSTED'] as const;
export const listRowsQuerySchema = z.object({ status: z.enum(BANK_ROW_STATUSES).optional() });

// ---------------------------------------------------------------------------
// Classification rules
// ---------------------------------------------------------------------------

export const RULE_MATCHES = ['CONTAINS', 'STARTS_WITH', 'EXACT'] as const;
export const RULE_DIRECTIONS = ['IN', 'OUT', 'ANY'] as const;

export const classificationRuleSchema = z.object({
  pattern: z.string().trim().min(2).max(100),
  matchType: z.enum(RULE_MATCHES).default('CONTAINS'),
  direction: z.enum(RULE_DIRECTIONS).default('ANY'),
  accountId: uuidSchema,
  taxCodeId: uuidSchema.optional(),
  priority: z.number().int().min(0).max(1000).default(100),
});
export type ClassificationRuleInput = z.infer<typeof classificationRuleSchema>;

export const updateClassificationRuleSchema = classificationRuleSchema
  .partial()
  .extend({ isActive: z.boolean().optional() })
  .refine((v) => Object.keys(v).length > 0, 'At least one field is required');
export type UpdateClassificationRuleInput = z.infer<typeof updateClassificationRuleSchema>;

// ---------------------------------------------------------------------------
// Recurring templates
// ---------------------------------------------------------------------------

export const RECURRING_FREQUENCIES = ['WEEKLY', 'MONTHLY', 'QUARTERLY', 'YEARLY'] as const;

export const recurringExpensePayloadSchema = expenseSchema.omit({ date: true });
export const recurringJournalPayloadSchema = z.object({
  memo: z.string().trim().min(2).max(500),
  lines: z.array(journalLineInputSchema).min(2).max(50),
});

const schedule = {
  name: z.string().trim().min(2).max(120),
  frequency: z.enum(RECURRING_FREQUENCIES),
  interval: z.number().int().min(1).max(12).default(1),
  /** Monthly/quarterly/yearly: the day to post on; 29-31 are clamped to the month length. */
  dayOfMonth: z.number().int().min(1).max(31).optional(),
  startDate: isoDateSchema,
  endDate: isoDateSchema.optional(),
};

export const recurringTemplateSchema = z
  .discriminatedUnion('kind', [
    z.object({ ...schedule, kind: z.literal('EXPENSE'), payload: recurringExpensePayloadSchema }),
    z.object({ ...schedule, kind: z.literal('JOURNAL'), payload: recurringJournalPayloadSchema }),
  ])
  .refine((t) => !t.endDate || t.endDate >= t.startDate, {
    message: 'endDate must be on or after startDate',
    path: ['endDate'],
  });
export type RecurringTemplateInput = z.infer<typeof recurringTemplateSchema>;

export const updateRecurringTemplateSchema = z
  .object({
    name: schedule.name,
    isActive: z.boolean(),
    endDate: isoDateSchema.nullable(),
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'At least one field is required');
export type UpdateRecurringTemplateInput = z.infer<typeof updateRecurringTemplateSchema>;

export const upcomingQuerySchema = z.object({
  days: z.coerce.number().int().min(1).max(366).default(90),
});

// ---------------------------------------------------------------------------
// Attachments
// ---------------------------------------------------------------------------

export const ATTACHMENT_ENTITIES = ['expense', 'bill', 'invoice', 'journal_entry'] as const;
export type AttachmentEntity = (typeof ATTACHMENT_ENTITIES)[number];

export const attachmentTargetSchema = z.object({
  entityType: z.enum(ATTACHMENT_ENTITIES),
  entityId: uuidSchema,
});
