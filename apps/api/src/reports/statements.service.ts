import { Injectable } from '@nestjs/common';
import {
  type AccountType,
  type BalanceSheet,
  type CashFlowStatement,
  DEBIT_NORMAL,
  Money,
  percentOf,
  type ProfitAndLoss,
  type StatementLine,
  type StatementSection,
} from '@finsight/shared';
import { addDays, daysBetween } from '@finsight/shared';
import { PrismaService } from '../prisma/prisma.service';

/** Per-account posted activity over a date range (inclusive). */
export interface ActivityRow {
  id: string;
  code: string;
  name: string;
  type: AccountType;
  subtype: string | null;
  debit: string;
  credit: string;
}

const EPOCH = '0001-01-01';

/** Asset subtypes that are cash or cash equivalents. */
export const CASH_SUBTYPES = new Set(['CASH', 'BANK']);
const NON_CURRENT_ASSETS = new Set(['FIXED_ASSET', 'CONTRA_ASSET']);
const NON_CURRENT_LIABILITIES = new Set(['LOAN']);

type CashCategory = 'operating' | 'investing' | 'financing';

/** Classifies the counter-account of a cash movement (direct method). */
function cashCategory(type: AccountType, subtype: string | null): CashCategory {
  if (type === 'ASSET' && subtype && NON_CURRENT_ASSETS.has(subtype)) return 'investing';
  if (type === 'LIABILITY' && subtype && NON_CURRENT_LIABILITIES.has(subtype)) return 'financing';
  if (type === 'EQUITY') return 'financing';
  return 'operating';
}

/** Friendlier labels for cash movements against control accounts. */
const CASH_LABELS: Record<string, string> = {
  AR: 'Collections from customers',
  AP: 'Payments to suppliers',
};

const VAT_SUBTYPES = new Set(['VAT_PAYABLE', 'VAT_RECEIVABLE']);

/** How a cash movement reads in a cash flow statement ("Cash sales: Sales Revenue", "Paid: Rent"). */
function cashLabel(r: ActivityRow): string {
  const fixed = CASH_LABELS[r.subtype ?? ''];
  if (fixed) return fixed;
  if (r.type === 'REVENUE') return `Cash sales and income: ${r.name}`;
  if (r.type === 'EXPENSE') return `Paid: ${r.name}`;
  return r.name;
}

/**
 * Financial statements, all computed from posted journal lines with one
 * aggregation, so they always agree with the trial balance and each other.
 */
@Injectable()
export class StatementsService {
  constructor(private readonly prisma: PrismaService) {}

  /** Posted debit/credit totals per account with entry dates in [from, to]. */
  activity(businessId: string, from: string | null, to: string): Promise<ActivityRow[]> {
    return this.prisma.$queryRaw<ActivityRow[]>`
      SELECT a.id, a.code, a.name, a.type::text AS type, a.subtype,
             SUM(l.debit)::text AS debit, SUM(l.credit)::text AS credit
      FROM journal_lines l
      JOIN journal_entries e ON e.id = l.entry_id
      JOIN accounts a ON a.id = l.account_id
      WHERE l.business_id = ${businessId}::uuid
        AND e.status = 'POSTED'
        AND e.date BETWEEN ${from ?? EPOCH}::date AND ${to}::date
      GROUP BY a.id
      ORDER BY a.code`;
  }

  async profitAndLoss(
    businessId: string,
    currency: string,
    from: string,
    to: string,
    compare = false,
  ): Promise<ProfitAndLoss> {
    const pl = this.buildPnl(await this.activity(businessId, from, to), currency);
    let comparison: ProfitAndLoss['comparison'] = null;
    if (compare) {
      const length = daysBetween(from, to) + 1;
      const prevTo = addDays(from, -1);
      const prevFrom = addDays(prevTo, -(length - 1));
      const prev = this.buildPnl(await this.activity(businessId, prevFrom, prevTo), currency);
      comparison = {
        from: prevFrom,
        to: prevTo,
        revenue: prev.revenue.total,
        grossProfit: prev.grossProfit,
        netProfit: prev.netProfit,
      };
    }
    return { from, to, currency, ...pl, comparison };
  }

  /** P&L sections from activity rows (revenue and other income are credit-normal). */
  buildPnl(rows: ActivityRow[], currency: string) {
    const m = (v: string) => Money.of(v, currency);
    const creditNet = (r: ActivityRow) => m(r.credit).minus(m(r.debit));
    const debitNet = (r: ActivityRow) => m(r.debit).minus(m(r.credit));

    const revenueRows = rows.filter((r) => r.type === 'REVENUE' && r.subtype !== 'OTHER_INCOME');
    const otherRows = rows.filter((r) => r.type === 'REVENUE' && r.subtype === 'OTHER_INCOME');
    const cogsRows = rows.filter((r) => r.type === 'EXPENSE' && r.subtype === 'COGS');
    const opexRows = rows.filter((r) => r.type === 'EXPENSE' && r.subtype !== 'COGS');

    const revenue = section('revenue', 'Revenue', revenueRows, creditNet, currency);
    const costOfSales = section('costOfSales', 'Cost of sales', cogsRows, debitNet, currency);
    const operatingExpenses = section(
      'operatingExpenses',
      'Operating expenses',
      opexRows,
      debitNet,
      currency,
    );
    const otherIncome = section('otherIncome', 'Other income', otherRows, creditNet, currency);

    const grossProfit = m(revenue.total).minus(m(costOfSales.total));
    const operatingProfit = grossProfit.minus(m(operatingExpenses.total));
    const netProfit = operatingProfit.plus(m(otherIncome.total));
    const gp = grossProfit.toJSON().amount;
    const np = netProfit.toJSON().amount;
    return {
      revenue,
      costOfSales,
      grossProfit: gp,
      operatingExpenses,
      operatingProfit: operatingProfit.toJSON().amount,
      otherIncome,
      netProfit: np,
      grossMarginPct: percentOf(gp, revenue.total),
      netMarginPct: percentOf(np, revenue.total),
    };
  }

  /**
   * Balance sheet as of a date. There are no closing entries: earnings are
   * derived from revenue and expense balances and shown as two equity lines,
   * prior years (before the fiscal year start) and the current fiscal year.
   */
  async balanceSheet(
    businessId: string,
    currency: string,
    asOf: string,
    fiscalYearStartMonth: number,
  ): Promise<BalanceSheet> {
    const fyStart = fiscalYearStart(asOf, fiscalYearStartMonth);
    const [all, current] = await Promise.all([
      this.activity(businessId, null, asOf),
      this.activity(businessId, fyStart, asOf),
    ]);
    const m = (v: string) => Money.of(v, currency);
    const debitNet = (r: ActivityRow) => m(r.debit).minus(m(r.credit));
    const creditNet = (r: ActivityRow) => m(r.credit).minus(m(r.debit));

    const assets = all.filter((r) => r.type === 'ASSET');
    const liabilities = all.filter((r) => r.type === 'LIABILITY');
    const currentAssets = section(
      'currentAssets',
      'Current assets',
      assets.filter((r) => !NON_CURRENT_ASSETS.has(r.subtype ?? '')),
      debitNet,
      currency,
    );
    const nonCurrentAssets = section(
      'nonCurrentAssets',
      'Non-current assets',
      assets.filter((r) => NON_CURRENT_ASSETS.has(r.subtype ?? '')),
      debitNet,
      currency,
    );
    const currentLiabilities = section(
      'currentLiabilities',
      'Current liabilities',
      liabilities.filter((r) => !NON_CURRENT_LIABILITIES.has(r.subtype ?? '')),
      creditNet,
      currency,
    );
    const nonCurrentLiabilities = section(
      'nonCurrentLiabilities',
      'Non-current liabilities',
      liabilities.filter((r) => NON_CURRENT_LIABILITIES.has(r.subtype ?? '')),
      creditNet,
      currency,
    );

    const netIncome = (rows: ActivityRow[]) =>
      Money.sum(
        rows.filter((r) => r.type === 'REVENUE' || r.type === 'EXPENSE').map(creditNet),
        currency,
      );
    const lifetimeEarnings = netIncome(all);
    const currentYear = netIncome(current);
    const priorYears = lifetimeEarnings.minus(currentYear);

    const equityLines: StatementLine[] = all
      .filter((r) => r.type === 'EQUITY')
      .map((r) => line(r, creditNet(r)))
      .filter((l) => !Money.of(l.amount, currency).isZero());
    const synthetic = (name: string, amount: Money): StatementLine => ({
      accountId: null,
      code: null,
      name,
      subtype: 'EARNINGS',
      amount: amount.toJSON().amount,
    });
    if (!priorYears.isZero())
      equityLines.push(synthetic('Retained earnings (prior years, unclosed)', priorYears));
    equityLines.push(synthetic(`Current year earnings (since ${fyStart})`, currentYear));
    const equity: StatementSection = {
      key: 'equity',
      label: 'Equity',
      lines: equityLines,
      total: Money.sum(
        equityLines.map((l) => m(l.amount)),
        currency,
      ).toJSON().amount,
    };

    const totalAssets = m(currentAssets.total).plus(m(nonCurrentAssets.total));
    const totalLiabilities = m(currentLiabilities.total).plus(m(nonCurrentLiabilities.total));
    const totalLe = totalLiabilities.plus(m(equity.total));
    return {
      asOf,
      currency,
      fiscalYearStart: fyStart,
      currentAssets,
      nonCurrentAssets,
      totalAssets: totalAssets.toJSON().amount,
      currentLiabilities,
      nonCurrentLiabilities,
      totalLiabilities: totalLiabilities.toJSON().amount,
      equity,
      totalEquity: equity.total,
      totalLiabilitiesAndEquity: totalLe.toJSON().amount,
      balanced: totalAssets.equals(totalLe),
    };
  }

  /**
   * Direct-method cash flow. Every posted entry that touches a cash or bank
   * account is split by its non-cash lines: each line's (credit - debit) is the
   * cash it brought in, so the categories add up exactly to the change in cash.
   * Transfers between cash accounts (e.g. deposits) have no non-cash lines and net to zero.
   */
  async cashFlow(
    businessId: string,
    currency: string,
    from: string,
    to: string,
  ): Promise<CashFlowStatement> {
    const rows = await this.prisma.$queryRaw<Array<ActivityRow & { inflow: string }>>`
      SELECT a.id, a.code, a.name, a.type::text AS type, a.subtype,
             SUM(l.debit)::text AS debit, SUM(l.credit)::text AS credit,
             SUM(l.credit - l.debit)::text AS inflow
      FROM journal_lines l
      JOIN journal_entries e ON e.id = l.entry_id
      JOIN accounts a ON a.id = l.account_id
      WHERE l.business_id = ${businessId}::uuid
        AND e.status = 'POSTED'
        AND e.date BETWEEN ${from}::date AND ${to}::date
        AND NOT (a.type = 'ASSET' AND COALESCE(a.subtype, '') IN ('CASH', 'BANK'))
        AND EXISTS (
          SELECT 1 FROM journal_lines cl JOIN accounts ca ON ca.id = cl.account_id
          WHERE cl.entry_id = e.id AND ca.type = 'ASSET' AND ca.subtype IN ('CASH', 'BANK')
        )
      GROUP BY a.id
      ORDER BY a.code`;

    const m = (v: string) => Money.of(v, currency);
    const byCategory: Record<CashCategory, ActivityRow[]> = {
      operating: [],
      investing: [],
      financing: [],
    };
    const inflows = new Map(rows.map((r) => [r.id, m(r.inflow)]));
    for (const r of rows) byCategory[cashCategory(r.type, r.subtype)].push(r);

    const make = (key: CashCategory, label: string): StatementSection => {
      const lines: StatementLine[] = [];
      let vat: Money | null = null;
      for (const r of byCategory[key]) {
        const amount = inflows.get(r.id)!;
        // Output VAT collected, input VAT paid and the VAT return all net into one line.
        if (VAT_SUBTYPES.has(r.subtype ?? '')) {
          vat = (vat ?? Money.zero(currency)).plus(amount);
          continue;
        }
        lines.push({ ...line(r, amount), name: cashLabel(r) });
      }
      if (vat) {
        lines.push({
          accountId: null,
          code: null,
          name: 'VAT collected less VAT paid (net)',
          subtype: 'VAT',
          amount: vat.toJSON().amount,
        });
      }
      const nonZero = lines.filter((l) => !m(l.amount).isZero());
      return {
        key,
        label,
        lines: nonZero,
        total: Money.sum(
          nonZero.map((l) => m(l.amount)),
          currency,
        ).toJSON().amount,
      };
    };
    const operating = make('operating', 'Operating activities');
    const investing = make('investing', 'Investing activities');
    const financing = make('financing', 'Financing activities');
    const netChange = m(operating.total).plus(m(investing.total)).plus(m(financing.total));

    const [opening, closing] = await Promise.all([
      this.cashBalance(businessId, currency, addDays(from, -1)),
      this.cashBalance(businessId, currency, to),
    ]);
    return {
      from,
      to,
      currency,
      method: 'direct',
      operating,
      investing,
      financing,
      netChange: netChange.toJSON().amount,
      openingCash: opening.toJSON().amount,
      closingCash: closing.toJSON().amount,
      reconciled: opening.plus(netChange).equals(closing),
    };
  }

  /** Sum of cash and bank account balances as of a date. */
  async cashBalance(businessId: string, currency: string, asOf: string): Promise<Money> {
    const [row] = await this.prisma.$queryRaw<Array<{ net: string }>>`
      SELECT COALESCE(SUM(l.debit - l.credit), 0)::text AS net
      FROM journal_lines l
      JOIN journal_entries e ON e.id = l.entry_id
      JOIN accounts a ON a.id = l.account_id
      WHERE l.business_id = ${businessId}::uuid AND e.status = 'POSTED' AND e.date <= ${asOf}::date
        AND a.type = 'ASSET' AND a.subtype IN ('CASH', 'BANK')`;
    return Money.of(row?.net ?? '0', currency);
  }
}

function line(r: ActivityRow, amount: Money): StatementLine {
  return {
    accountId: r.id,
    code: r.code,
    name: r.name,
    subtype: r.subtype,
    amount: amount.toJSON().amount,
  };
}

function section(
  key: string,
  label: string,
  rows: ActivityRow[],
  net: (r: ActivityRow) => Money,
  currency: string,
): StatementSection {
  const lines = rows
    .map((r) => line(r, net(r)))
    .filter((l) => !Money.of(l.amount, currency).isZero());
  return {
    key,
    label,
    lines,
    total: Money.sum(
      lines.map((l) => Money.of(l.amount, currency)),
      currency,
    ).toJSON().amount,
  };
}

/** First day of the fiscal year containing `date`, e.g. 2026-04-01 for 2026-11-29 with an April start. */
export function fiscalYearStart(date: string, startMonth: number): string {
  const year = Number(date.slice(0, 4));
  const month = Number(date.slice(5, 7));
  const y = month >= startMonth ? year : year - 1;
  return `${y}-${String(startMonth).padStart(2, '0')}-01`;
}

/** Normal-balance sign helper, exported for the dashboard. */
export const isDebitNormal = (t: AccountType) => DEBIT_NORMAL.has(t);
