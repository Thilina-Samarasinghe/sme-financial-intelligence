import { Injectable } from '@nestjs/common';
import {
  addDays,
  type BillDraftInput,
  daysBetween,
  type ListBillsQuery,
  Money,
  type VoidDocumentInput,
} from '@finsight/shared';
import { Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { AuditService } from '../audit/audit.service';
import { AppError } from '../common/app-error';
import { amount, fromDbDate, todayIn, toDbDate } from '../common/format';
import type { ActorContext } from '../common/request-context';
import { documentJournalLines, lineRows, resolveLines } from '../documents/document-lines';
import { lockRows, systemAccount } from '../ledger/ledger-helpers';
import { PostingService } from '../ledger/posting.service';
import { PrismaService } from '../prisma/prisma.service';

type Tx = Prisma.TransactionClient;

interface Ctx extends ActorContext {
  currency: string;
  timezone: string;
}

const billInclude = {
  supplier: { select: { id: true, name: true, email: true, phone: true, taxNo: true } },
  lines: {
    orderBy: { lineNo: 'asc' },
    include: {
      account: { select: { code: true, name: true } },
      taxCode: { select: { code: true } },
    },
  },
  allocations: {
    include: {
      payment: { select: { id: true, date: true, status: true, method: true, reference: true } },
    },
  },
} satisfies Prisma.BillInclude;

type BillWithRelations = Prisma.BillGetPayload<{ include: typeof billInclude }>;

function toBillView(b: BillWithRelations, today: string) {
  const c = b.currency;
  const due = fromDbDate(b.dueDate);
  const open = b.status === 'APPROVED' || b.status === 'PARTIALLY_PAID';
  const daysOverdue = open ? Math.max(0, daysBetween(due, today)) : 0;
  return {
    id: b.id,
    reference: b.reference,
    status: b.status,
    supplier: b.supplier,
    billDate: fromDbDate(b.billDate),
    dueDate: due,
    currency: c,
    subtotal: amount(b.subtotal, c),
    taxTotal: amount(b.taxTotal, c),
    total: amount(b.total, c),
    amountPaid: amount(b.amountPaid, c),
    balanceDue: Money.of(b.total.toString(), c).minus(Money.of(b.amountPaid.toString(), c)).toJSON()
      .amount,
    isOverdue: daysOverdue > 0,
    daysOverdue,
    notes: b.notes,
    lines: b.lines.map((l) => ({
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
    payments: b.allocations.map((a) => ({
      paymentId: a.payment.id,
      date: fromDbDate(a.payment.date),
      status: a.payment.status,
      method: a.payment.method,
      reference: a.payment.reference,
      amount: amount(a.amount, c),
    })),
    journalEntryId: b.journalEntryId,
    voidJournalEntryId: b.voidJournalEntryId,
    approvedAt: b.approvedAt?.toISOString() ?? null,
    voidDate: b.voidDate ? fromDbDate(b.voidDate) : null,
    voidReason: b.voidReason,
    createdAt: b.createdAt.toISOString(),
  };
}

/**
 * Supplier bills (accounts payable): DRAFT -> APPROVED (posted, frozen)
 * -> PARTIALLY_PAID -> PAID. Unpaid approved bills can be voided.
 *
 * Approving posts:  Dr expense/asset per account (+ non-recoverable tax), Dr Input VAT / Cr Accounts Payable
 */
@Injectable()
export class BillsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly posting: PostingService,
    private readonly audit: AuditService,
  ) {}

  async createDraft(ctx: Ctx, input: BillDraftInput) {
    const id = await this.prisma
      .$transaction(async (tx) => {
        const { dueDate, doc } = await this.prepare(tx, ctx, input);
        const bill = await tx.bill.create({
          data: {
            id: randomUUID(),
            businessId: ctx.businessId,
            supplierId: input.supplierId,
            reference: input.reference ?? null,
            billDate: toDbDate(input.billDate),
            dueDate: toDbDate(dueDate),
            currency: ctx.currency,
            notes: input.notes ?? null,
            subtotal: doc.subtotal.toStorageString(),
            taxTotal: doc.taxTotal.toStorageString(),
            total: doc.total.toStorageString(),
            createdById: ctx.userId,
          },
        });
        await tx.billLine.createMany({
          data: lineRows(ctx.businessId, doc).map((l) => ({ ...l, billId: bill.id })),
        });
        await this.audit.record(tx, {
          businessId: ctx.businessId,
          actorId: ctx.userId,
          action: 'bill.draft_created',
          entityType: 'bill',
          entityId: bill.id,
          after: {
            supplierId: input.supplierId,
            reference: input.reference,
            total: doc.total.toJSON().amount,
          },
          ip: ctx.ip,
        });
        return bill.id;
      })
      .catch((e: unknown) => {
        throw duplicateBill(e, input.reference);
      });
    return this.get(ctx, id);
  }

  async updateDraft(ctx: Ctx, billId: string, input: BillDraftInput) {
    await this.prisma
      .$transaction(async (tx) => {
        await this.loadForUpdate(tx, ctx.businessId, billId, 'DRAFT');
        const { dueDate, doc } = await this.prepare(tx, ctx, input);
        await tx.billLine.deleteMany({ where: { billId } });
        await tx.bill.update({
          where: { id: billId },
          data: {
            supplierId: input.supplierId,
            reference: input.reference ?? null,
            billDate: toDbDate(input.billDate),
            dueDate: toDbDate(dueDate),
            notes: input.notes ?? null,
            subtotal: doc.subtotal.toStorageString(),
            taxTotal: doc.taxTotal.toStorageString(),
            total: doc.total.toStorageString(),
          },
        });
        await tx.billLine.createMany({
          data: lineRows(ctx.businessId, doc).map((l) => ({ ...l, billId })),
        });
        await this.audit.record(tx, {
          businessId: ctx.businessId,
          actorId: ctx.userId,
          action: 'bill.draft_updated',
          entityType: 'bill',
          entityId: billId,
          after: { total: doc.total.toJSON().amount },
          ip: ctx.ip,
        });
      })
      .catch((e: unknown) => {
        throw duplicateBill(e, input.reference);
      });
    return this.get(ctx, billId);
  }

  async deleteDraft(ctx: Ctx, billId: string): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      await this.loadForUpdate(tx, ctx.businessId, billId, 'DRAFT');
      await tx.bill.delete({ where: { id: billId } });
      await this.audit.record(tx, {
        businessId: ctx.businessId,
        actorId: ctx.userId,
        action: 'bill.draft_deleted',
        entityType: 'bill',
        entityId: billId,
        ip: ctx.ip,
      });
    });
  }

  async approve(ctx: Ctx, billId: string) {
    await this.prisma.$transaction(async (tx) => {
      const bill = await this.loadForUpdate(tx, ctx.businessId, billId, 'DRAFT');
      const supplier = await tx.supplier.findUniqueOrThrow({ where: { id: bill.supplierId } });
      const lines = await tx.billLine.findMany({ where: { billId }, orderBy: { lineNo: 'asc' } });
      const doc = await resolveLines(
        tx,
        ctx.businessId,
        bill.currency,
        'PURCHASES',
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
          'BILL_TOTAL_ZERO',
          'A bill must have a total greater than zero',
        );
      }

      const ap = await systemAccount(tx, ctx.businessId, 'AP');
      const memo = `Bill ${bill.reference ?? bill.id.slice(0, 8)} ${supplier.name}`;
      const entry = await this.posting.post(
        ctx,
        {
          date: fromDbDate(bill.billDate),
          memo,
          currency: bill.currency,
          lines: documentJournalLines(doc, 'PURCHASES', ap, bill.currency, memo),
          sourceType: 'BILL',
          sourceId: bill.id,
        },
        tx,
      );
      await tx.billLine.deleteMany({ where: { billId } });
      await tx.billLine.createMany({
        data: lineRows(ctx.businessId, doc).map((l) => ({ ...l, billId })),
      });
      await tx.bill.update({
        where: { id: billId },
        data: {
          subtotal: doc.subtotal.toStorageString(),
          taxTotal: doc.taxTotal.toStorageString(),
          total: doc.total.toStorageString(),
          status: 'APPROVED',
          journalEntryId: entry.id,
          approvedAt: new Date(),
        },
      });
      await this.audit.record(tx, {
        businessId: ctx.businessId,
        actorId: ctx.userId,
        action: 'bill.approved',
        entityType: 'bill',
        entityId: billId,
        after: { total: doc.total.toJSON().amount, journalEntryId: entry.id },
        ip: ctx.ip,
      });
    });
    return this.get(ctx, billId);
  }

  async void(ctx: Ctx, billId: string, input: VoidDocumentInput) {
    await this.prisma.$transaction(async (tx) => {
      const bill = await this.loadForUpdate(tx, ctx.businessId, billId);
      if (bill.status === 'DRAFT')
        throw AppError.unprocessable('BILL_IS_DRAFT', 'Drafts are deleted, not voided');
      if (bill.status === 'VOID') throw AppError.conflict('ALREADY_VOID', 'Bill is already void');
      if (!bill.amountPaid.isZero()) {
        throw AppError.unprocessable(
          'BILL_HAS_PAYMENTS',
          'This bill has payments applied; void those payments first',
        );
      }
      const date = input.date ?? todayIn(ctx.timezone);
      const reversal = await this.posting.reverse(
        ctx,
        bill.journalEntryId!,
        { date, memo: `Void bill ${bill.reference ?? ''}: ${input.reason}`.trim() },
        ctx.timezone,
        tx,
      );
      await tx.bill.update({
        where: { id: billId },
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
        action: 'bill.voided',
        entityType: 'bill',
        entityId: billId,
        before: { status: bill.status },
        after: { status: 'VOID', reason: input.reason, reversalEntryId: reversal.id },
        ip: ctx.ip,
      });
    });
    return this.get(ctx, billId);
  }

  async get(ctx: { businessId: string; timezone: string }, billId: string) {
    const bill = await this.prisma.bill.findFirst({
      where: { id: billId, businessId: ctx.businessId },
      include: billInclude,
    });
    if (!bill) throw AppError.notFound('BILL_NOT_FOUND', 'Bill not found');
    return toBillView(bill, todayIn(ctx.timezone));
  }

  async list(ctx: { businessId: string; timezone: string }, q: ListBillsQuery) {
    const today = todayIn(ctx.timezone);
    const rows = await this.prisma.bill.findMany({
      where: {
        businessId: ctx.businessId,
        ...(q.status ? { status: q.status } : {}),
        ...(q.supplierId ? { supplierId: q.supplierId } : {}),
        ...(q.from || q.to
          ? {
              billDate: {
                ...(q.from ? { gte: toDbDate(q.from) } : {}),
                ...(q.to ? { lte: toDbDate(q.to) } : {}),
              },
            }
          : {}),
        ...(q.overdue
          ? { status: { in: ['APPROVED', 'PARTIALLY_PAID'] }, dueDate: { lt: toDbDate(today) } }
          : {}),
      },
      include: billInclude,
      orderBy: [{ billDate: 'desc' }, { createdAt: 'desc' }, { id: 'desc' }],
      take: q.limit + 1,
      ...(q.cursor ? { cursor: { id: q.cursor }, skip: 1 } : {}),
    });
    const hasMore = rows.length > q.limit;
    const items = (hasMore ? rows.slice(0, q.limit) : rows).map((r) => toBillView(r, today));
    return { items, nextCursor: hasMore ? (items[items.length - 1]?.id ?? null) : null };
  }

  private async prepare(tx: Tx, ctx: Ctx, input: BillDraftInput) {
    const supplier = await tx.supplier.findFirst({
      where: { id: input.supplierId, businessId: ctx.businessId },
    });
    if (!supplier) throw AppError.unprocessable('SUPPLIER_NOT_FOUND', 'Supplier not found');
    if (!supplier.isActive)
      throw AppError.unprocessable('CONTACT_INACTIVE', 'Supplier is inactive');
    const dueDate = input.dueDate ?? addDays(input.billDate, supplier.paymentTermsDays);
    if (dueDate < input.billDate)
      throw AppError.unprocessable('INVALID_DUE_DATE', 'Due date cannot be before the bill date');
    const doc = await resolveLines(tx, ctx.businessId, ctx.currency, 'PURCHASES', input.lines);
    return { dueDate, doc };
  }

  private async loadForUpdate(
    tx: Tx,
    businessId: string,
    billId: string,
    requiredStatus?: 'DRAFT',
  ) {
    await lockRows(tx, 'bills', [billId]);
    const bill = await tx.bill.findFirst({ where: { id: billId, businessId } });
    if (!bill) throw AppError.notFound('BILL_NOT_FOUND', 'Bill not found');
    if (requiredStatus && bill.status !== requiredStatus) {
      throw AppError.conflict(
        'BILL_NOT_DRAFT',
        `Bill is ${bill.status.toLowerCase()}; only drafts can be changed`,
      );
    }
    return bill;
  }
}

/** Same supplier reference twice is almost always the same paper bill entered twice. */
function duplicateBill(e: unknown, reference: string | undefined): unknown {
  if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
    return AppError.conflict(
      'DUPLICATE_BILL',
      `A bill with reference "${reference}" already exists for this supplier`,
    );
  }
  return e;
}
