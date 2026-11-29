import { Injectable } from '@nestjs/common';
import { type JournalLineInput, Money, type ReverseEntryInput } from '@finsight/shared';
import { Prisma } from '@prisma/client';
import { AuditService } from '../audit/audit.service';
import { AppError } from '../common/app-error';
import { fromDbDate, todayIn, toDbDate } from '../common/format';
import type { ActorContext } from '../common/request-context';
import { PrismaService } from '../prisma/prisma.service';
import { entryInclude, type JournalEntryView, toEntryView } from './journal-view';

export interface PostingInput {
  date: string;
  memo?: string;
  currency: string;
  lines: JournalLineInput[];
  /** Origin of the entry: "MANUAL", "INVOICE", "PAYMENT", "EXPENSE", ... */
  sourceType?: string;
  sourceId?: string;
}

type Tx = Prisma.TransactionClient;

/**
 * The only code path that writes to journal_entries / journal_lines.
 *
 * Validates in the application first (clear 422 errors), then writes
 * DRAFT -> lines -> POSTED in one transaction. The database re-checks every
 * rule (ADR 0002), so a bug here can produce an error but never a corrupt ledger.
 *
 * Pass `tx` to post as part of a larger transaction (e.g. issuing an invoice).
 */
@Injectable()
export class PostingService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  async post(actor: ActorContext, input: PostingInput, tx?: Tx): Promise<JournalEntryView> {
    if (tx) return this.postIn(tx, actor, input);
    return this.prisma.$transaction((t) => this.postIn(t, actor, input));
  }

  /** Pass `tx` to reverse as part of a larger transaction (e.g. voiding an invoice). */
  async reverse(
    actor: ActorContext,
    entryId: string,
    input: ReverseEntryInput,
    timezone: string,
    outerTx?: Tx,
  ): Promise<JournalEntryView> {
    const run = async (tx: Tx) => {
      const original = await tx.journalEntry.findFirst({
        where: { id: entryId, businessId: actor.businessId },
        include: entryInclude,
      });
      if (!original) throw AppError.notFound('ENTRY_NOT_FOUND', 'Journal entry not found');
      if (original.status !== 'POSTED') {
        throw AppError.unprocessable('ENTRY_NOT_POSTED', 'Only posted entries can be reversed');
      }
      if (original.reversedBy) {
        throw AppError.conflict('ALREADY_REVERSED', 'This entry has already been reversed', {
          reversalEntryId: original.reversedBy.id,
        });
      }

      const date = input.date ?? todayIn(timezone);
      const originalDate = fromDbDate(original.date);
      if (date < originalDate) {
        throw AppError.unprocessable(
          'INVALID_DATE',
          `Reversal date cannot be before the original entry (${originalDate})`,
        );
      }

      const lines: JournalLineInput[] = original.lines.map((l) => {
        const debit = l.debit.toString();
        const credit = l.credit.toString();
        return {
          accountId: l.accountId,
          ...(Money.of(debit).isPositive() ? { credit: debit } : { debit: credit }),
          ...(l.description ? { description: l.description } : {}),
        };
      });

      return this.postIn(
        tx,
        actor,
        {
          date,
          memo:
            input.memo ??
            `Reversal of ${originalDate} entry${original.memo ? `: ${original.memo}` : ''}`,
          currency: original.currency,
          lines,
          sourceType: 'REVERSAL',
          sourceId: original.id,
        },
        original.id,
      );
    };
    try {
      return await (outerTx ? run(outerTx) : this.prisma.$transaction(run));
    } catch (e) {
      // Concurrent reversal lost the race on the unique reverses_entry_id.
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
        throw AppError.conflict('ALREADY_REVERSED', 'This entry has already been reversed');
      }
      throw e;
    }
  }

  private async postIn(tx: Tx, actor: ActorContext, input: PostingInput, reversesEntryId?: string) {
    const business = await tx.business.findUniqueOrThrow({
      where: { id: actor.businessId },
      select: { baseCurrency: true },
    });
    if (input.currency !== business.baseCurrency) {
      throw AppError.unprocessable(
        'CURRENCY_MISMATCH',
        `Entries must be in the business base currency (${business.baseCurrency}); multi-currency is not supported yet`,
      );
    }

    const total = this.validateAmounts(input);
    await this.validateAccounts(tx, actor.businessId, input.lines);

    const entry = await tx.journalEntry.create({
      data: {
        businessId: actor.businessId,
        date: toDbDate(input.date),
        memo: input.memo ?? null,
        currency: input.currency,
        sourceType: input.sourceType ?? 'MANUAL',
        sourceId: input.sourceId ?? null,
        reversesEntryId: reversesEntryId ?? null,
        createdById: actor.userId,
      },
    });
    await tx.journalLine.createMany({
      data: input.lines.map((l, i) => ({
        businessId: actor.businessId,
        entryId: entry.id,
        accountId: l.accountId,
        lineNo: i + 1,
        debit: l.debit ?? '0',
        credit: l.credit ?? '0',
        description: l.description ?? null,
      })),
    });
    const posted = await tx.journalEntry.update({
      where: { id: entry.id },
      data: { status: 'POSTED', postedAt: new Date() },
      include: entryInclude,
    });

    await this.audit.record(tx, {
      businessId: actor.businessId,
      actorId: actor.userId,
      action: reversesEntryId ? 'journal_entry.reversed' : 'journal_entry.posted',
      entityType: 'journal_entry',
      entityId: posted.id,
      after: {
        date: input.date,
        sourceType: posted.sourceType,
        sourceId: posted.sourceId,
        reversesEntryId: reversesEntryId ?? null,
        lines: input.lines.length,
        total: total.toJSON().amount,
      },
      ip: actor.ip,
    });

    return toEntryView(posted);
  }

  /** Returns the entry total (debits = credits) or throws a descriptive 422. */
  private validateAmounts(input: PostingInput): Money {
    const c = input.currency;
    const precisionErrors: string[] = [];
    const parse = (v: string | undefined, line: number) => {
      if (v === undefined) return Money.zero(c);
      const m = Money.of(v, c);
      if (!m.round().equals(m)) precisionErrors.push(`line ${line}: ${v}`);
      return m;
    };

    let debit = Money.zero(c);
    let credit = Money.zero(c);
    input.lines.forEach((l, i) => {
      debit = debit.plus(parse(l.debit, i + 1));
      credit = credit.plus(parse(l.credit, i + 1));
    });

    if (precisionErrors.length) {
      throw AppError.unprocessable(
        'INVALID_PRECISION',
        `Amounts must use at most the currency's minor units`,
        {
          lines: precisionErrors,
        },
      );
    }
    if (!debit.equals(credit) || debit.isZero()) {
      throw AppError.unprocessable('UNBALANCED_ENTRY', 'Total debits must equal total credits', {
        debit: debit.toJSON().amount,
        credit: credit.toJSON().amount,
        difference: debit.minus(credit).toJSON().amount,
      });
    }
    return debit;
  }

  private async validateAccounts(
    tx: Tx,
    businessId: string,
    lines: JournalLineInput[],
  ): Promise<void> {
    const ids = [...new Set(lines.map((l) => l.accountId))];
    const accounts = await tx.account.findMany({
      where: { id: { in: ids }, businessId },
      select: { id: true, code: true, isActive: true },
    });
    const found = new Map(accounts.map((a) => [a.id, a]));

    const missing = ids.filter((id) => !found.has(id));
    if (missing.length) {
      // Accounts of other businesses are reported exactly like non-existent ones.
      throw AppError.unprocessable('INVALID_ACCOUNT', 'One or more accounts do not exist', {
        accountIds: missing,
      });
    }
    const inactive = accounts.filter((a) => !a.isActive).map((a) => a.code);
    if (inactive.length) {
      throw AppError.unprocessable('INACTIVE_ACCOUNT', 'Cannot post to inactive accounts', {
        accountCodes: inactive,
      });
    }
  }
}
