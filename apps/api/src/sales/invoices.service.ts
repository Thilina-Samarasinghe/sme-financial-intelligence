import { Injectable } from '@nestjs/common';
import {
  addDays,
  type InvoiceDraftInput,
  type ListInvoicesQuery,
  type VoidDocumentInput,
} from '@finsight/shared';
import { Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { AuditService } from '../audit/audit.service';
import { AppError } from '../common/app-error';
import { fromDbDate, todayIn, toDbDate } from '../common/format';
import type { ActorContext } from '../common/request-context';
import { documentJournalLines, lineRows, resolveLines } from '../documents/document-lines';
import { lockRows, nextDocumentNumber, systemAccount } from '../ledger/ledger-helpers';
import { PostingService } from '../ledger/posting.service';
import { PrismaService } from '../prisma/prisma.service';
import { invoiceInclude, toInvoiceView } from './invoice-view';

type Tx = Prisma.TransactionClient;

interface Ctx extends ActorContext {
  currency: string;
  timezone: string;
}

/**
 * Invoice lifecycle: DRAFT (editable) -> ISSUED (numbered, posted, frozen)
 * -> PARTIALLY_PAID -> PAID (driven by payments). An unpaid issued invoice
 * can be VOIDed, which posts a reversal. Drafts can be deleted.
 *
 * Issuing posts:  Dr Accounts Receivable  / Cr Revenue (per account), Cr VAT Payable (per tax code)
 */
@Injectable()
export class InvoicesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly posting: PostingService,
    private readonly audit: AuditService,
  ) {}

  async createDraft(ctx: Ctx, input: InvoiceDraftInput) {
    const id = await this.prisma.$transaction(async (tx) => {
      const { dueDate, doc } = await this.prepare(tx, ctx, input);
      const invoice = await tx.invoice.create({
        data: {
          id: randomUUID(),
          businessId: ctx.businessId,
          customerId: input.customerId,
          issueDate: toDbDate(input.issueDate),
          dueDate: toDbDate(dueDate),
          currency: ctx.currency,
          notes: input.notes ?? null,
          subtotal: doc.subtotal.toStorageString(),
          taxTotal: doc.taxTotal.toStorageString(),
          total: doc.total.toStorageString(),
          createdById: ctx.userId,
        },
      });
      await tx.invoiceLine.createMany({
        data: lineRows(ctx.businessId, doc).map((l) => ({ ...l, invoiceId: invoice.id })),
      });
      await this.audit.record(tx, {
        businessId: ctx.businessId,
        actorId: ctx.userId,
        action: 'invoice.draft_created',
        entityType: 'invoice',
        entityId: invoice.id,
        after: {
          customerId: input.customerId,
          total: doc.total.toJSON().amount,
          lines: doc.lines.length,
        },
        ip: ctx.ip,
      });
      return invoice.id;
    });
    return this.get(ctx, id);
  }

  async updateDraft(ctx: Ctx, invoiceId: string, input: InvoiceDraftInput) {
    await this.prisma.$transaction(async (tx) => {
      await this.loadForUpdate(tx, ctx.businessId, invoiceId, 'DRAFT');
      const { dueDate, doc } = await this.prepare(tx, ctx, input);
      await tx.invoiceLine.deleteMany({ where: { invoiceId } });
      await tx.invoice.update({
        where: { id: invoiceId },
        data: {
          customerId: input.customerId,
          issueDate: toDbDate(input.issueDate),
          dueDate: toDbDate(dueDate),
          notes: input.notes ?? null,
          subtotal: doc.subtotal.toStorageString(),
          taxTotal: doc.taxTotal.toStorageString(),
          total: doc.total.toStorageString(),
        },
      });
      await tx.invoiceLine.createMany({
        data: lineRows(ctx.businessId, doc).map((l) => ({ ...l, invoiceId })),
      });
      await this.audit.record(tx, {
        businessId: ctx.businessId,
        actorId: ctx.userId,
        action: 'invoice.draft_updated',
        entityType: 'invoice',
        entityId: invoiceId,
        after: { total: doc.total.toJSON().amount, lines: doc.lines.length },
        ip: ctx.ip,
      });
    });
    return this.get(ctx, invoiceId);
  }

  async deleteDraft(ctx: Ctx, invoiceId: string): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      await this.loadForUpdate(tx, ctx.businessId, invoiceId, 'DRAFT');
      await tx.invoice.delete({ where: { id: invoiceId } });
      await this.audit.record(tx, {
        businessId: ctx.businessId,
        actorId: ctx.userId,
        action: 'invoice.draft_deleted',
        entityType: 'invoice',
        entityId: invoiceId,
        ip: ctx.ip,
      });
    });
  }

  /** Assigns the next number and posts the invoice to the ledger, atomically. */
  async issue(ctx: Ctx, invoiceId: string) {
    await this.prisma.$transaction(async (tx) => {
      const invoice = await this.loadForUpdate(tx, ctx.businessId, invoiceId, 'DRAFT');
      const customer = await tx.customer.findUniqueOrThrow({ where: { id: invoice.customerId } });
      if (!customer.isActive)
        throw AppError.unprocessable('CONTACT_INACTIVE', 'Customer is inactive');

      // Re-resolve lines: accounts or tax codes may have been deactivated since the draft was saved.
      const lines = await tx.invoiceLine.findMany({
        where: { invoiceId },
        orderBy: { lineNo: 'asc' },
      });
      const doc = await resolveLines(
        tx,
        ctx.businessId,
        invoice.currency,
        'SALES',
        lines.map((l) => ({
          description: l.description,
          quantity: l.quantity.toString(),
          unitPrice: l.unitPrice.toString(),
          accountId: l.accountId,
          ...(l.taxCodeId ? { taxCodeId: l.taxCodeId } : {}),
        })),
      );
      if (!doc.total.isPositive()) {
        throw AppError.unprocessable(
          'INVOICE_TOTAL_ZERO',
          'An invoice must have a total greater than zero',
        );
      }

      const number = await nextDocumentNumber(tx, ctx.businessId, 'INVOICE', 'INV-');
      const ar = await systemAccount(tx, ctx.businessId, 'AR');
      const memo = `${number} ${customer.name}`;
      const entry = await this.posting.post(
        ctx,
        {
          date: fromDbDate(invoice.issueDate),
          memo,
          currency: invoice.currency,
          lines: documentJournalLines(doc, 'SALES', ar, invoice.currency, memo),
          sourceType: 'INVOICE',
          sourceId: invoice.id,
        },
        tx,
      );

      // Refresh stored amounts in case rates changed since the draft (lines are still editable here).
      await tx.invoiceLine.deleteMany({ where: { invoiceId } });
      await tx.invoiceLine.createMany({
        data: lineRows(ctx.businessId, doc).map((l) => ({ ...l, invoiceId })),
      });
      await tx.invoice.update({
        where: { id: invoiceId },
        data: {
          subtotal: doc.subtotal.toStorageString(),
          taxTotal: doc.taxTotal.toStorageString(),
          total: doc.total.toStorageString(),
          status: 'ISSUED',
          number,
          journalEntryId: entry.id,
          issuedAt: new Date(),
        },
      });

      await this.audit.record(tx, {
        businessId: ctx.businessId,
        actorId: ctx.userId,
        action: 'invoice.issued',
        entityType: 'invoice',
        entityId: invoiceId,
        after: { number, total: doc.total.toJSON().amount, journalEntryId: entry.id },
        ip: ctx.ip,
      });
    });
    return this.get(ctx, invoiceId);
  }

  /** Voids an unpaid invoice by reversing its journal entry. Paid invoices need their payments voided first. */
  async void(ctx: Ctx, invoiceId: string, input: VoidDocumentInput) {
    await this.prisma.$transaction(async (tx) => {
      const invoice = await this.loadForUpdate(tx, ctx.businessId, invoiceId);
      if (invoice.status === 'DRAFT') {
        throw AppError.unprocessable('INVOICE_IS_DRAFT', 'Drafts are deleted, not voided');
      }
      if (invoice.status === 'VOID')
        throw AppError.conflict('ALREADY_VOID', 'Invoice is already void');
      if (!invoice.amountPaid.isZero()) {
        throw AppError.unprocessable(
          'INVOICE_HAS_PAYMENTS',
          'This invoice has payments applied; void those payments first',
        );
      }
      const date = input.date ?? todayIn(ctx.timezone);
      const reversal = await this.posting.reverse(
        ctx,
        invoice.journalEntryId!,
        { date, memo: `Void ${invoice.number}: ${input.reason}` },
        ctx.timezone,
        tx,
      );
      await tx.invoice.update({
        where: { id: invoiceId },
        data: {
          status: 'VOID',
          voidJournalEntryId: reversal.id,
          voidDate: toDbDate(date),
          voidReason: input.reason,
        },
      });
      await this.audit.record(tx, {
        businessId: ctx.businessId,
        actorId: ctx.userId,
        action: 'invoice.voided',
        entityType: 'invoice',
        entityId: invoiceId,
        before: { status: invoice.status },
        after: { status: 'VOID', reason: input.reason, reversalEntryId: reversal.id },
        ip: ctx.ip,
      });
    });
    return this.get(ctx, invoiceId);
  }

  async get(ctx: { businessId: string; timezone: string }, invoiceId: string) {
    const invoice = await this.prisma.invoice.findFirst({
      where: { id: invoiceId, businessId: ctx.businessId },
      include: invoiceInclude,
    });
    if (!invoice) throw AppError.notFound('INVOICE_NOT_FOUND', 'Invoice not found');
    return toInvoiceView(invoice, todayIn(ctx.timezone));
  }

  async list(ctx: { businessId: string; timezone: string }, q: ListInvoicesQuery) {
    const today = todayIn(ctx.timezone);
    const where: Prisma.InvoiceWhereInput = {
      businessId: ctx.businessId,
      ...(q.status ? { status: q.status } : {}),
      ...(q.customerId ? { customerId: q.customerId } : {}),
      ...(q.from || q.to
        ? {
            issueDate: {
              ...(q.from ? { gte: toDbDate(q.from) } : {}),
              ...(q.to ? { lte: toDbDate(q.to) } : {}),
            },
          }
        : {}),
      ...(q.overdue
        ? { status: { in: ['ISSUED', 'PARTIALLY_PAID'] }, dueDate: { lt: toDbDate(today) } }
        : {}),
    };
    const rows = await this.prisma.invoice.findMany({
      where,
      include: invoiceInclude,
      orderBy: [{ issueDate: 'desc' }, { createdAt: 'desc' }, { id: 'desc' }],
      take: q.limit + 1,
      ...(q.cursor ? { cursor: { id: q.cursor }, skip: 1 } : {}),
    });
    const hasMore = rows.length > q.limit;
    const items = (hasMore ? rows.slice(0, q.limit) : rows).map((r) => toInvoiceView(r, today));
    return { items, nextCursor: hasMore ? (items[items.length - 1]?.id ?? null) : null };
  }

  /** Data for the PDF renderer. */
  async forPdf(ctx: { businessId: string; timezone: string }, invoiceId: string) {
    const [invoice, business] = await Promise.all([
      this.get(ctx, invoiceId),
      this.prisma.business.findUniqueOrThrow({ where: { id: ctx.businessId } }),
    ]);
    return { invoice, business };
  }

  private async prepare(tx: Tx, ctx: Ctx, input: InvoiceDraftInput) {
    const customer = await tx.customer.findFirst({
      where: { id: input.customerId, businessId: ctx.businessId },
    });
    if (!customer) throw AppError.unprocessable('CUSTOMER_NOT_FOUND', 'Customer not found');
    if (!customer.isActive)
      throw AppError.unprocessable('CONTACT_INACTIVE', 'Customer is inactive');

    const dueDate = input.dueDate ?? addDays(input.issueDate, customer.paymentTermsDays);
    if (dueDate < input.issueDate) {
      throw AppError.unprocessable('INVALID_DUE_DATE', 'Due date cannot be before the issue date');
    }
    const doc = await resolveLines(tx, ctx.businessId, ctx.currency, 'SALES', input.lines);
    return { dueDate, doc };
  }

  private async loadForUpdate(
    tx: Tx,
    businessId: string,
    invoiceId: string,
    requiredStatus?: 'DRAFT',
  ) {
    await lockRows(tx, 'invoices', [invoiceId]);
    const invoice = await tx.invoice.findFirst({ where: { id: invoiceId, businessId } });
    if (!invoice) throw AppError.notFound('INVOICE_NOT_FOUND', 'Invoice not found');
    if (requiredStatus && invoice.status !== requiredStatus) {
      throw AppError.conflict(
        'INVOICE_NOT_DRAFT',
        `Invoice is ${invoice.status.toLowerCase()}; only drafts can be changed`,
      );
    }
    return invoice;
  }
}
