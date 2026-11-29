import { Money } from '@finsight/shared';
import { Prisma } from '@prisma/client';
import { amount, fromDbDate } from '../common/format';

export const entryInclude = {
  lines: {
    orderBy: { lineNo: 'asc' },
    include: { account: { select: { code: true, name: true, type: true } } },
  },
  reversedBy: { select: { id: true } },
} satisfies Prisma.JournalEntryInclude;

export type EntryWithLines = Prisma.JournalEntryGetPayload<{ include: typeof entryInclude }>;

/** API shape of a journal entry: decimal strings for money, ISO dates. */
export function toEntryView(e: EntryWithLines) {
  const debit = Money.sum(
    e.lines.map((l) => Money.of(l.debit.toString(), e.currency)),
    e.currency,
  );
  const credit = Money.sum(
    e.lines.map((l) => Money.of(l.credit.toString(), e.currency)),
    e.currency,
  );
  return {
    id: e.id,
    date: fromDbDate(e.date),
    memo: e.memo,
    currency: e.currency,
    status: e.status,
    postedAt: e.postedAt?.toISOString() ?? null,
    sourceType: e.sourceType,
    sourceId: e.sourceId,
    reversesEntryId: e.reversesEntryId,
    reversedByEntryId: e.reversedBy?.id ?? null,
    createdById: e.createdById,
    createdAt: e.createdAt.toISOString(),
    lines: e.lines.map((l) => ({
      id: l.id,
      lineNo: l.lineNo,
      accountId: l.accountId,
      accountCode: l.account.code,
      accountName: l.account.name,
      accountType: l.account.type,
      debit: amount(l.debit, e.currency),
      credit: amount(l.credit, e.currency),
      description: l.description,
    })),
    totals: { debit: debit.toJSON().amount, credit: credit.toJSON().amount },
  };
}

export type JournalEntryView = ReturnType<typeof toEntryView>;
