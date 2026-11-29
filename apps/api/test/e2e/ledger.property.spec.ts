/**
 * Property-based test: for ANY sequence of balanced postings and reversals,
 *  1. the trial balance is balanced (sum of debits = sum of credits), and
 *  2. every account balance equals an independent in-memory model, to the cent.
 */
import { DEBIT_NORMAL, type AccountType } from '@finsight/shared';
import fc from 'fast-check';
import { BusinessesService } from '../../src/businesses/businesses.service';
import { LedgerQueryService } from '../../src/ledger/ledger-query.service';
import { PostingService } from '../../src/ledger/posting.service';
import { StatementsService } from '../../src/reports/statements.service';
import { createTestApp, registerUser, type TestApp } from '../helpers/app';

const cents = (c: bigint) => {
  const neg = c < 0n;
  const abs = neg ? -c : c;
  return `${neg ? '-' : ''}${abs / 100n}.${(abs % 100n).toString().padStart(2, '0')}`;
};

/** A balanced entry: debit amounts, then the same total split across credit lines. */
const entryArb = (accountCount: number) =>
  fc
    .record({
      debits: fc.array(
        fc.record({
          acc: fc.nat(accountCount - 1),
          amount: fc.bigInt({ min: 1n, max: 50_000_000_00n }),
        }),
        { minLength: 1, maxLength: 3 },
      ),
      creditAccs: fc.array(fc.nat(accountCount - 1), { minLength: 1, maxLength: 3 }),
      day: fc.integer({ min: 1, max: 28 }),
      reverse: fc.boolean(),
    })
    .map(({ debits, creditAccs, day, reverse }) => {
      const total = debits.reduce((s, d) => s + d.amount, 0n);
      const n = BigInt(creditAccs.length);
      const credits = creditAccs.map((acc, i) => ({
        acc,
        amount: total / n + (BigInt(i) < total % n ? 1n : 0n),
      }));
      return { debits, credits, date: `2026-08-${String(day).padStart(2, '0')}`, reverse };
    })
    .filter((e) => e.credits.every((c) => c.amount > 0n));

describe('ledger invariants (property-based)', () => {
  let t: TestApp;
  let posting: PostingService;
  let queries: LedgerQueryService;
  let businesses: BusinessesService;
  let statements: StatementsService;
  let userId: string;

  beforeAll(async () => {
    t = await createTestApp();
    posting = t.app.get(PostingService);
    queries = t.app.get(LedgerQueryService);
    businesses = t.app.get(BusinessesService);
    statements = t.app.get(StatementsService);
    userId = (await registerUser(t.http)).id;
  });
  afterAll(() => t.close());

  it('trial balance always balances and matches an independent model', async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(entryArb(8), { minLength: 1, maxLength: 12 }), async (entries) => {
        const biz = await businesses.create(userId, {
          name: 'Property Test',
          type: 'GENERAL',
          baseCurrency: 'LKR',
          fiscalYearStartMonth: 4,
          timezone: 'Asia/Colombo',
        });
        const accounts = await t.prisma.account.findMany({
          where: { businessId: biz.id },
          orderBy: { code: 'asc' },
          take: 8,
        });
        const actor = { userId, businessId: biz.id };
        const model = new Map<string, bigint>(); // accountId -> net debit (cents)
        const apply = (id: string, delta: bigint) => model.set(id, (model.get(id) ?? 0n) + delta);

        for (const e of entries) {
          const lines = [
            ...e.debits.map((d) => ({ accountId: accounts[d.acc]!.id, debit: cents(d.amount) })),
            ...e.credits.map((c) => ({ accountId: accounts[c.acc]!.id, credit: cents(c.amount) })),
          ];
          const posted = await posting.post(actor, { date: e.date, currency: 'LKR', lines });

          if (e.reverse) {
            await posting.reverse(actor, posted.id, { date: '2026-08-28' }, 'Asia/Colombo');
          } else {
            e.debits.forEach((d) => apply(accounts[d.acc]!.id, d.amount));
            e.credits.forEach((c) => apply(accounts[c.acc]!.id, -c.amount));
          }
        }

        // The balance sheet must balance on every date, before, during and after the postings.
        for (const asOf of ['2026-07-31', '2026-08-14', '2026-08-28', '2026-12-31']) {
          const bs = await statements.balanceSheet(biz.id, 'LKR', asOf, 4);
          expect(bs.balanced).toBe(true);
        }

        const tb = await queries.trialBalance(biz.id, 'LKR', '2026-12-31');
        expect(tb.balanced).toBe(true);
        expect(tb.totals.totalDebit).toBe(tb.totals.totalCredit);

        for (const row of tb.accounts) {
          const expectedNet = model.get(row.accountId) ?? 0n;
          const normalSign = DEBIT_NORMAL.has(row.type as AccountType) ? 1n : -1n;
          expect(row.balance).toBe(cents(expectedNet * normalSign));
        }
        // Accounts the model touched must all appear (net-zero accounts may too).
        for (const [id, net] of model) {
          if (net !== 0n) expect(tb.accounts.some((r) => r.accountId === id)).toBe(true);
        }
      }),
      { numRuns: 20 },
    );
  });
});
