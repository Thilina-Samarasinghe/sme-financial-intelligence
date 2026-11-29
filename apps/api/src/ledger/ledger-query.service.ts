import { Injectable } from '@nestjs/common';
import {
  type AccountType,
  DEBIT_NORMAL,
  type ListJournalEntriesQuery,
  Money,
} from '@finsight/shared';
import { Prisma } from '@prisma/client';
import { AppError } from '../common/app-error';
import { toDbDate } from '../common/format';
import { PrismaService } from '../prisma/prisma.service';
import { entryInclude, toEntryView } from './journal-view';

interface TrialBalanceRow {
  id: string;
  code: string;
  name: string;
  type: AccountType;
  subtype: string | null;
  debit: string;
  credit: string;
}

@Injectable()
export class LedgerQueryService {
  constructor(private readonly prisma: PrismaService) {}

  async listEntries(businessId: string, q: ListJournalEntriesQuery) {
    const where: Prisma.JournalEntryWhereInput = {
      businessId,
      status: 'POSTED',
      ...(q.from || q.to
        ? {
            date: {
              ...(q.from ? { gte: toDbDate(q.from) } : {}),
              ...(q.to ? { lte: toDbDate(q.to) } : {}),
            },
          }
        : {}),
      ...(q.sourceType ? { sourceType: q.sourceType } : {}),
      ...(q.accountId ? { lines: { some: { accountId: q.accountId } } } : {}),
    };
    const rows = await this.prisma.journalEntry.findMany({
      where,
      include: entryInclude,
      orderBy: [{ date: 'desc' }, { createdAt: 'desc' }, { id: 'desc' }],
      take: q.limit + 1,
      ...(q.cursor ? { cursor: { id: q.cursor }, skip: 1 } : {}),
    });
    const hasMore = rows.length > q.limit;
    const items = (hasMore ? rows.slice(0, q.limit) : rows).map(toEntryView);
    return { items, nextCursor: hasMore ? (items[items.length - 1]?.id ?? null) : null };
  }

  async getEntry(businessId: string, entryId: string) {
    const entry = await this.prisma.journalEntry.findFirst({
      where: { id: entryId, businessId },
      include: entryInclude,
    });
    if (!entry) throw AppError.notFound('ENTRY_NOT_FOUND', 'Journal entry not found');
    return toEntryView(entry);
  }

  /**
   * Trial balance as of a date: per-account debit/credit activity and the net
   * balance shown in its debit or credit column. The two balance columns must
   * always total the same; `balanced` makes that visible to the UI and tests.
   */
  async trialBalance(businessId: string, currency: string, asOf: string) {
    const rows = await this.prisma.$queryRaw<TrialBalanceRow[]>`
      SELECT a.id, a.code, a.name, a.type::text AS type, a.subtype,
             t.debit::text AS debit, t.credit::text AS credit
      FROM accounts a
      JOIN (
        SELECT l.account_id, SUM(l.debit) AS debit, SUM(l.credit) AS credit
        FROM journal_lines l
        JOIN journal_entries e ON e.id = l.entry_id
        WHERE l.business_id = ${businessId}::uuid
          AND e.status = 'POSTED'
          AND e.date <= ${asOf}::date
        GROUP BY l.account_id
      ) t ON t.account_id = a.id
      WHERE a.business_id = ${businessId}::uuid
      ORDER BY a.code`;

    const m = (v: string) => Money.of(v, currency);
    let totalDebit = Money.zero(currency);
    let totalCredit = Money.zero(currency);
    let debitBalances = Money.zero(currency);
    let creditBalances = Money.zero(currency);

    const accounts = rows.map((r) => {
      const debit = m(r.debit);
      const credit = m(r.credit);
      const net = debit.minus(credit);
      totalDebit = totalDebit.plus(debit);
      totalCredit = totalCredit.plus(credit);
      if (net.isPositive()) debitBalances = debitBalances.plus(net);
      else creditBalances = creditBalances.plus(net.negate());

      const normal = DEBIT_NORMAL.has(r.type) ? 'DEBIT' : 'CREDIT';
      return {
        accountId: r.id,
        code: r.code,
        name: r.name,
        type: r.type,
        subtype: r.subtype,
        normalBalance: normal,
        totalDebit: debit.toJSON().amount,
        totalCredit: credit.toJSON().amount,
        debitBalance: net.isPositive() ? net.toJSON().amount : '0.00',
        creditBalance: net.isNegative() ? net.negate().toJSON().amount : '0.00',
        /** Positive when the account carries its normal balance. */
        balance: (normal === 'DEBIT' ? net : net.negate()).toJSON().amount,
      };
    });

    return {
      asOf,
      currency,
      accounts,
      totals: {
        totalDebit: totalDebit.toJSON().amount,
        totalCredit: totalCredit.toJSON().amount,
        debitBalance: debitBalances.toJSON().amount,
        creditBalance: creditBalances.toJSON().amount,
      },
      balanced: totalDebit.equals(totalCredit) && debitBalances.equals(creditBalances),
    };
  }
}
