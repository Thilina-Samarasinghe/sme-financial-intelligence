import { Injectable } from '@nestjs/common';
import { addDays, Money } from '@finsight/shared';
import { merchantKey } from '../ingestion/statement';
import { PrismaService } from '../prisma/prisma.service';
import { RecurringService } from '../recurring/recurring.service';
import { AgingService } from '../reports/aging.service';
import { StatementsService } from '../reports/statements.service';
import type { AnomalyRequest, ForecastRequest, HealthRequest } from './intelligence.client';

export interface IntelCtx {
  businessId: string;
  userId: string;
  currency: string;
  timezone: string;
  fiscalYearStartMonth: number;
}

const HISTORY_DAYS = 365;
/** The detector compares each payment with the year before it, so send the window plus one year. */
const ANOMALY_LOOKBACK_DAYS = 366;

/**
 * Turns the ledger into the intelligence service's inputs. The service never
 * sees the database (ADR 0003); everything it learns about a business comes
 * through these builders, always scoped to one business.
 */
@Injectable()
export class InputsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly statements: StatementsService,
    private readonly aging: AgingService,
    private readonly recurring: RecurringService,
  ) {}

  /**
   * Hybrid forecast input:
   *  - known flows: open invoices (with each customer's payment-delay history), open bills, recurring items;
   *  - history: daily cash movement NOT explained by those (payments of invoices/bills and recurring
   *    occurrences are excluded, so they are not counted twice).
   */
  async forecast(
    ctx: IntelCtx,
    asOf: string,
    horizonDays: number,
    minCash: string,
  ): Promise<ForecastRequest> {
    const from = addDays(asOf, -(HISTORY_DAYS - 1));
    const [opening, history, ar, ap, upcoming, delays] = await Promise.all([
      this.statements.cashBalance(ctx.businessId, ctx.currency, asOf),
      this.prisma.$queryRaw<Array<{ date: string; net: string }>>`
        SELECT e.date::text AS date, SUM(l.debit - l.credit)::text AS net
        FROM journal_lines l
        JOIN journal_entries e ON e.id = l.entry_id
        JOIN accounts a ON a.id = l.account_id
        WHERE l.business_id = ${ctx.businessId}::uuid AND e.status = 'POSTED'
          AND a.type = 'ASSET' AND a.subtype IN ('CASH', 'BANK')
          AND e.date BETWEEN ${from}::date AND ${asOf}::date
          AND e.source_type <> 'PAYMENT'
          AND NOT EXISTS (SELECT 1 FROM recurring_occurrences o WHERE o.journal_entry_id = e.id)
        GROUP BY e.date
        ORDER BY e.date`,
      this.aging.aging(ctx.businessId, ctx.currency, 'AR', asOf),
      this.aging.aging(ctx.businessId, ctx.currency, 'AP', asOf),
      this.recurring.upcoming({ ...ctx, ip: undefined }, horizonDays),
      this.customerDelays(ctx.businessId, asOf),
    ]);

    const docs = <T extends { documents: unknown[]; partyId: string; name: string }>(
      parties: T[],
    ) =>
      parties.flatMap((p) =>
        (
          p.documents as Array<{
            id: string;
            label: string | null;
            dueDate: string;
            balance: string;
          }>
        ).map((d) => ({
          ...d,
          partyId: p.partyId,
          // "INV-000084 Hill Hotel": number plus who owes it, as shown on the forecast page.
          label: [d.label, p.name].filter(Boolean).join(' '),
        })),
      );

    return {
      asOf,
      horizonDays,
      openingCash: opening.toJSON().amount,
      // Fill every day so "no movement" is a real zero, not a gap.
      history: fillDays(
        from,
        asOf,
        new Map(history.map((h) => [h.date, Money.of(h.net, ctx.currency).toJSON().amount])),
      ),
      receivables: docs(ar.parties).map((d) => ({
        id: d.id,
        label: d.label ?? 'Invoice',
        customerId: d.partyId,
        dueDate: d.dueDate,
        balance: d.balance,
      })),
      customerDelays: delays,
      payables: docs(ap.parties).map((d) => ({
        id: d.id,
        label: d.label ?? 'Bill',
        dueDate: d.dueDate,
        balance: d.balance,
      })),
      scheduled: upcoming.items.map((i) => ({
        date: i.dueDate,
        amount: i.cashImpact,
        label: i.name,
      })),
      threshold: Money.of(minCash, ctx.currency).toJSON().amount,
    };
  }

  /** Days late (last payment date - due date) of each customer's fully paid invoices, last 2 years. */
  private async customerDelays(
    businessId: string,
    asOf: string,
  ): Promise<Record<string, number[]>> {
    const rows = await this.prisma.$queryRaw<Array<{ customer_id: string; days_late: number }>>`
      SELECT i.customer_id, (MAX(p.date) - i.due_date)::int AS days_late
      FROM invoices i
      JOIN payment_allocations a ON a.invoice_id = i.id
      JOIN payments p ON p.id = a.payment_id AND p.status = 'POSTED'
      WHERE i.business_id = ${businessId}::uuid AND i.status = 'PAID'
        AND i.issue_date >= ${addDays(asOf, -730)}::date AND i.issue_date <= ${asOf}::date
      GROUP BY i.id, i.customer_id, i.due_date`;
    const out: Record<string, number[]> = {};
    for (const r of rows) (out[r.customer_id] ??= []).push(Number(r.days_late));
    return out;
  }

  /**
   * Anomaly input: every payment out of cash/bank (category = the main account it paid for,
   * counterparty = the merchant key of its memo) plus daily cash sales for sales-drop detection.
   * Reversed entries and reversals are left out: a corrected mistake is not an anomaly.
   */
  async anomalies(ctx: IntelCtx, asOf: string, windowDays: number): Promise<AnomalyRequest> {
    const from = addDays(asOf, -(windowDays + ANOMALY_LOOKBACK_DAYS));
    const [payments, sales] = await Promise.all([
      this.prisma.$queryRaw<
        Array<{
          id: string;
          date: string;
          memo: string | null;
          amount: string;
          code: string;
          name: string;
        }>
      >`
        WITH cash AS (
          SELECT l.entry_id, SUM(l.debit - l.credit) AS net
          FROM journal_lines l JOIN accounts a ON a.id = l.account_id
          WHERE l.business_id = ${ctx.businessId}::uuid AND a.type = 'ASSET' AND a.subtype IN ('CASH', 'BANK')
          GROUP BY l.entry_id
        )
        SELECT e.id, e.date::text AS date, e.memo, (-c.net)::text AS amount, top.code, top.name
        FROM cash c
        JOIN journal_entries e ON e.id = c.entry_id
        JOIN LATERAL (
          SELECT a.code, a.name FROM journal_lines l2 JOIN accounts a ON a.id = l2.account_id
          WHERE l2.entry_id = e.id AND l2.debit > 0 AND NOT (a.type = 'ASSET' AND a.subtype IN ('CASH', 'BANK'))
          ORDER BY l2.debit DESC LIMIT 1
        ) top ON true
        WHERE c.net < 0 AND e.status = 'POSTED' AND e.source_type <> 'REVERSAL'
          AND e.date BETWEEN ${from}::date AND ${asOf}::date
          AND NOT EXISTS (SELECT 1 FROM journal_entries r WHERE r.reverses_entry_id = e.id)
        ORDER BY e.date, e.created_at`,
      this.cashSales(ctx.businessId, from, asOf),
    ]);
    return {
      asOf,
      windowStart: addDays(asOf, -(windowDays - 1)),
      transactions: payments.map((p) => ({
        id: p.id,
        date: p.date,
        category: p.code,
        categoryName: p.name,
        counterparty: merchantKey(p.memo ?? '') || p.code,
        amount: Money.of(p.amount, ctx.currency).toJSON().amount,
        direction: 'OUT',
      })),
      dailyRevenue: sales.map((s) => ({
        date: s.date,
        amount: Money.of(s.amount, ctx.currency).toJSON().amount,
      })),
    };
  }

  /** Daily cash sales (revenue received straight into cash or bank) between two dates. */
  private cashSales(businessId: string, from: string, to: string) {
    return this.prisma.$queryRaw<Array<{ date: string; amount: string }>>`
        SELECT e.date::text AS date, SUM(l.credit - l.debit)::text AS amount
        FROM journal_lines l
        JOIN journal_entries e ON e.id = l.entry_id
        JOIN accounts a ON a.id = l.account_id
        WHERE l.business_id = ${businessId}::uuid AND e.status = 'POSTED'
          AND a.type = 'REVENUE' AND COALESCE(a.subtype, '') <> 'OTHER_INCOME'
          AND e.date BETWEEN ${from}::date AND ${to}::date
          AND EXISTS (
            SELECT 1 FROM journal_lines cl JOIN accounts ca ON ca.id = cl.account_id
            WHERE cl.entry_id = e.id AND ca.type = 'ASSET' AND ca.subtype IN ('CASH', 'BANK')
          )
        GROUP BY e.date ORDER BY e.date`;
  }

  /** A year of daily cash sales: the baseline that a scenario's sales change is applied to. */
  async salesHistory(ctx: IntelCtx, asOf: string): Promise<Array<{ date: string; net: string }>> {
    const rows = await this.cashSales(ctx.businessId, addDays(asOf, -(HISTORY_DAYS - 1)), asOf);
    return rows.map((r) => ({
      date: r.date,
      net: Money.of(r.amount, ctx.currency).toJSON().amount,
    }));
  }

  /** Health score inputs from the statements, all as of the same date. */
  async health(ctx: IntelCtx, asOf: string): Promise<HealthRequest> {
    const c = ctx.currency;
    const [bs, pl12, pl3, cf3, rev90] = await Promise.all([
      this.statements.balanceSheet(ctx.businessId, c, asOf, ctx.fiscalYearStartMonth),
      this.statements.activity(ctx.businessId, addDays(asOf, -364), asOf),
      this.statements.activity(ctx.businessId, addDays(asOf, -90), asOf),
      this.statements.cashFlow(ctx.businessId, c, addDays(asOf, -90), asOf),
      this.statements.activity(ctx.businessId, addDays(asOf, -89), asOf),
    ]);
    const p12 = this.statements.buildPnl(pl12, c);
    const p3 = this.statements.buildPnl(pl3, c);
    const receivables = Money.sum(
      bs.currentAssets.lines.filter((l) => l.subtype === 'AR').map((l) => Money.of(l.amount, c)),
      c,
    );
    const loans = Money.sum(
      [...bs.currentLiabilities.lines, ...bs.nonCurrentLiabilities.lines]
        .filter((l) => l.subtype === 'LOAN')
        .map((l) => Money.of(l.amount, c)),
      c,
    );
    return {
      asOf,
      metrics: {
        currentAssets: bs.currentAssets.total,
        currentLiabilities: bs.currentLiabilities.total,
        revenue12m: p12.revenue.total,
        netProfit12m: p12.netProfit,
        revenue3m: p3.revenue.total,
        operatingCashFlow3m: cf3.operating.total,
        receivables: receivables.toJSON().amount,
        revenue90d: this.statements.buildPnl(rev90, c).revenue.total,
        debt: loans.toJSON().amount,
        equity: bs.totalEquity,
      },
    };
  }

  /** Actual closing cash for each of the last `days` days (context for the forecast chart). */
  async cashHistory(ctx: IntelCtx, asOf: string, days: number) {
    const from = addDays(asOf, -(days - 1));
    const [opening, moves] = await Promise.all([
      this.statements.cashBalance(ctx.businessId, ctx.currency, addDays(from, -1)),
      this.prisma.$queryRaw<Array<{ date: string; net: string }>>`
        SELECT e.date::text AS date, SUM(l.debit - l.credit)::text AS net
        FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id JOIN accounts a ON a.id = l.account_id
        WHERE l.business_id = ${ctx.businessId}::uuid AND e.status = 'POSTED'
          AND a.type = 'ASSET' AND a.subtype IN ('CASH', 'BANK') AND e.date BETWEEN ${from}::date AND ${asOf}::date
        GROUP BY e.date`,
    ]);
    const byDay = new Map(moves.map((m) => [m.date, m.net]));
    let balance = opening;
    return fillDays(from, asOf, new Map()).map(({ date }) => {
      balance = balance.plus(Money.of(byDay.get(date) ?? '0', ctx.currency));
      return { date, balance: balance.toJSON().amount };
    });
  }
}

function fillDays(
  from: string,
  to: string,
  values: Map<string, string>,
): Array<{ date: string; net: string }> {
  const out: Array<{ date: string; net: string }> = [];
  for (let d = from; d <= to; d = addDays(d, 1))
    out.push({ date: d, net: values.get(d) ?? '0.00' });
  return out;
}
