import { Injectable } from '@nestjs/common';
import { AGING_BUCKETS, type AgingBucket, agingBucket, daysBetween, Money } from '@finsight/shared';
import { PrismaService } from '../prisma/prisma.service';

interface OpenRow {
  id: string;
  label: string | null;
  party_id: string;
  party_name: string;
  doc_date: string;
  due_date: string;
  total: string;
  paid: string;
}

export type AgingKind = 'AR' | 'AP';

/**
 * Receivables / payables aging as of any date.
 *
 * A document's balance as of D = total - allocations from payments dated <= D
 * that were not voided by D. Documents voided after D still count on D. This
 * makes the report reproduce history exactly, and the grand total must equal
 * the AR / AP control account balance in the ledger on the same date; the
 * response says whether it does (`ledger.reconciled`).
 */
@Injectable()
export class AgingService {
  constructor(private readonly prisma: PrismaService) {}

  async aging(businessId: string, currency: string, kind: AgingKind, asOf: string) {
    const rows =
      kind === 'AR'
        ? await this.openInvoices(businessId, asOf)
        : await this.openBills(businessId, asOf);
    const zero = () => Money.zero(currency);
    const emptyBuckets = () =>
      Object.fromEntries(AGING_BUCKETS.map((b) => [b, zero()])) as Record<AgingBucket, Money>;

    const parties = new Map<
      string,
      {
        partyId: string;
        name: string;
        buckets: Record<AgingBucket, Money>;
        total: Money;
        documents: unknown[];
      }
    >();
    const totals = emptyBuckets();
    let grand = zero();

    for (const r of rows) {
      const total = Money.of(r.total, currency);
      const balance = total.minus(Money.of(r.paid, currency));
      if (!balance.isPositive()) continue;

      const daysPastDue = daysBetween(r.due_date, asOf);
      const bucket = agingBucket(daysPastDue);
      const party = parties.get(r.party_id) ?? {
        partyId: r.party_id,
        name: r.party_name,
        buckets: emptyBuckets(),
        total: zero(),
        documents: [],
      };
      party.buckets[bucket] = party.buckets[bucket].plus(balance);
      party.total = party.total.plus(balance);
      party.documents.push({
        id: r.id,
        label: r.label,
        date: r.doc_date,
        dueDate: r.due_date,
        daysPastDue: Math.max(0, daysPastDue),
        bucket,
        total: total.toJSON().amount,
        paid: Money.of(r.paid, currency).toJSON().amount,
        balance: balance.toJSON().amount,
      });
      parties.set(r.party_id, party);
      totals[bucket] = totals[bucket].plus(balance);
      grand = grand.plus(balance);
    }

    const ledger = await this.controlBalance(businessId, currency, kind, asOf);
    const json = (b: Record<AgingBucket, Money>) =>
      Object.fromEntries(AGING_BUCKETS.map((k) => [k, b[k].toJSON().amount])) as Record<
        AgingBucket,
        string
      >;

    return {
      kind,
      asOf,
      currency,
      buckets: AGING_BUCKETS,
      totals: { ...json(totals), total: grand.toJSON().amount },
      parties: [...parties.values()]
        .sort((a, b) => b.total.compare(a.total))
        .map((p) => ({
          partyId: p.partyId,
          name: p.name,
          ...json(p.buckets),
          total: p.total.toJSON().amount,
          documents: p.documents,
        })),
      ledger: {
        accountCode: ledger.code,
        balance: ledger.balance.toJSON().amount,
        difference: ledger.balance.minus(grand).toJSON().amount,
        /** False means entries were posted to the control account outside invoices/bills/payments. */
        reconciled: ledger.balance.equals(grand),
      },
    };
  }

  private openInvoices(businessId: string, asOf: string) {
    return this.prisma.$queryRaw<OpenRow[]>`
      SELECT i.id, i.number AS label, i.customer_id AS party_id, c.name AS party_name,
             i.issue_date::text AS doc_date, i.due_date::text AS due_date, i.total::text AS total,
             COALESCE((
               SELECT SUM(a.amount) FROM payment_allocations a JOIN payments p ON p.id = a.payment_id
               WHERE a.invoice_id = i.id AND p.date <= ${asOf}::date
                 AND (p.status = 'POSTED' OR p.void_date > ${asOf}::date)
             ), 0)::text AS paid
      FROM invoices i JOIN customers c ON c.id = i.customer_id
      WHERE i.business_id = ${businessId}::uuid
        AND i.status <> 'DRAFT'
        AND i.issue_date <= ${asOf}::date
        AND (i.status <> 'VOID' OR i.void_date > ${asOf}::date)
      ORDER BY i.due_date, i.number`;
  }

  private openBills(businessId: string, asOf: string) {
    return this.prisma.$queryRaw<OpenRow[]>`
      SELECT b.id, b.reference AS label, b.supplier_id AS party_id, s.name AS party_name,
             b.bill_date::text AS doc_date, b.due_date::text AS due_date, b.total::text AS total,
             COALESCE((
               SELECT SUM(a.amount) FROM payment_allocations a JOIN payments p ON p.id = a.payment_id
               WHERE a.bill_id = b.id AND p.date <= ${asOf}::date
                 AND (p.status = 'POSTED' OR p.void_date > ${asOf}::date)
             ), 0)::text AS paid
      FROM bills b JOIN suppliers s ON s.id = b.supplier_id
      WHERE b.business_id = ${businessId}::uuid
        AND b.status <> 'DRAFT'
        AND b.bill_date <= ${asOf}::date
        AND (b.status <> 'VOID' OR b.void_date > ${asOf}::date)
      ORDER BY b.due_date`;
  }

  /** AR is debit-normal, AP credit-normal; both returned as positive "owed" amounts. */
  private async controlBalance(
    businessId: string,
    currency: string,
    kind: AgingKind,
    asOf: string,
  ) {
    const [row] = await this.prisma.$queryRaw<Array<{ code: string | null; net: string | null }>>`
      SELECT MIN(a.code) AS code, COALESCE(SUM(l.debit - l.credit), 0)::text AS net
      FROM accounts a
      LEFT JOIN journal_lines l ON l.account_id = a.id
        AND EXISTS (SELECT 1 FROM journal_entries e WHERE e.id = l.entry_id AND e.status = 'POSTED' AND e.date <= ${asOf}::date)
      WHERE a.business_id = ${businessId}::uuid AND a.subtype = ${kind} AND a.is_system`;
    const net = Money.of(row?.net ?? '0', currency);
    return { code: row?.code ?? null, balance: kind === 'AR' ? net : net.negate() };
  }
}

export type AgingReport = Awaited<ReturnType<AgingService['aging']>>;
