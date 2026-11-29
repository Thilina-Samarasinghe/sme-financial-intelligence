import { Injectable } from '@nestjs/common';
import {
  addDays,
  type DashboardMonth,
  type DashboardSummary,
  daysOutstanding,
  type Kpi,
  Money,
  percentChange,
  pointChange,
  runwayMonths,
} from '@finsight/shared';
import { todayIn } from '../common/format';
import { PrismaService } from '../prisma/prisma.service';
import { AgingService } from './aging.service';
import { StatementsService } from './statements.service';

interface Ctx {
  businessId: string;
  currency: string;
  timezone: string;
}

interface MonthRow {
  month: string;
  type: string;
  subtype: string | null;
  debit: string;
  credit: string;
}

/** 'YYYY-MM' -> first and last day. */
function monthRange(month: string): { from: string; to: string } {
  const [y, m] = month.split('-').map(Number) as [number, number];
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return { from: `${month}-01`, to: `${month}-${String(last).padStart(2, '0')}` };
}

function shiftMonth(month: string, delta: number): string {
  const [y, m] = month.split('-').map(Number) as [number, number];
  const d = new Date(Date.UTC(y, m - 1 + delta, 1));
  return d.toISOString().slice(0, 7);
}

const kpi = (value: string | null, previous: string | null, change: string | null): Kpi => ({
  value,
  previous,
  changePct: change,
});

/**
 * The owner's one-screen view. Every figure is derived from the same ledger
 * aggregation as the statements, and the balance figures come from the aging
 * reports, so the dashboard can never disagree with the reports.
 */
@Injectable()
export class DashboardService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly statements: StatementsService,
    private readonly aging: AgingService,
  ) {}

  async summary(ctx: Ctx, requestedMonth?: string): Promise<DashboardSummary> {
    const today = todayIn(ctx.timezone);
    const latest = await this.latestActivityMonth(ctx.businessId, today);
    const month = requestedMonth ?? latest ?? today.slice(0, 7);
    const { from, to } = monthRange(month);
    const prev = monthRange(shiftMonth(month, -1));
    const c = ctx.currency;
    const m = (v: string) => Money.of(v, c);

    const [curRows, prevRows] = await Promise.all([
      this.statements.activity(ctx.businessId, from, to),
      this.statements.activity(ctx.businessId, prev.from, prev.to),
    ]);
    const cur = this.statements.buildPnl(curRows, c);
    const before = this.statements.buildPnl(prevRows, c);
    const expenses = (p: typeof cur) =>
      m(p.costOfSales.total).plus(m(p.operatingExpenses.total)).toJSON().amount;

    // Balance-sheet style figures are "as of" the end of the month, but never in the future.
    const asOf = to < today ? to : today;
    const [cash, ar, ap, revenue90] = await Promise.all([
      this.statements.cashBalance(ctx.businessId, c, asOf),
      this.aging.aging(ctx.businessId, c, 'AR', asOf),
      this.aging.aging(ctx.businessId, c, 'AP', asOf),
      this.statements.activity(ctx.businessId, addDays(asOf, -89), asOf),
    ]);
    const arDocs = ar.parties.flatMap((p) =>
      p.documents.map((d) => ({ ...(d as DocRow), party: p.name })),
    );
    const apDocs = ap.parties.flatMap((p) =>
      p.documents.map((d) => ({ ...(d as DocRow), party: p.name })),
    );
    const in30 = addDays(asOf, 30);

    const monthly = await this.monthly(ctx.businessId, c, shiftMonth(month, -11), month);
    // Runway uses the last three *complete* months: a month still in progress would understate inflows.
    const complete = to < today ? monthly : monthly.slice(0, -1);
    const deltas = complete
      .slice(-4)
      .map((x, i, arr) => (i === 0 ? null : m(x.cashEnd).minus(m(arr[i - 1]!.cashEnd))));
    const known = deltas.filter((d): d is Money => d !== null);
    const avgFlow = known.length
      ? Money.sum(known, c).allocate(known.length)[0]!.toJSON().amount
      : '0';

    const topExpenses = [...cur.costOfSales.lines, ...cur.operatingExpenses.lines]
      .sort((a, b) => m(b.amount).compare(m(a.amount)))
      .slice(0, 5);

    return {
      month,
      from,
      to,
      currency: c,
      latestActivityMonth: latest,
      kpis: {
        revenue: kpi(
          cur.revenue.total,
          before.revenue.total,
          percentChange(cur.revenue.total, before.revenue.total),
        ),
        expenses: kpi(
          expenses(cur),
          expenses(before),
          percentChange(expenses(cur), expenses(before)),
        ),
        netProfit: kpi(
          cur.netProfit,
          before.netProfit,
          percentChange(cur.netProfit, before.netProfit),
        ),
        grossMarginPct: kpi(
          cur.grossMarginPct,
          before.grossMarginPct,
          pointChange(cur.grossMarginPct, before.grossMarginPct),
        ),
        netMarginPct: kpi(
          cur.netMarginPct,
          before.netMarginPct,
          pointChange(cur.netMarginPct, before.netMarginPct),
        ),
      },
      position: {
        asOf,
        cash: cash.toJSON().amount,
        receivables: ar.totals.total,
        receivablesOverdue: m(ar.totals.total).minus(m(ar.totals.current)).toJSON().amount,
        payables: ap.totals.total,
        payablesDueNext30Days: Money.sum(
          apDocs.filter((d) => d.dueDate <= in30).map((d) => m(d.balance)),
          c,
        ).toJSON().amount,
        dso: daysOutstanding(
          ar.totals.total,
          this.statements.buildPnl(revenue90, c).revenue.total,
          90,
        ),
        runwayMonths: runwayMonths(cash.toStorageString(), avgFlow),
      },
      monthly,
      topExpenses,
      overdueInvoices: arDocs
        .filter((d) => d.daysPastDue > 0)
        .sort((a, b) => b.daysPastDue - a.daysPastDue)
        .slice(0, 5)
        .map((d) => ({
          id: d.id,
          number: d.label,
          customer: d.party,
          dueDate: d.dueDate,
          daysOverdue: d.daysPastDue,
          balance: d.balance,
        })),
      upcomingBills: apDocs
        .filter((d) => d.dueDate <= in30)
        .sort((a, b) => a.dueDate.localeCompare(b.dueDate))
        .slice(0, 5)
        .map((d) => ({
          id: d.id,
          reference: d.label,
          supplier: d.party,
          dueDate: d.dueDate,
          balance: d.balance,
        })),
    };
  }

  /** Revenue, expenses, profit and month-end cash for each month in [first, last]. */
  async monthly(
    businessId: string,
    currency: string,
    first: string,
    last: string,
  ): Promise<DashboardMonth[]> {
    const { from } = monthRange(first);
    const { to } = monthRange(last);
    const rows = await this.prisma.$queryRaw<MonthRow[]>`
      SELECT to_char(e.date, 'YYYY-MM') AS month, a.type::text AS type, a.subtype,
             SUM(l.debit)::text AS debit, SUM(l.credit)::text AS credit
      FROM journal_lines l
      JOIN journal_entries e ON e.id = l.entry_id
      JOIN accounts a ON a.id = l.account_id
      WHERE l.business_id = ${businessId}::uuid AND e.status = 'POSTED'
        AND e.date BETWEEN ${from}::date AND ${to}::date
      GROUP BY 1, 2, 3`;
    const m = (v: string) => Money.of(v, currency);
    let cash = await this.statements.cashBalance(businessId, currency, addDays(from, -1));

    const out: DashboardMonth[] = [];
    for (let mo = first; mo <= last; mo = shiftMonth(mo, 1)) {
      const r = rows.filter((x) => x.month === mo);
      const sum = (pred: (x: MonthRow) => boolean, sign: 'credit' | 'debit') =>
        Money.sum(
          r
            .filter(pred)
            .map((x) =>
              sign === 'credit' ? m(x.credit).minus(m(x.debit)) : m(x.debit).minus(m(x.credit)),
            ),
          currency,
        );
      const revenue = sum((x) => x.type === 'REVENUE' && x.subtype !== 'OTHER_INCOME', 'credit');
      const otherIncome = sum(
        (x) => x.type === 'REVENUE' && x.subtype === 'OTHER_INCOME',
        'credit',
      );
      const expenses = sum((x) => x.type === 'EXPENSE', 'debit');
      cash = cash.plus(
        sum((x) => x.type === 'ASSET' && (x.subtype === 'CASH' || x.subtype === 'BANK'), 'debit'),
      );
      out.push({
        month: mo,
        revenue: revenue.toJSON().amount,
        expenses: expenses.toJSON().amount,
        netProfit: revenue.plus(otherIncome).minus(expenses).toJSON().amount,
        cashEnd: cash.toJSON().amount,
      });
    }
    return out;
  }

  private async latestActivityMonth(businessId: string, today: string): Promise<string | null> {
    // Latest month with trading activity (revenue or expense lines). Balance-only entries such as
    // transfers or corrections should not make an empty month the default view.
    const [row] = await this.prisma.$queryRaw<Array<{ month: string | null }>>`
      SELECT to_char(MAX(e.date), 'YYYY-MM') AS month
      FROM journal_entries e
      JOIN journal_lines l ON l.entry_id = e.id
      JOIN accounts a ON a.id = l.account_id
      WHERE e.business_id = ${businessId}::uuid AND e.status = 'POSTED' AND e.date <= ${today}::date
        AND a.type IN ('REVENUE', 'EXPENSE')`;
    return row?.month ?? null;
  }
}

interface DocRow {
  id: string;
  label: string | null;
  dueDate: string;
  daysPastDue: number;
  balance: string;
}
