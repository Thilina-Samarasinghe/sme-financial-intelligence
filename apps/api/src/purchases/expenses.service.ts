import { Injectable } from '@nestjs/common';
import {
  type ExpenseInput,
  type ListExpensesQuery,
  Money,
  splitInclusive,
  type VoidDocumentInput,
} from '@finsight/shared';
import { Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { AuditService } from '../audit/audit.service';
import { AppError } from '../common/app-error';
import { amount, fromDbDate, todayIn, toDbDate } from '../common/format';
import type { ActorContext } from '../common/request-context';
import {
  assertSettlementAccount,
  documentJournalLines,
  resolveLines,
} from '../documents/document-lines';
import { lockRows } from '../ledger/ledger-helpers';
import { PostingService } from '../ledger/posting.service';
import { PrismaService } from '../prisma/prisma.service';

interface Ctx extends ActorContext {
  currency: string;
  timezone: string;
}

const include = {
  supplier: { select: { id: true, name: true } },
  account: { select: { code: true, name: true } },
  paidFrom: { select: { code: true, name: true } },
  taxCode: { select: { code: true } },
} satisfies Prisma.ExpenseInclude;

type ExpenseWithRelations = Prisma.ExpenseGetPayload<{ include: typeof include }>;

const toView = (e: ExpenseWithRelations) => ({
  id: e.id,
  status: e.status,
  date: fromDbDate(e.date),
  description: e.description,
  supplier: e.supplier,
  accountId: e.accountId,
  accountCode: e.account.code,
  accountName: e.account.name,
  paidFromAccountId: e.paidFromAccountId,
  paidFromCode: e.paidFrom.code,
  paidFromName: e.paidFrom.name,
  method: e.method,
  reference: e.reference,
  taxCode: e.taxCode?.code ?? null,
  taxRate: e.taxRate.toString(),
  currency: e.currency,
  subtotal: amount(e.subtotal, e.currency),
  taxAmount: amount(e.taxAmount, e.currency),
  total: amount(e.total, e.currency),
  journalEntryId: e.journalEntryId,
  voidJournalEntryId: e.voidJournalEntryId,
  voidDate: e.voidDate ? fromDbDate(e.voidDate) : null,
  voidReason: e.voidReason,
  createdAt: e.createdAt.toISOString(),
});

/**
 * A cost paid on the spot (cash purchase, card charge, utility paid online).
 * The total is what was actually paid; tax is backed out of it.
 *
 * Posts:  Dr expense (+ non-recoverable tax), Dr Input VAT / Cr cash or bank
 */
@Injectable()
export class ExpensesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly posting: PostingService,
    private readonly audit: AuditService,
  ) {}

  async create(ctx: Ctx, input: ExpenseInput) {
    const { id } = await this.prisma.$transaction((tx) => this.createIn(tx, ctx, input));
    return this.get(ctx, id);
  }

  /** Records it inside the caller's transaction (used by bank imports). */
  async createIn(
    tx: Prisma.TransactionClient,
    ctx: Ctx,
    input: ExpenseInput,
  ): Promise<{ id: string; journalEntryId: string }> {
    const id = randomUUID();
    {
      await assertSettlementAccount(
        tx,
        ctx.businessId,
        input.paidFromAccountId,
        'paidFromAccountId',
      );
      if (input.supplierId) {
        const s = await tx.supplier.findFirst({
          where: { id: input.supplierId, businessId: ctx.businessId },
        });
        if (!s) throw AppError.unprocessable('SUPPLIER_NOT_FOUND', 'Supplier not found');
      }

      // Resolve as a one-line purchase document to reuse account/tax validation.
      const probe = await resolveLines(tx, ctx.businessId, ctx.currency, 'PURCHASES', [
        {
          description: input.description,
          quantity: '1',
          unitPrice: '0',
          accountId: input.accountId,
          ...(input.taxCodeId ? { taxCodeId: input.taxCodeId } : {}),
        },
      ]);
      const line = probe.lines[0]!;
      const split = splitInclusive(input.total, line.taxRate, ctx.currency);
      const doc = {
        lines: [
          { ...line, subtotal: split.subtotal, taxAmount: split.taxAmount, total: split.total },
        ],
        subtotal: split.subtotal,
        taxTotal: split.taxAmount,
        total: split.total,
      };

      const memo = `Expense: ${input.description}`;
      const entry = await this.posting.post(
        ctx,
        {
          date: input.date,
          memo,
          currency: ctx.currency,
          lines: documentJournalLines(
            doc,
            'PURCHASES',
            input.paidFromAccountId,
            ctx.currency,
            memo,
          ),
          sourceType: 'EXPENSE',
          sourceId: id,
        },
        tx,
      );

      await tx.expense.create({
        data: {
          id,
          businessId: ctx.businessId,
          date: toDbDate(input.date),
          description: input.description,
          supplierId: input.supplierId ?? null,
          accountId: input.accountId,
          paidFromAccountId: input.paidFromAccountId,
          taxCodeId: line.taxCodeId,
          taxRate: line.taxRate,
          subtotal: split.subtotal.toStorageString(),
          taxAmount: split.taxAmount.toStorageString(),
          total: split.total.toStorageString(),
          currency: ctx.currency,
          method: input.method,
          reference: input.reference ?? null,
          journalEntryId: entry.id,
          createdById: ctx.userId,
        },
      });
      await this.audit.record(tx, {
        businessId: ctx.businessId,
        actorId: ctx.userId,
        action: 'expense.recorded',
        entityType: 'expense',
        entityId: id,
        after: {
          total: split.total.toJSON().amount,
          accountId: input.accountId,
          journalEntryId: entry.id,
        },
        ip: ctx.ip,
      });
      return { id, journalEntryId: entry.id };
    }
  }

  async void(ctx: Ctx, expenseId: string, input: VoidDocumentInput) {
    await this.prisma.$transaction(async (tx) => {
      await lockRows(tx, 'expenses', [expenseId]);
      const expense = await tx.expense.findFirst({
        where: { id: expenseId, businessId: ctx.businessId },
      });
      if (!expense) throw AppError.notFound('EXPENSE_NOT_FOUND', 'Expense not found');
      if (expense.status === 'VOID')
        throw AppError.conflict('ALREADY_VOID', 'Expense is already void');
      const date = input.date ?? todayIn(ctx.timezone);
      const reversal = await this.posting.reverse(
        ctx,
        expense.journalEntryId,
        { date, memo: `Void expense: ${input.reason}` },
        ctx.timezone,
        tx,
      );
      await tx.expense.update({
        where: { id: expenseId },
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
        action: 'expense.voided',
        entityType: 'expense',
        entityId: expenseId,
        after: { reason: input.reason, reversalEntryId: reversal.id },
        ip: ctx.ip,
      });
    });
    return this.get(ctx, expenseId);
  }

  async get(ctx: { businessId: string }, id: string) {
    const e = await this.prisma.expense.findFirst({
      where: { id, businessId: ctx.businessId },
      include,
    });
    if (!e) throw AppError.notFound('EXPENSE_NOT_FOUND', 'Expense not found');
    return toView(e);
  }

  async list(ctx: { businessId: string }, q: ListExpensesQuery) {
    const rows = await this.prisma.expense.findMany({
      where: {
        businessId: ctx.businessId,
        ...(q.accountId ? { accountId: q.accountId } : {}),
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
    const total = Money.sum(
      items.filter((i) => i.status === 'POSTED').map((i) => Money.of(i.total, i.currency)),
    );
    return {
      items,
      nextCursor: hasMore ? (items[items.length - 1]?.id ?? null) : null,
      pageTotal: total.toJSON().amount,
    };
  }
}
