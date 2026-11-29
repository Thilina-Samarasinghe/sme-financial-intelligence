import { Injectable } from '@nestjs/common';
import { Money } from '@finsight/shared';
import type { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { containsWord, matchKeywordRule } from './keyword-rules';
import { merchantKey, normalizeDescription } from './statement';

export type SuggestionSource = 'RULE' | 'MATCH' | 'HISTORY' | 'KEYWORD';

export interface Suggestion {
  type: 'ACCOUNT' | 'INVOICE' | 'BILL';
  accountId?: string;
  taxCodeId?: string;
  invoiceId?: string;
  billId?: string;
  label: string;
  /** 0-1. Suggestions at or above AUTO_APPLY are pre-filled as the decision. */
  confidence: number;
  source: SuggestionSource;
  reason: string;
  ruleId?: string;
}

/** Confidence from which a suggestion is applied automatically (the row becomes READY). */
export const AUTO_APPLY = 0.75;

const CONFIDENCE = {
  rule: 0.95,
  documentByNumber: 0.97,
  documentByName: 0.85,
  documentByAmountOnly: 0.6,
  historyStrong: 0.9,
  historySingle: 0.8,
  keyword: 0.8,
};

const GENERIC_NAME_WORDS = new Set([
  'HOTEL',
  'HOTELS',
  'STORES',
  'STORE',
  'TRADERS',
  'TRADING',
  'COMPANY',
  'GROUP',
  'HOUSE',
  'LIMITED',
  'PRIVATE',
  'ENTERPRISES',
  'HOLDINGS',
  'SUPPLIERS',
  'DISTRIBUTORS',
  'CANTEEN',
]);

export interface ClassifiableRow {
  date: string;
  description: string;
  amount: string;
}

interface Context {
  rules: Array<{
    id: string;
    pattern: string;
    matchType: string;
    direction: string;
    accountId: string;
    taxCodeId: string | null;
  }>;
  accountsByCode: Map<string, { id: string; code: string; name: string }>;
  accountsById: Map<string, { id: string; code: string; name: string }>;
  vatTaxCodeId: string | null;
  history: Map<string, Map<string, number>>;
  invoices: Array<{ id: string; number: string; customer: string; date: string; balance: Money }>;
  bills: Array<{
    id: string;
    reference: string | null;
    supplier: string;
    date: string;
    balance: Money;
  }>;
}

/**
 * Rule-based classification v1 (the ML classifier arrives in Phase 5).
 * Candidates, each with a confidence; the highest wins:
 *   1. the business's own rules                                   0.95
 *   2. an open invoice/bill: number in the narration 0.97, name + exact amount 0.85, unique amount 0.60
 *   3. history: how this merchant was classified before           0.90 (consistent, 2+) / 0.80 (once)
 *   4. built-in Sri Lankan keywords (CEB, Dialog, Keells, ...)    0.80
 */
@Injectable()
export class ClassifierService {
  constructor(private readonly prisma: PrismaService) {}

  async suggest(
    db: Prisma.TransactionClient | PrismaService,
    business: { id: string; vatNo: string | null },
    rows: ClassifiableRow[],
  ): Promise<Array<Suggestion | null>> {
    const ctx = await this.loadContext(db, business);
    return rows.map((r) => this.suggestOne(ctx, r));
  }

  private suggestOne(ctx: Context, row: ClassifiableRow): Suggestion | null {
    const normalized = normalizeDescription(row.description);
    const amount = Money.of(row.amount);
    const direction: 'IN' | 'OUT' = amount.isPositive() ? 'IN' : 'OUT';
    const magnitude = direction === 'IN' ? amount : amount.negate();
    const candidates: Suggestion[] = [];
    const label = (id: string) => {
      const a = ctx.accountsById.get(id);
      return a ? `${a.code} ${a.name}` : 'Account';
    };

    // 1. Business rules (first matching rule by priority).
    const rule = ctx.rules.find((r) => {
      if (r.direction !== 'ANY' && r.direction !== direction) return false;
      const p = normalizeDescription(r.pattern);
      return r.matchType === 'EXACT'
        ? normalized === p
        : r.matchType === 'STARTS_WITH'
          ? normalized.startsWith(p)
          : normalized.includes(p);
    });
    if (rule && ctx.accountsById.has(rule.accountId)) {
      candidates.push({
        type: 'ACCOUNT',
        accountId: rule.accountId,
        ...(rule.taxCodeId ? { taxCodeId: rule.taxCodeId } : {}),
        label: label(rule.accountId),
        confidence: CONFIDENCE.rule,
        source: 'RULE',
        reason: `Your rule "${rule.pattern}"`,
        ruleId: rule.id,
      });
    }

    // 2. Open invoices (money in) or bills (money out).
    const doc =
      direction === 'IN'
        ? this.matchInvoice(ctx, normalized, magnitude, row.date)
        : this.matchBill(ctx, normalized, magnitude, row.date);
    if (doc) candidates.push(doc);

    // 3. History for this merchant.
    const key = merchantKey(row.description);
    const counts = key ? ctx.history.get(`${direction}|${key}`) : undefined;
    if (counts) {
      const total = [...counts.values()].reduce((s, n) => s + n, 0);
      const [topId, topN] = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]!;
      const share = topN / total;
      if (ctx.accountsById.has(topId) && share >= 0.75) {
        candidates.push({
          type: 'ACCOUNT',
          accountId: topId,
          label: label(topId),
          confidence: total >= 2 ? CONFIDENCE.historyStrong : CONFIDENCE.historySingle,
          source: 'HISTORY',
          reason: `"${key}" was posted to this account ${topN} time${topN > 1 ? 's' : ''} before`,
        });
      }
    }

    // 4. Built-in keywords.
    const kw = matchKeywordRule(normalized, direction);
    const target = kw?.codes.map((c) => ctx.accountsByCode.get(c)).find(Boolean);
    if (kw && target) {
      candidates.push({
        type: 'ACCOUNT',
        accountId: target.id,
        ...(kw.vatOnSales && ctx.vatTaxCodeId ? { taxCodeId: ctx.vatTaxCodeId } : {}),
        label: label(target.id),
        confidence: CONFIDENCE.keyword,
        source: 'KEYWORD',
        reason: kw.label,
      });
    }

    candidates.sort((a, b) => b.confidence - a.confidence);
    return candidates[0] ?? null;
  }

  private matchInvoice(
    ctx: Context,
    normalized: string,
    amount: Money,
    date: string,
  ): Suggestion | null {
    const open = ctx.invoices.filter((i) => i.date <= date);
    const byNumber = open.find((i) => numberMentioned(normalized, i.number));
    if (byNumber && amount.compare(byNumber.balance) <= 0) {
      return {
        type: 'INVOICE',
        invoiceId: byNumber.id,
        label: `${byNumber.number} ${byNumber.customer}`,
        confidence: CONFIDENCE.documentByNumber,
        source: 'MATCH',
        reason: `${byNumber.number} is mentioned`,
      };
    }
    const sameAmount = open.filter((i) => i.balance.equals(amount));
    const byName = sameAmount.find((i) => nameMentioned(normalized, i.customer));
    if (byName) {
      return {
        type: 'INVOICE',
        invoiceId: byName.id,
        label: `${byName.number} ${byName.customer}`,
        confidence: CONFIDENCE.documentByName,
        source: 'MATCH',
        reason: `Customer name and exact balance match`,
      };
    }
    if (sameAmount.length === 1) {
      const i = sameAmount[0]!;
      return {
        type: 'INVOICE',
        invoiceId: i.id,
        label: `${i.number} ${i.customer}`,
        confidence: CONFIDENCE.documentByAmountOnly,
        source: 'MATCH',
        reason: 'Only open invoice with this exact balance',
      };
    }
    return null;
  }

  private matchBill(
    ctx: Context,
    normalized: string,
    amount: Money,
    date: string,
  ): Suggestion | null {
    const open = ctx.bills.filter((b) => b.date <= date);
    const byRef = open.find((b) => b.reference && numberMentioned(normalized, b.reference));
    if (byRef && amount.compare(byRef.balance) <= 0) {
      return {
        type: 'BILL',
        billId: byRef.id,
        label: `${byRef.reference} ${byRef.supplier}`,
        confidence: CONFIDENCE.documentByNumber,
        source: 'MATCH',
        reason: `Bill ${byRef.reference} is mentioned`,
      };
    }
    const sameAmount = open.filter((b) => b.balance.equals(amount));
    const byName = sameAmount.find((b) => nameMentioned(normalized, b.supplier));
    if (byName) {
      return {
        type: 'BILL',
        billId: byName.id,
        label: `${byName.reference ?? 'Bill'} ${byName.supplier}`,
        confidence: CONFIDENCE.documentByName,
        source: 'MATCH',
        reason: 'Supplier name and exact balance match',
      };
    }
    if (sameAmount.length === 1) {
      const b = sameAmount[0]!;
      return {
        type: 'BILL',
        billId: b.id,
        label: `${b.reference ?? 'Bill'} ${b.supplier}`,
        confidence: CONFIDENCE.documentByAmountOnly,
        source: 'MATCH',
        reason: 'Only open bill with this exact balance',
      };
    }
    return null;
  }

  private async loadContext(
    db: Prisma.TransactionClient | PrismaService,
    business: { id: string; vatNo: string | null },
  ): Promise<Context> {
    const businessId = business.id;
    const [rules, accounts, vat, history, invoices, bills] = await Promise.all([
      db.classificationRule.findMany({
        where: { businessId, isActive: true },
        orderBy: [{ priority: 'asc' }, { createdAt: 'asc' }],
      }),
      db.account.findMany({
        where: { businessId, isActive: true },
        select: { id: true, code: true, name: true },
      }),
      business.vatNo
        ? db.taxCode.findFirst({
            where: { businessId, code: 'VAT18', isActive: true },
            select: { id: true },
          })
        : null,
      db.bankImportRow.findMany({
        where: { businessId, status: 'POSTED', decisionType: 'ACCOUNT' },
        select: { description: true, accountId: true, amount: true },
        orderBy: { updatedAt: 'desc' },
        take: 5000,
      }),
      db.invoice.findMany({
        where: { businessId, status: { in: ['ISSUED', 'PARTIALLY_PAID'] } },
        include: { customer: { select: { name: true } } },
      }),
      db.bill.findMany({
        where: { businessId, status: { in: ['APPROVED', 'PARTIALLY_PAID'] } },
        include: { supplier: { select: { name: true } } },
      }),
    ]);

    const historyMap = new Map<string, Map<string, number>>();
    for (const h of history) {
      const key = merchantKey(h.description);
      if (!key || !h.accountId) continue;
      const k = `${h.amount.isPositive() ? 'IN' : 'OUT'}|${key}`;
      const m = historyMap.get(k) ?? new Map<string, number>();
      m.set(h.accountId, (m.get(h.accountId) ?? 0) + 1);
      historyMap.set(k, m);
    }
    const bal = (total: Prisma.Decimal, paid: Prisma.Decimal, c: string) =>
      Money.of(total.toString(), c).minus(Money.of(paid.toString(), c));
    const iso = (d: Date) => d.toISOString().slice(0, 10);

    return {
      rules,
      accountsByCode: new Map(accounts.map((a) => [a.code, a])),
      accountsById: new Map(accounts.map((a) => [a.id, a])),
      vatTaxCodeId: vat?.id ?? null,
      history: historyMap,
      invoices: invoices.map((i) => ({
        id: i.id,
        number: i.number ?? '',
        customer: i.customer.name,
        date: iso(i.issueDate),
        balance: bal(i.total, i.amountPaid, i.currency),
      })),
      bills: bills.map((b) => ({
        id: b.id,
        reference: b.reference,
        supplier: b.supplier.name,
        date: iso(b.billDate),
        balance: bal(b.total, b.amountPaid, b.currency),
      })),
    };
  }
}

/** "INV-000123" is mentioned as "INV-000123", "INV000123" or "000123". */
function numberMentioned(normalized: string, number: string): boolean {
  if (!number) return false;
  const n = normalizeDescription(number);
  const compact = n.replace(/ /g, '');
  const digits = number.match(/\d{3,}/)?.[0];
  return (
    normalized.includes(n) ||
    normalized.replace(/ /g, '').includes(compact) ||
    (digits ? containsWord(normalized, digits) : false)
  );
}

/** A distinctive word (4+ letters, not generic) of the party name appears in the narration. */
function nameMentioned(normalized: string, name: string): boolean {
  return normalizeDescription(name)
    .split(' ')
    .filter((w) => w.length >= 4 && !GENERIC_NAME_WORDS.has(w) && !/\d/.test(w))
    .some((w) => containsWord(normalized, w));
}
