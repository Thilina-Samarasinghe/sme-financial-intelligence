import {
  computeLine,
  type DocumentLineInput,
  type JournalLineInput,
  Money,
} from '@finsight/shared';
import type { AccountType, Prisma } from '@prisma/client';
import { AppError } from '../common/app-error';

type Tx = Prisma.TransactionClient;

export type DocumentSide = 'SALES' | 'PURCHASES';

/** Accounts that money moves through; never a valid line account on a document. */
const SETTLEMENT_SUBTYPES = new Set(['CASH', 'BANK', 'AR', 'AP']);

export interface ResolvedLine {
  lineNo: number;
  description: string;
  quantity: string;
  unitPrice: string;
  accountId: string;
  taxCodeId: string | null;
  taxRate: string;
  /** Where recoverable tax goes. Sales: output VAT account; purchases: input VAT account, or null = add to cost. */
  taxAccountId: string | null;
  subtotal: Money;
  taxAmount: Money;
  total: Money;
}

export interface ResolvedDocument {
  lines: ResolvedLine[];
  subtotal: Money;
  taxTotal: Money;
  total: Money;
}

/**
 * Validates line accounts and tax codes against the business, copies current
 * tax rates onto the lines, and computes every amount with the shared maths.
 */
export async function resolveLines(
  tx: Tx,
  businessId: string,
  currency: string,
  side: DocumentSide,
  lines: DocumentLineInput[],
): Promise<ResolvedDocument> {
  const accountIds = [...new Set(lines.map((l) => l.accountId))];
  const taxIds = [...new Set(lines.flatMap((l) => (l.taxCodeId ? [l.taxCodeId] : [])))];

  const [accounts, taxCodes] = await Promise.all([
    tx.account.findMany({ where: { businessId, id: { in: accountIds } } }),
    tx.taxCode.findMany({ where: { businessId, id: { in: taxIds } } }),
  ]);
  const accountById = new Map(accounts.map((a) => [a.id, a]));
  const taxById = new Map(taxCodes.map((t) => [t.id, t]));

  const allowed: AccountType[] = side === 'SALES' ? ['REVENUE'] : ['EXPENSE', 'ASSET'];
  const problems: Array<{ line: number; message: string }> = [];

  const resolved = lines.map((l, i): ResolvedLine => {
    const lineNo = i + 1;
    const account = accountById.get(l.accountId);
    if (!account) problems.push({ line: lineNo, message: 'account not found' });
    else if (!account.isActive)
      problems.push({ line: lineNo, message: `account ${account.code} is inactive` });
    else if (!allowed.includes(account.type) || SETTLEMENT_SUBTYPES.has(account.subtype ?? '')) {
      problems.push({
        line: lineNo,
        message: `account ${account.code} cannot be used on ${side === 'SALES' ? 'an invoice (use a revenue account)' : 'a bill (use an expense or asset account)'}`,
      });
    }

    const tax = l.taxCodeId ? taxById.get(l.taxCodeId) : undefined;
    if (l.taxCodeId && !tax) problems.push({ line: lineNo, message: 'tax code not found' });
    else if (tax && !tax.isActive)
      problems.push({ line: lineNo, message: `tax code ${tax.code} is inactive` });

    const taxRate = tax?.rate.toString() ?? '0';
    const amounts = computeLine(
      { quantity: l.quantity, unitPrice: l.unitPrice, taxRate },
      currency,
    );
    return {
      lineNo,
      description: l.description,
      quantity: l.quantity,
      unitPrice: l.unitPrice,
      accountId: l.accountId,
      taxCodeId: tax?.id ?? null,
      taxRate,
      taxAccountId: tax ? (side === 'SALES' ? tax.salesAccountId : tax.purchaseAccountId) : null,
      ...amounts,
    };
  });

  if (problems.length) {
    throw AppError.unprocessable('INVALID_LINES', 'One or more lines are invalid', {
      lines: problems,
    });
  }

  const subtotal = Money.sum(
    resolved.map((l) => l.subtotal),
    currency,
  );
  const taxTotal = Money.sum(
    resolved.map((l) => l.taxAmount),
    currency,
  );
  return { lines: resolved, subtotal, taxTotal, total: subtotal.plus(taxTotal) };
}

/**
 * Builds journal lines for a document, grouping amounts by account so a
 * 20-line invoice still produces a compact, readable entry.
 *
 *   SALES:     Dr counter (AR)            / Cr revenue per account, Cr output tax per tax account
 *   PURCHASES: Dr cost per account (+ non-recoverable tax), Dr input tax / Cr counter (AP or cash/bank)
 */
export function documentJournalLines(
  doc: ResolvedDocument,
  side: DocumentSide,
  counterAccountId: string,
  currency: string,
  memo: string,
): JournalLineInput[] {
  const byAccount = new Map<string, Money>();
  const add = (id: string, m: Money) => {
    if (m.isZero()) return;
    byAccount.set(id, (byAccount.get(id) ?? Money.zero(currency)).plus(m));
  };

  for (const l of doc.lines) {
    if (side === 'PURCHASES' && !l.taxAccountId) {
      add(l.accountId, l.total); // tax not recoverable: part of the cost
    } else {
      add(l.accountId, l.subtotal);
      if (l.taxAccountId) add(l.taxAccountId, l.taxAmount);
    }
  }

  const grouped = [...byAccount.entries()].map(([accountId, m]) => {
    const amount = m.toJSON().amount;
    return side === 'SALES'
      ? { accountId, credit: amount, description: memo }
      : { accountId, debit: amount, description: memo };
  });
  const counter = doc.total.toJSON().amount;
  const counterLine =
    side === 'SALES'
      ? { accountId: counterAccountId, debit: counter, description: memo }
      : { accountId: counterAccountId, credit: counter, description: memo };

  return side === 'SALES' ? [counterLine, ...grouped] : [...grouped, counterLine];
}

/** Line rows ready for createMany on invoice_lines / bill_lines. */
export function lineRows(businessId: string, doc: ResolvedDocument) {
  return doc.lines.map((l) => ({
    businessId,
    lineNo: l.lineNo,
    description: l.description,
    quantity: l.quantity,
    unitPrice: l.unitPrice,
    accountId: l.accountId,
    taxCodeId: l.taxCodeId,
    taxRate: l.taxRate,
    subtotal: l.subtotal.toStorageString(),
    taxAmount: l.taxAmount.toStorageString(),
    total: l.total.toStorageString(),
  }));
}

/** Cash/bank account check for payments and expenses. */
export async function assertSettlementAccount(
  tx: Tx,
  businessId: string,
  accountId: string,
  field: string,
) {
  const account = await tx.account.findFirst({ where: { id: accountId, businessId } });
  if (
    !account ||
    !account.isActive ||
    account.type !== 'ASSET' ||
    !['CASH', 'BANK'].includes(account.subtype ?? '')
  ) {
    throw AppError.unprocessable(
      'INVALID_ACCOUNT',
      `${field} must be an active cash or bank account`,
    );
  }
  return account;
}

/** Payment status from the amount paid so far. */
export function paymentStatus<T extends string>(
  paid: Money,
  total: Money,
  unpaid: T,
): T | 'PARTIALLY_PAID' | 'PAID' {
  if (paid.isZero()) return unpaid;
  return paid.equals(total) ? 'PAID' : 'PARTIALLY_PAID';
}
