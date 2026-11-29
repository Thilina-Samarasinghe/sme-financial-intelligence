import { Injectable } from '@nestjs/common';
import {
  addDays,
  Money,
  type RecurringTemplateInput,
  type UpdateRecurringTemplateInput,
  recurringExpensePayloadSchema,
  recurringJournalPayloadSchema,
} from '@finsight/shared';
import { Prisma, type RecurringTemplate } from '@prisma/client';
import type { z } from 'zod';
import { AuditService } from '../audit/audit.service';
import { AppError } from '../common/app-error';
import { fromDbDate, todayIn, toDbDate } from '../common/format';
import type { ActorContext } from '../common/request-context';
import { PostingService } from '../ledger/posting.service';
import { PrismaService } from '../prisma/prisma.service';
import { ExpensesService } from '../purchases/expenses.service';
import { dueDates, nextDueOnOrAfter, type Schedule } from './schedule';

interface Ctx extends ActorContext {
  currency: string;
  timezone: string;
}

type ExpensePayload = z.infer<typeof recurringExpensePayloadSchema>;
type JournalPayload = z.infer<typeof recurringJournalPayloadSchema>;

/** Safety cap: a template started long ago posts at most this many occurrences per run. */
const MAX_PER_RUN = 60;

const scheduleOf = (t: RecurringTemplate): Schedule => ({
  frequency: t.frequency,
  interval: t.interval,
  dayOfMonth: t.dayOfMonth,
  startDate: fromDbDate(t.startDate),
  endDate: t.endDate ? fromDbDate(t.endDate) : null,
});

/**
 * Recurring rent, subscriptions and payroll. Running a template posts every
 * occurrence that is due (expense or journal entry) and records it in
 * recurring_occurrences; the unique (template, due date) makes runs idempotent,
 * so a retried or concurrent run never posts twice.
 */
@Injectable()
export class RecurringService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly posting: PostingService,
    private readonly expenses: ExpensesService,
    private readonly audit: AuditService,
  ) {}

  async create(ctx: Ctx, input: RecurringTemplateInput) {
    await this.validatePayload(ctx, input.kind, input.payload);
    const schedule: Schedule = {
      frequency: input.frequency,
      interval: input.interval,
      dayOfMonth: input.dayOfMonth ?? null,
      startDate: input.startDate,
      endDate: input.endDate ?? null,
    };
    const next = nextDueOnOrAfter(schedule, input.startDate);
    if (!next) throw AppError.unprocessable('SCHEDULE_EMPTY', 'This schedule has no occurrences');
    try {
      const t = await this.prisma.$transaction(async (tx) => {
        const created = await tx.recurringTemplate.create({
          data: {
            businessId: ctx.businessId,
            name: input.name,
            kind: input.kind,
            frequency: input.frequency,
            interval: input.interval,
            dayOfMonth: input.dayOfMonth ?? null,
            startDate: toDbDate(input.startDate),
            endDate: input.endDate ? toDbDate(input.endDate) : null,
            nextRunDate: toDbDate(next),
            payload: input.payload as Prisma.InputJsonValue,
            createdById: ctx.userId,
          },
        });
        await this.audit.record(tx, {
          businessId: ctx.businessId,
          actorId: ctx.userId,
          action: 'recurring_template.created',
          entityType: 'recurring_template',
          entityId: created.id,
          after: {
            name: input.name,
            kind: input.kind,
            frequency: input.frequency,
            nextRunDate: next,
          },
          ip: ctx.ip,
        });
        return created;
      });
      return this.get(ctx.businessId, t.id);
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
        throw AppError.conflict(
          'TEMPLATE_EXISTS',
          `A template named "${input.name}" already exists`,
        );
      }
      throw e;
    }
  }

  async update(ctx: Ctx, id: string, input: UpdateRecurringTemplateInput) {
    const t = await this.load(ctx.businessId, id);
    const data: Prisma.RecurringTemplateUpdateInput = {
      ...(input.name !== undefined ? { name: input.name } : {}),
      ...(input.isActive !== undefined ? { isActive: input.isActive } : {}),
      ...(input.endDate !== undefined
        ? { endDate: input.endDate ? toDbDate(input.endDate) : null }
        : {}),
    };
    if (input.endDate && input.endDate < fromDbDate(t.startDate)) {
      throw AppError.unprocessable('INVALID_END_DATE', 'End date cannot be before the start date');
    }
    await this.prisma.$transaction(async (tx) => {
      await tx.recurringTemplate.update({ where: { id }, data });
      await this.audit.record(tx, {
        businessId: ctx.businessId,
        actorId: ctx.userId,
        action: 'recurring_template.updated',
        entityType: 'recurring_template',
        entityId: id,
        after: input,
        ip: ctx.ip,
      });
    });
    return this.get(ctx.businessId, id);
  }

  /** Posts every due occurrence (up to `asOf`, default today) of one template or of all active ones. */
  async runDue(ctx: Ctx, templateId?: string, asOf?: string) {
    const until = asOf ?? todayIn(ctx.timezone);
    const templates = await this.prisma.recurringTemplate.findMany({
      where: {
        businessId: ctx.businessId,
        isActive: true,
        ...(templateId ? { id: templateId } : {}),
        nextRunDate: { lte: toDbDate(until) },
      },
      orderBy: { nextRunDate: 'asc' },
    });
    if (templateId && !templates.length) await this.load(ctx.businessId, templateId); // 404 if it does not exist

    const posted: Array<{
      templateId: string;
      name: string;
      dueDate: string;
      journalEntryId: string;
    }> = [];
    let skipped = 0;
    for (const t of templates) {
      const schedule = scheduleOf(t);
      const due = dueDates(schedule, fromDbDate(t.nextRunDate), until, MAX_PER_RUN);
      for (const dueDate of due) {
        try {
          const journalEntryId = await this.prisma.$transaction((tx) =>
            this.postOccurrence(tx, ctx, t, dueDate),
          );
          posted.push({ templateId: t.id, name: t.name, dueDate, journalEntryId });
        } catch (e) {
          if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
            skipped++; // already posted by an earlier or concurrent run
          } else {
            throw e;
          }
        }
      }
      const next = nextDueOnOrAfter(
        schedule,
        addDays(due[due.length - 1] ?? fromDbDate(t.nextRunDate), 1),
      );
      await this.prisma.recurringTemplate.update({
        where: { id: t.id },
        data: {
          ...(due.length ? { lastRunDate: toDbDate(due[due.length - 1]!) } : {}),
          ...(next ? { nextRunDate: toDbDate(next) } : { isActive: false }),
        },
      });
    }
    return { asOf: until, posted, skipped };
  }

  /**
   * Posts one occurrence, then records it. If another run already recorded this
   * due date, the unique (template, due date) insert fails and the whole
   * transaction, posting included, rolls back.
   */
  private async postOccurrence(
    tx: Prisma.TransactionClient,
    ctx: Ctx,
    t: RecurringTemplate,
    dueDate: string,
  ): Promise<string> {
    let journalEntryId: string;
    let expenseId: string | null = null;
    if (t.kind === 'EXPENSE') {
      const p = t.payload as ExpensePayload;
      const e = await this.expenses.createIn(tx, ctx, {
        ...p,
        date: dueDate,
        reference: p.reference ?? t.name.slice(0, 100),
      });
      journalEntryId = e.journalEntryId;
      expenseId = e.id;
    } else {
      const p = t.payload as JournalPayload;
      const entry = await this.posting.post(
        ctx,
        {
          date: dueDate,
          memo: `${p.memo} (${t.name})`.slice(0, 500),
          currency: ctx.currency,
          lines: p.lines,
          sourceType: 'RECURRING',
          sourceId: t.id,
        },
        tx,
      );
      journalEntryId = entry.id;
    }
    await tx.recurringOccurrence.create({
      data: {
        businessId: ctx.businessId,
        templateId: t.id,
        dueDate: toDbDate(dueDate),
        journalEntryId,
        expenseId,
      },
    });
    await this.audit.record(tx, {
      businessId: ctx.businessId,
      actorId: ctx.userId,
      action: 'recurring_template.posted',
      entityType: 'recurring_template',
      entityId: t.id,
      after: { dueDate, journalEntryId, expenseId },
      ip: ctx.ip,
    });
    return journalEntryId;
  }

  /** Upcoming occurrences with their effect on cash, for the dashboard and the Phase 5 forecast. */
  async upcoming(ctx: Ctx, days: number) {
    const today = todayIn(ctx.timezone);
    const until = addDays(today, days);
    const [templates, cashAccounts] = await Promise.all([
      this.prisma.recurringTemplate.findMany({
        where: { businessId: ctx.businessId, isActive: true },
      }),
      this.prisma.account.findMany({
        where: { businessId: ctx.businessId, type: 'ASSET', subtype: { in: ['CASH', 'BANK'] } },
        select: { id: true },
      }),
    ]);
    const cash = new Set(cashAccounts.map((a) => a.id));
    // From the next unposted occurrence: overdue ones are still cash commitments.
    const items = templates.flatMap((t) =>
      dueDates(scheduleOf(t), fromDbDate(t.nextRunDate), until).map((dueDate) => ({
        templateId: t.id,
        name: t.name,
        kind: t.kind,
        dueDate,
        overdue: dueDate < today,
        cashImpact: cashImpact(t, cash, ctx.currency),
      })),
    );
    items.sort((a, b) => a.dueDate.localeCompare(b.dueDate) || a.name.localeCompare(b.name));
    return {
      from: today,
      to: until,
      items,
      totalCashImpact: Money.sum(
        items.map((i) => Money.of(i.cashImpact, ctx.currency)),
        ctx.currency,
      ).toJSON().amount,
    };
  }

  async list(businessId: string) {
    const ts = await this.prisma.recurringTemplate.findMany({
      where: { businessId },
      orderBy: { name: 'asc' },
    });
    return ts.map(toView);
  }

  async get(businessId: string, id: string) {
    const t = await this.load(businessId, id);
    const occurrences = await this.prisma.recurringOccurrence.findMany({
      where: { templateId: id },
      orderBy: { dueDate: 'desc' },
      take: 24,
    });
    return {
      ...toView(t),
      occurrences: occurrences.map((o) => ({
        dueDate: fromDbDate(o.dueDate),
        journalEntryId: o.journalEntryId,
        expenseId: o.expenseId,
      })),
    };
  }

  private async load(businessId: string, id: string) {
    const t = await this.prisma.recurringTemplate.findFirst({ where: { id, businessId } });
    if (!t) throw AppError.notFound('TEMPLATE_NOT_FOUND', 'Recurring template not found');
    return t;
  }

  /** Fail at creation, not months later at the first run. */
  private async validatePayload(
    ctx: Ctx,
    kind: 'EXPENSE' | 'JOURNAL',
    payload: ExpensePayload | JournalPayload,
  ) {
    const ids =
      kind === 'EXPENSE'
        ? [(payload as ExpensePayload).accountId, (payload as ExpensePayload).paidFromAccountId]
        : (payload as JournalPayload).lines.map((l) => l.accountId);
    const found = await this.prisma.account.count({
      where: { businessId: ctx.businessId, isActive: true, id: { in: [...new Set(ids)] } },
    });
    if (found !== new Set(ids).size)
      throw AppError.unprocessable(
        'INVALID_ACCOUNT',
        'One or more accounts do not exist or are inactive',
      );
    if (kind === 'JOURNAL') {
      const lines = (payload as JournalPayload).lines;
      const dr = Money.sum(
        lines.map((l) => Money.of(l.debit ?? '0', ctx.currency)),
        ctx.currency,
      );
      const cr = Money.sum(
        lines.map((l) => Money.of(l.credit ?? '0', ctx.currency)),
        ctx.currency,
      );
      if (!dr.equals(cr)) {
        throw AppError.unprocessable('UNBALANCED_ENTRY', 'Template lines must balance', {
          debit: dr.toJSON().amount,
          credit: cr.toJSON().amount,
        });
      }
    }
  }
}

function cashImpact(t: RecurringTemplate, cash: Set<string>, currency: string): string {
  if (t.kind === 'EXPENSE')
    return Money.of((t.payload as ExpensePayload).total, currency)
      .negate()
      .toJSON().amount;
  const lines = (t.payload as JournalPayload).lines.filter((l) => cash.has(l.accountId));
  return Money.sum(
    lines.map((l) => Money.of(l.debit ?? '0', currency).minus(Money.of(l.credit ?? '0', currency))),
    currency,
  ).toJSON().amount;
}

function toView(t: RecurringTemplate) {
  return {
    id: t.id,
    name: t.name,
    kind: t.kind,
    frequency: t.frequency,
    interval: t.interval,
    dayOfMonth: t.dayOfMonth,
    startDate: fromDbDate(t.startDate),
    endDate: t.endDate ? fromDbDate(t.endDate) : null,
    nextRunDate: fromDbDate(t.nextRunDate),
    lastRunDate: t.lastRunDate ? fromDbDate(t.lastRunDate) : null,
    isActive: t.isActive,
    payload: t.payload,
    createdAt: t.createdAt.toISOString(),
  };
}
