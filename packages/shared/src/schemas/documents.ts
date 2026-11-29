import { z } from 'zod';
import { isoDateSchema, moneyAmountSchema, uuidSchema } from './common';

const decimal4 = z
  .string()
  .regex(/^\d{1,15}(\.\d{1,4})?$/, 'Must be a non-negative decimal string');
const positiveDecimal = decimal4.refine((v) => !/^0+(\.0+)?$/.test(v), 'Must be greater than zero');
const positiveAmount = moneyAmountSchema.refine(
  (v) => !v.startsWith('-') && !/^0+(\.0+)?$/.test(v),
  'Amount must be positive',
);

// ---------------------------------------------------------------------------
// Customers and suppliers
// ---------------------------------------------------------------------------

export const contactSchema = z.object({
  name: z.string().trim().min(2).max(160),
  email: z.email().max(254).optional(),
  phone: z.string().trim().max(40).optional(),
  address: z.string().trim().max(500).optional(),
  taxNo: z.string().trim().max(50).optional(),
  paymentTermsDays: z.number().int().min(0).max(365).default(30),
});
export type ContactInput = z.infer<typeof contactSchema>;

export const updateContactSchema = contactSchema
  .partial()
  .extend({ isActive: z.boolean().optional() })
  .refine((v) => Object.keys(v).length > 0, 'At least one field is required');
export type UpdateContactInput = z.infer<typeof updateContactSchema>;

export const listContactsQuerySchema = z.object({
  search: z.string().trim().max(100).optional(),
  includeInactive: z
    .enum(['true', 'false'])
    .transform((v) => v === 'true')
    .optional(),
});

// ---------------------------------------------------------------------------
// Tax codes
// ---------------------------------------------------------------------------

const rateSchema = z
  .string()
  .regex(
    /^0(\.\d{1,4})?$/,
    'Rate is a fraction between 0 and 1 with up to 4 decimals, e.g. "0.18"',
  );

export const createTaxCodeSchema = z.object({
  code: z
    .string()
    .trim()
    .regex(/^[A-Z0-9_-]{2,20}$/, 'Code: 2-20 capitals, digits, "_" or "-"'),
  name: z.string().trim().min(2).max(80),
  rate: rateSchema,
  salesAccountId: uuidSchema,
  purchaseAccountId: uuidSchema.nullable().optional(),
});
export type CreateTaxCodeInput = z.infer<typeof createTaxCodeSchema>;

export const updateTaxCodeSchema = z
  .object({
    name: z.string().trim().min(2).max(80),
    rate: rateSchema,
    isActive: z.boolean(),
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'At least one field is required');
export type UpdateTaxCodeInput = z.infer<typeof updateTaxCodeSchema>;

// ---------------------------------------------------------------------------
// Invoices and bills
// ---------------------------------------------------------------------------

export const documentLineSchema = z.object({
  description: z.string().trim().min(1).max(500),
  quantity: positiveDecimal,
  unitPrice: decimal4,
  accountId: uuidSchema,
  taxCodeId: uuidSchema.optional(),
});
export type DocumentLineInput = z.infer<typeof documentLineSchema>;

export const invoiceDraftSchema = z.object({
  customerId: uuidSchema,
  issueDate: isoDateSchema,
  /** Defaults to issueDate + the customer's payment terms. */
  dueDate: isoDateSchema.optional(),
  notes: z.string().trim().max(2000).optional(),
  lines: z.array(documentLineSchema).min(1).max(100),
});
export type InvoiceDraftInput = z.infer<typeof invoiceDraftSchema>;

export const billDraftSchema = z.object({
  supplierId: uuidSchema,
  /** The supplier's invoice number. Used to detect duplicate bills. */
  reference: z.string().trim().min(1).max(60).optional(),
  billDate: isoDateSchema,
  dueDate: isoDateSchema.optional(),
  notes: z.string().trim().max(2000).optional(),
  lines: z.array(documentLineSchema).min(1).max(100),
});
export type BillDraftInput = z.infer<typeof billDraftSchema>;

export const voidDocumentSchema = z.object({
  /** Accounting date of the reversal; defaults to today. */
  date: isoDateSchema.optional(),
  reason: z.string().trim().min(3).max(500),
});
export type VoidDocumentInput = z.infer<typeof voidDocumentSchema>;

export const INVOICE_STATUSES = ['DRAFT', 'ISSUED', 'PARTIALLY_PAID', 'PAID', 'VOID'] as const;
export const BILL_STATUSES = ['DRAFT', 'APPROVED', 'PARTIALLY_PAID', 'PAID', 'VOID'] as const;

const listBase = {
  from: isoDateSchema.optional(),
  to: isoDateSchema.optional(),
  /** Only documents past their due date with a balance outstanding. */
  overdue: z
    .enum(['true', 'false'])
    .transform((v) => v === 'true')
    .optional(),
  cursor: uuidSchema.optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
};

export const listInvoicesQuerySchema = z.object({
  ...listBase,
  status: z.enum(INVOICE_STATUSES).optional(),
  customerId: uuidSchema.optional(),
});
export type ListInvoicesQuery = z.infer<typeof listInvoicesQuerySchema>;

export const listBillsQuerySchema = z.object({
  ...listBase,
  status: z.enum(BILL_STATUSES).optional(),
  supplierId: uuidSchema.optional(),
});
export type ListBillsQuery = z.infer<typeof listBillsQuerySchema>;

// ---------------------------------------------------------------------------
// Payments and expenses
// ---------------------------------------------------------------------------

export const PAYMENT_METHODS = [
  'CASH',
  'BANK_TRANSFER',
  'CARD',
  'CHEQUE',
  'ONLINE',
  'OTHER',
] as const;
export const paymentMethodSchema = z.enum(PAYMENT_METHODS);

export const paymentSchema = z
  .object({
    direction: z.enum(['RECEIVED', 'MADE']),
    date: isoDateSchema,
    amount: positiveAmount,
    /** Cash or bank account the money moved through. */
    accountId: uuidSchema,
    method: paymentMethodSchema,
    reference: z.string().trim().max(100).optional(),
    customerId: uuidSchema.optional(),
    supplierId: uuidSchema.optional(),
    allocations: z
      .array(
        z.object({
          invoiceId: uuidSchema.optional(),
          billId: uuidSchema.optional(),
          amount: positiveAmount,
        }),
      )
      .min(1)
      .max(100),
  })
  .superRefine((p, ctx) => {
    const received = p.direction === 'RECEIVED';
    if (received ? !p.customerId || p.supplierId : !p.supplierId || p.customerId) {
      ctx.addIssue({
        code: 'custom',
        path: [received ? 'customerId' : 'supplierId'],
        message: received
          ? 'A received payment needs customerId (and no supplierId)'
          : 'A payment made needs supplierId (and no customerId)',
      });
    }
    p.allocations.forEach((a, i) => {
      if (received ? !a.invoiceId || a.billId : !a.billId || a.invoiceId) {
        ctx.addIssue({
          code: 'custom',
          path: ['allocations', i],
          message: received
            ? 'Allocate received payments to invoiceId'
            : 'Allocate payments made to billId',
        });
      }
    });
  });
export type PaymentInput = z.infer<typeof paymentSchema>;

export const listPaymentsQuerySchema = z.object({
  direction: z.enum(['RECEIVED', 'MADE']).optional(),
  customerId: uuidSchema.optional(),
  supplierId: uuidSchema.optional(),
  from: isoDateSchema.optional(),
  to: isoDateSchema.optional(),
  cursor: uuidSchema.optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});
export type ListPaymentsQuery = z.infer<typeof listPaymentsQuerySchema>;

export const expenseSchema = z.object({
  date: isoDateSchema,
  description: z.string().trim().min(2).max(500),
  /** Total actually paid, including tax (as printed on the receipt). */
  total: positiveAmount,
  accountId: uuidSchema,
  paidFromAccountId: uuidSchema,
  method: paymentMethodSchema,
  supplierId: uuidSchema.optional(),
  taxCodeId: uuidSchema.optional(),
  reference: z.string().trim().max(100).optional(),
});
export type ExpenseInput = z.infer<typeof expenseSchema>;

export const listExpensesQuerySchema = z.object({
  accountId: uuidSchema.optional(),
  supplierId: uuidSchema.optional(),
  from: isoDateSchema.optional(),
  to: isoDateSchema.optional(),
  cursor: uuidSchema.optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});
export type ListExpensesQuery = z.infer<typeof listExpensesQuerySchema>;

export const agingQuerySchema = z.object({ asOf: isoDateSchema.optional() });
