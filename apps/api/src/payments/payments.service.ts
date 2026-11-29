import { Injectable } from '@nestjs/common';
import {
  type ListPaymentsQuery,
  Money,
  type PaymentInput,
  type VoidDocumentInput,
} from '@finsight/shared';
import { Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { AuditService } from '../audit/audit.service';
import { AppError } from '../common/app-error';
import { amount, fromDbDate, todayIn, toDbDate } from '../common/format';
import type { ActorContext } from '../common/request-context';
import { assertSettlementAccount, paymentStatus } from '../documents/document-lines';
import { lockRows, systemAccount } from '../ledger/ledger-helpers';
import { PostingService } from '../ledger/posting.service';
import { PrismaService } from '../prisma/prisma.service';

type Tx = Prisma.TransactionClient;

interface Ctx extends ActorContext {
  currency: string;
  timezone: string;
}

const include = {
  customer: { select: { id: true, name: true } },
  supplier: { select: { id: true, name: true } },
  account: { select: { code: true, name: true } },
  allocations: {
    include: {
      invoice: { select: { id: true, number: true } },
      bill: { select: { id: true, reference: true } },
    },
  },
} satisfies Prisma.PaymentInclude;

type PaymentWithRelations = Prisma.PaymentGetPayload<{ include: typeof include }>;

const toView = (p: PaymentWithRelations) => ({
  id: p.id,
  direction: p.direction,
  status: p.status,
  date: fromDbDate(p.date),
  amount: amount(p.amount, p.currency),
  currency: p.currency,
  method: p.method,
  reference: p.reference,
  accountId: p.accountId,
  accountCode: p.account.code,
  accountName: p.account.name,
  customer: p.customer,
  supplier: p.supplier,
  allocations: p.allocations.map((a) => ({
    invoiceId: a.invoiceId,
    invoiceNumber: a.invoice?.number ?? null,
    billId: a.billId,
    billReference: a.bill?.reference ?? null,
    amount: amount(a.amount, p.currency),
  })),
  journalEntryId: p.journalEntryId,
  voidJournalEntryId: p.voidJournalEntryId,
  voidDate: p.voidDate ? fromDbDate(p.voidDate) : null,
  voidReason: p.voidReason,
  createdAt: p.createdAt.toISOString(),
});

interface OpenDoc {
  id: string;
  label: string;
  partyId: string;
  status: string;
  date: string;
  currency: string;
  total: Money;
  paid: Money;
}

/**
 * Payments settle invoices (RECEIVED) or bills (MADE). The full amount must be
 * allocated to open documents of that customer/supplier; overpayments and
 * unapplied credits are out of scope for now.
 *
 *   RECEIVED:  Dr cash/bank  / Cr Accounts Receivable
 *   MADE:      Dr Accounts Payable  / Cr cash/bank
 *
 * The documents are locked (FOR UPDATE) so two concurrent payments can never
 * over-settle the same invoice; the database re-checks amount_paid at commit (LG009).
 */
@Injectable()
export class PaymentsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly posting: PostingService,
    private readonly audit: AuditService,
  ) {}

  async create(ctx: Ctx, input: PaymentInput) {
    const { id } = await this.prisma.$transaction((tx) => this.createIn(tx, ctx, input));
    return this.get(ctx, id);
  }

  /** Records it inside the caller's transaction (used by bank imports). */
  async createIn(
    tx: Prisma.TransactionClient,
    ctx: Ctx,
    input: PaymentInput,
  ): Promise<{ id: string; journalEntryId: string }> {
    const id = randomUUID();
    const received = input.direction === 'RECEIVED';
    const c = ctx.currency;

    {
      await assertSettlementAccount(tx, ctx.businessId, input.accountId, 'accountId');
      const partyId = (received ? input.customerId : input.supplierId)!;
      const party = received
        ? await tx.customer.findFirst({ where: { id: partyId, businessId: ctx.businessId } })
        : await tx.supplier.findFirst({ where: { id: partyId, businessId: ctx.businessId } });
      if (!party) {
        throw AppError.unprocessable(
          received ? 'CUSTOMER_NOT_FOUND' : 'SUPPLIER_NOT_FOUND',
          `${received ? 'Customer' : 'Supplier'} not found`,
        );
      }

      const amountTotal = Money.of(input.amount, c);
      const allocations = input.allocations.map((a) => ({
        docId: (received ? a.invoiceId : a.billId)!,
        amount: Money.of(a.amount, c),
      }));
      const precision = [amountTotal, ...allocations.map((a) => a.amount)].some(
        (m) => !m.round().equals(m),
      );
      if (precision)
        throw AppError.unprocessable(
          'INVALID_PRECISION',
          'Amounts must use at most the currency minor units',
        );

      const docIds = allocations.map((a) => a.docId);
      if (new Set(docIds).size !== docIds.length) {
        throw AppError.unprocessable(
          'DUPLICATE_ALLOCATION',
          'Each document may appear only once in a payment',
        );
      }
      const allocated = Money.sum(
        allocations.map((a) => a.amount),
        c,
      );
      if (!allocated.equals(amountTotal)) {
        throw AppError.unprocessable(
          'ALLOCATION_MISMATCH',
          'Allocations must add up to the payment amount',
          {
            amount: amountTotal.toJSON().amount,
            allocated: allocated.toJSON().amount,
          },
        );
      }

      const docs = await this.loadOpenDocs(tx, ctx.businessId, received, docIds);
      const problems: Array<{ documentId: string; message: string }> = [];
      for (const a of allocations) {
        const d = docs.get(a.docId);
        if (!d) {
          problems.push({ documentId: a.docId, message: 'not found' });
          continue;
        }
        const balance = d.total.minus(d.paid);
        if (d.partyId !== partyId)
          problems.push({
            documentId: d.id,
            message: `${d.label} belongs to another ${received ? 'customer' : 'supplier'}`,
          });
        else if (!['ISSUED', 'APPROVED', 'PARTIALLY_PAID'].includes(d.status))
          problems.push({ documentId: d.id, message: `${d.label} is ${d.status.toLowerCase()}` });
        else if (d.date > input.date)
          problems.push({
            documentId: d.id,
            message: `${d.label} is dated after the payment (${d.date})`,
          });
        else if (a.amount.compare(balance) > 0) {
          problems.push({
            documentId: d.id,
            message: `${d.label}: allocation ${a.amount.toJSON().amount} exceeds balance due ${balance.toJSON().amount}`,
          });
        }
      }
      if (problems.length)
        throw AppError.unprocessable('INVALID_ALLOCATIONS', 'One or more allocations are invalid', {
          allocations: problems,
        });

      const control = await systemAccount(tx, ctx.businessId, received ? 'AR' : 'AP');
      const labels = allocations.map((a) => docs.get(a.docId)!.label).join(', ');
      const memo = `${received ? 'Payment from' : 'Payment to'} ${party.name}: ${labels}`;
      const total = amountTotal.toJSON().amount;
      const entry = await this.posting.post(
        ctx,
        {
          date: input.date,
          memo: memo.slice(0, 500),
          currency: c,
          lines: received
            ? [
                { accountId: input.accountId, debit: total },
                { accountId: control, credit: total },
              ]
            : [
                { accountId: control, debit: total },
                { accountId: input.accountId, credit: total },
              ],
          sourceType: 'PAYMENT',
          sourceId: id,
        },
        tx,
      );

      await tx.payment.create({
        data: {
          id,
          businessId: ctx.businessId,
          direction: input.direction,
          date: toDbDate(input.date),
          amount: amountTotal.toStorageString(),
          currency: c,
          method: input.method,
          reference: input.reference ?? null,
          accountId: input.accountId,
          customerId: received ? partyId : null,
          supplierId: received ? null : partyId,
          journalEntryId: entry.id,
          createdById: ctx.userId,
        },
      });
      await tx.paymentAllocation.createMany({
        data: allocations.map((a) => ({
          businessId: ctx.businessId,
          paymentId: id,
          invoiceId: received ? a.docId : null,
          billId: received ? null : a.docId,
          amount: a.amount.toStorageString(),
        })),
      });
      for (const a of allocations) {
        const d = docs.get(a.docId)!;
        await this.setPaid(tx, received, d, d.paid.plus(a.amount));
      }

      await this.audit.record(tx, {
        businessId: ctx.businessId,
        actorId: ctx.userId,
        action: received ? 'payment.received' : 'payment.made',
        entityType: 'payment',
        entityId: id,
        after: { amount: total, allocations: input.allocations, journalEntryId: entry.id },
        ip: ctx.ip,
      });
      return { id, journalEntryId: entry.id };
    }
  }

  /** Voids a payment: reverses its entry and gives the balance back to its documents. */
  async void(ctx: Ctx, paymentId: string, input: VoidDocumentInput) {
    await this.prisma.$transaction(async (tx) => {
      await lockRows(tx, 'payments', [paymentId]);
      const payment = await tx.payment.findFirst({
        where: { id: paymentId, businessId: ctx.businessId },
        include: { allocations: true },
      });
      if (!payment) throw AppError.notFound('PAYMENT_NOT_FOUND', 'Payment not found');
      if (payment.status === 'VOID')
        throw AppError.conflict('ALREADY_VOID', 'Payment is already void');

      const received = payment.direction === 'RECEIVED';
      const date = input.date ?? todayIn(ctx.timezone);
      const reversal = await this.posting.reverse(
        ctx,
        payment.journalEntryId,
        { date, memo: `Void payment: ${input.reason}` },
        ctx.timezone,
        tx,
      );
      await tx.payment.update({
        where: { id: paymentId },
        data: {
          status: 'VOID',
          voidJournalEntryId: reversal.id,
          voidDate: toDbDate(date),
          voidReason: input.reason,
        },
      });

      const docIds = payment.allocations.map((a) => (received ? a.invoiceId : a.billId)!);
      const docs = await this.loadOpenDocs(tx, ctx.businessId, received, docIds);
      for (const a of payment.allocations) {
        const d = docs.get((received ? a.invoiceId : a.billId)!)!;
        await this.setPaid(
          tx,
          received,
          d,
          d.paid.minus(Money.of(a.amount.toString(), payment.currency)),
        );
      }

      await this.audit.record(tx, {
        businessId: ctx.businessId,
        actorId: ctx.userId,
        action: 'payment.voided',
        entityType: 'payment',
        entityId: paymentId,
        after: { reason: input.reason, reversalEntryId: reversal.id },
        ip: ctx.ip,
      });
    });
    return this.get(ctx, paymentId);
  }

  async get(ctx: { businessId: string }, id: string) {
    const p = await this.prisma.payment.findFirst({
      where: { id, businessId: ctx.businessId },
      include,
    });
    if (!p) throw AppError.notFound('PAYMENT_NOT_FOUND', 'Payment not found');
    return toView(p);
  }

  async list(ctx: { businessId: string }, q: ListPaymentsQuery) {
    const rows = await this.prisma.payment.findMany({
      where: {
        businessId: ctx.businessId,
        ...(q.direction ? { direction: q.direction } : {}),
        ...(q.customerId ? { customerId: q.customerId } : {}),
        ...(q.supplierId ? { supplierId: q.supplierId } : {}),
        ...(q.from || q.to
          ? {
              date: {
                ...(q.from ? { gte: toDbDate(q.from) } : {}),
                ...(q.to ? { lte: toDbDate(q.to) } : {}),
              },
            }
          : {}),
      },
      include,
      orderBy: [{ date: 'desc' }, { createdAt: 'desc' }, { id: 'desc' }],
      take: q.limit + 1,
      ...(q.cursor ? { cursor: { id: q.cursor }, skip: 1 } : {}),
    });
    const hasMore = rows.length > q.limit;
    const items = (hasMore ? rows.slice(0, q.limit) : rows).map(toView);
    return { items, nextCursor: hasMore ? (items[items.length - 1]?.id ?? null) : null };
  }

  private async loadOpenDocs(
    tx: Tx,
    businessId: string,
    invoices: boolean,
    ids: string[],
  ): Promise<Map<string, OpenDoc>> {
    await lockRows(tx, invoices ? 'invoices' : 'bills', ids);
    const toDoc = (
      d: {
        id: string;
        status: string;
        currency: string;
        total: Prisma.Decimal;
        amountPaid: Prisma.Decimal;
      },
      label: string,
      partyId: string,
      date: Date,
    ): OpenDoc => ({
      id: d.id,
      label,
      partyId,
      status: d.status,
      date: fromDbDate(date),
      currency: d.currency,
      total: Money.of(d.total.toString(), d.currency),
      paid: Money.of(d.amountPaid.toString(), d.currency),
    });

    if (invoices) {
      const rows = await tx.invoice.findMany({ where: { businessId, id: { in: ids } } });
      return new Map(
        rows.map((r) => [r.id, toDoc(r, r.number ?? 'draft invoice', r.customerId, r.issueDate)]),
      );
    }
    const rows = await tx.bill.findMany({ where: { businessId, id: { in: ids } } });
    return new Map(
      rows.map((r) => [
        r.id,
        toDoc(r, `bill ${r.reference ?? r.id.slice(0, 8)}`, r.supplierId, r.billDate),
      ]),
    );
  }

  private async setPaid(tx: Tx, invoice: boolean, d: OpenDoc, paid: Money): Promise<void> {
    const data = { amountPaid: paid.toStorageString() };
    if (invoice) {
      await tx.invoice.update({
        where: { id: d.id },
        data: { ...data, status: paymentStatus(paid, d.total, 'ISSUED') },
      });
    } else {
      await tx.bill.update({
        where: { id: d.id },
        data: { ...data, status: paymentStatus(paid, d.total, 'APPROVED') },
      });
    }
  }
}
