import { daysBetween, Money } from '@finsight/shared';
import { Prisma } from '@prisma/client';
import { amount, fromDbDate } from '../common/format';

export const invoiceInclude = {
  customer: {
    select: { id: true, name: true, email: true, phone: true, address: true, taxNo: true },
  },
  lines: {
    orderBy: { lineNo: 'asc' },
    include: {
      account: { select: { code: true, name: true } },
      taxCode: { select: { code: true, name: true } },
    },
  },
  allocations: {
    include: {
      payment: { select: { id: true, date: true, status: true, method: true, reference: true } },
    },
  },
} satisfies Prisma.InvoiceInclude;

export type InvoiceWithRelations = Prisma.InvoiceGetPayload<{ include: typeof invoiceInclude }>;

const OPEN = new Set(['ISSUED', 'PARTIALLY_PAID']);

export function toInvoiceView(inv: InvoiceWithRelations, today: string) {
  const c = inv.currency;
  const balance = Money.of(inv.total.toString(), c).minus(Money.of(inv.amountPaid.toString(), c));
  const due = fromDbDate(inv.dueDate);
  const daysOverdue = OPEN.has(inv.status) ? Math.max(0, daysBetween(due, today)) : 0;
  return {
    id: inv.id,
    number: inv.number,
    status: inv.status,
    customer: inv.customer,
    issueDate: fromDbDate(inv.issueDate),
    dueDate: due,
    currency: c,
    subtotal: amount(inv.subtotal, c),
    taxTotal: amount(inv.taxTotal, c),
    total: amount(inv.total, c),
    amountPaid: amount(inv.amountPaid, c),
    balanceDue: balance.toJSON().amount,
    isOverdue: daysOverdue > 0,
    daysOverdue,
    notes: inv.notes,
    lines: inv.lines.map((l) => ({
      lineNo: l.lineNo,
      description: l.description,
      quantity: l.quantity.toString(),
      unitPrice: amount(l.unitPrice, c),
      accountId: l.accountId,
      accountCode: l.account.code,
      accountName: l.account.name,
      taxCodeId: l.taxCodeId,
      taxCode: l.taxCode?.code ?? null,
      taxRate: l.taxRate.toString(),
      subtotal: amount(l.subtotal, c),
      taxAmount: amount(l.taxAmount, c),
      total: amount(l.total, c),
    })),
    payments: inv.allocations.map((a) => ({
      paymentId: a.payment.id,
      date: fromDbDate(a.payment.date),
      status: a.payment.status,
      method: a.payment.method,
      reference: a.payment.reference,
      amount: amount(a.amount, c),
    })),
    journalEntryId: inv.journalEntryId,
    voidJournalEntryId: inv.voidJournalEntryId,
    issuedAt: inv.issuedAt?.toISOString() ?? null,
    voidDate: inv.voidDate ? fromDbDate(inv.voidDate) : null,
    voidReason: inv.voidReason,
    createdAt: inv.createdAt.toISOString(),
  };
}

export type InvoiceView = ReturnType<typeof toInvoiceView>;
