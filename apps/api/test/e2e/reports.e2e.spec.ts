/**
 * Financial statements and dashboard, checked against a small business whose
 * numbers are worked out by hand (see the comments), then cross-checked:
 * balance sheet = trial balance, cash flow closing = cash on the balance sheet,
 * dashboard = statements = aging.
 */
import { Money } from '@finsight/shared';
import {
  createBusiness,
  createTestApp,
  entry,
  registerUser,
  type TestApp,
  type TestUser,
} from '../helpers/app';

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

describe('financial statements and dashboard (e2e)', () => {
  let t: TestApp;
  let owner: TestUser;
  let biz: Awaited<ReturnType<typeof createBusiness>>;
  let a: Record<string, string>;
  const url = (p: string) => `/api/v1/businesses/${biz.id}${p}`;
  const get = async (p: string) =>
    (await t.http.get(url(p)).set(owner.auth).expect(200)).body as Json;
  const post = async (p: string, body: object = {}, status = 201) =>
    (await t.http.post(url(p)).set(owner.auth).send(body).expect(status)).body as Json;
  const lineAmount = (section: Json, code: string) =>
    (section.lines as Json[]).find((l) => l.code === code)?.amount;

  beforeAll(async () => {
    t = await createTestApp();
    owner = await registerUser(t.http);
    biz = await createBusiness(t.http, owner, { name: 'Statement Test Traders', type: 'RETAIL' });
    a = biz.accounts;
    const tax = Object.fromEntries(
      ((await get('/tax-codes')) as unknown as Json[]).map((c) => [c.code, c.id]),
    );
    const customer = await post('/customers', { name: 'Hill Hotel', paymentTermsDays: 30 });
    const supplier = await post('/suppliers', { name: 'Ceylon Wholesale', paymentTermsDays: 30 });

    // ---- Fiscal year 2025/26 (ends 31 March 2026): net income 70,000 ----
    await post(
      '/journal-entries',
      entry(
        '2026-02-01',
        [
          [a['1100']!, '1000000.00', '0'],
          [a['3000']!, '0', '1000000.00'],
        ],
        'Capital',
      ),
    );
    await post(
      '/journal-entries',
      entry(
        '2026-02-15',
        [
          [a['1000']!, '200000.00', '0'],
          [a['4000']!, '0', '200000.00'],
        ],
        'Cash sales',
      ),
    );
    await post('/expenses', {
      date: '2026-03-10',
      description: 'March rent',
      total: '50000.00',
      accountId: a['6100'],
      paidFromAccountId: a['1100'],
      method: 'BANK_TRANSFER',
    });
    await post('/expenses', {
      date: '2026-03-20',
      description: 'Stock',
      total: '80000.00',
      accountId: a['5000'],
      paidFromAccountId: a['1100'],
      method: 'BANK_TRANSFER',
      taxCodeId: tax.ZERO,
    });

    // ---- April 2026 (new fiscal year) ----
    const inv = await post('/invoices', {
      customerId: customer.id,
      issueDate: '2026-04-05',
      lines: [
        {
          description: 'Wholesale goods',
          quantity: '1',
          unitPrice: '100000.00',
          accountId: a['4000'],
          taxCodeId: tax.VAT18,
        },
      ],
    });
    await post(`/invoices/${inv.id}/issue`, {}, 200); // Dr AR 118,000 / Cr Sales 100,000, VAT 18,000
    await post('/payments', {
      direction: 'RECEIVED',
      date: '2026-04-20',
      amount: '50000.00',
      accountId: a['1100'],
      method: 'BANK_TRANSFER',
      customerId: customer.id,
      allocations: [{ invoiceId: inv.id, amount: '50000.00' }],
    });
    await post(
      '/journal-entries',
      entry(
        '2026-04-10',
        [
          [a['1100']!, '500000.00', '0'],
          [a['2500']!, '0', '500000.00'],
        ],
        'Bank loan',
      ),
    );
    await post(
      '/journal-entries',
      entry(
        '2026-04-12',
        [
          [a['1700']!, '300000.00', '0'],
          [a['1100']!, '0', '300000.00'],
        ],
        'Display fridges',
      ),
    );
    const bill = await post('/bills', {
      supplierId: supplier.id,
      reference: 'CW-77',
      billDate: '2026-04-25',
      lines: [
        {
          description: 'Stock on credit',
          quantity: '1',
          unitPrice: '50000.00',
          accountId: a['5000'],
          taxCodeId: tax.VAT18,
        },
      ],
    });
    await post(`/bills/${bill.id}/approve`, {}, 200); // Dr COGS 50,000, Input VAT 9,000 / Cr AP 59,000
    await post(
      '/journal-entries',
      entry(
        '2026-04-28',
        [
          [a['6000']!, '100000.00', '0'],
          [a['1100']!, '0', '92000.00'],
          [a['2200']!, '0', '8000.00'],
        ],
        'Salaries',
      ),
    );

    // ---- May: a cash-to-bank deposit only (must not appear in cash flow categories) ----
    await post(
      '/journal-entries',
      entry(
        '2026-05-03',
        [
          [a['1100']!, '150000.00', '0'],
          [a['1000']!, '0', '150000.00'],
        ],
        'Deposit',
      ),
    );
  });
  afterAll(() => t.close());

  describe('profit and loss', () => {
    it('reports April exactly, with margins', async () => {
      const pl = await get('/reports/profit-and-loss?from=2026-04-01&to=2026-04-30');
      expect(pl).toMatchObject({
        revenue: { total: '100000.00' },
        costOfSales: { total: '50000.00' },
        grossProfit: '50000.00',
        operatingExpenses: { total: '100000.00' },
        operatingProfit: '-50000.00',
        netProfit: '-50000.00',
        grossMarginPct: '50.0',
        netMarginPct: '-50.0',
        comparison: null,
      });
      expect(lineAmount(pl.operatingExpenses, '6000')).toBe('100000.00');
    });

    it('compares with the previous period of equal length', async () => {
      const pl = await get('/reports/profit-and-loss?from=2026-04-01&to=2026-04-30&compare=true');
      // 30 days back: 2 March - 31 March holds the rent (50,000) and stock (80,000), no sales.
      expect(pl.comparison).toEqual({
        from: '2026-03-02',
        to: '2026-03-31',
        revenue: '0.00',
        grossProfit: '-80000.00',
        netProfit: '-130000.00',
      });
    });

    it('rejects an inverted period', async () => {
      await t.http
        .get(url('/reports/profit-and-loss?from=2026-05-01&to=2026-04-01'))
        .set(owner.auth)
        .expect(400);
    });
  });

  describe('balance sheet', () => {
    it('balances and splits earnings at the fiscal year start (April)', async () => {
      const bs = await get('/reports/balance-sheet?asOf=2026-04-30');
      expect(bs).toMatchObject({
        fiscalYearStart: '2026-04-01',
        totalAssets: '1605000.00',
        totalLiabilities: '585000.00',
        totalEquity: '1020000.00',
        totalLiabilitiesAndEquity: '1605000.00',
        balanced: true,
      });
      expect(lineAmount(bs.currentAssets, '1100')).toBe('1028000.00');
      expect(lineAmount(bs.currentAssets, '1200')).toBe('68000.00');
      expect(lineAmount(bs.currentAssets, '1500')).toBe('9000.00');
      expect(lineAmount(bs.nonCurrentAssets, '1700')).toBe('300000.00');
      expect(lineAmount(bs.nonCurrentLiabilities, '2500')).toBe('500000.00');
      const earnings = (bs.equity.lines as Json[])
        .filter((l) => l.subtype === 'EARNINGS')
        .map((l) => l.amount);
      expect(earnings).toEqual(['70000.00', '-50000.00']); // prior years, current year
    });

    it('balances on every date, including across the fiscal year boundary', async () => {
      for (const asOf of [
        '2026-01-31',
        '2026-02-01',
        '2026-03-31',
        '2026-04-01',
        '2026-04-11',
        '2026-05-31',
        '2027-03-31',
        '2027-04-01',
      ]) {
        const bs = await get(`/reports/balance-sheet?asOf=${asOf}`);
        expect({ asOf, balanced: bs.balanced }).toEqual({ asOf, balanced: true });
      }
      // In the next fiscal year, all of it becomes prior-year earnings.
      const next = await get('/reports/balance-sheet?asOf=2027-04-01');
      const earnings = (next.equity.lines as Json[])
        .filter((l) => l.subtype === 'EARNINGS')
        .map((l) => l.amount);
      expect(earnings).toEqual(['20000.00', '0.00']);
    });

    it('matches the trial balance account by account', async () => {
      const [bs, tb] = await Promise.all([
        get('/reports/balance-sheet?asOf=2026-04-30'),
        get('/reports/trial-balance?asOf=2026-04-30'),
      ]);
      const bsLines = [
        ...bs.currentAssets.lines,
        ...bs.nonCurrentAssets.lines,
        ...bs.currentLiabilities.lines,
        ...bs.nonCurrentLiabilities.lines,
      ] as Json[];
      for (const l of bsLines) {
        const row = (tb.accounts as Json[]).find((r) => r.code === l.code)!;
        expect({ code: l.code, amount: l.amount }).toEqual({ code: l.code, amount: row.balance });
      }
    });
  });

  describe('cash flow', () => {
    it('classifies April cash by activity and reconciles opening to closing', async () => {
      const cf = await get('/reports/cash-flow?from=2026-04-01&to=2026-04-30');
      expect(cf).toMatchObject({
        method: 'direct',
        openingCash: '1070000.00',
        netChange: '158000.00',
        closingCash: '1228000.00',
        reconciled: true,
        operating: { total: '-42000.00' }, // +50,000 collected, -100,000 salaries, +8,000 EPF withheld
        investing: { total: '-300000.00' },
        financing: { total: '500000.00' },
      });
      expect((cf.operating.lines as Json[]).find((l) => l.code === '1200')).toMatchObject({
        name: 'Collections from customers',
        amount: '50000.00',
      });
      expect((cf.operating.lines as Json[]).find((l) => l.code === '6000')).toMatchObject({
        name: 'Paid: Salaries and Wages',
        amount: '-100000.00',
      });
    });

    it('ignores transfers between cash accounts', async () => {
      const cf = await get('/reports/cash-flow?from=2026-05-01&to=2026-05-31');
      expect(cf).toMatchObject({
        netChange: '0.00',
        reconciled: true,
        operating: { lines: [] },
        investing: { lines: [] },
        financing: { lines: [] },
      });
    });

    it('closing cash equals cash and bank on the balance sheet', async () => {
      const [cf, bs] = await Promise.all([
        get('/reports/cash-flow?from=2026-02-01&to=2026-04-30'),
        get('/reports/balance-sheet?asOf=2026-04-30'),
      ]);
      const cash = Money.sum(
        (bs.currentAssets.lines as Json[])
          .filter((l) => ['CASH', 'BANK'].includes(l.subtype))
          .map((l) => Money.of(l.amount)),
      );
      expect(cf.closingCash).toBe(cash.toJSON().amount);
      expect(cf.reconciled).toBe(true);
    });
  });

  describe('dashboard', () => {
    it('defaults to the latest month with trading activity, ignoring balance-only entries', async () => {
      // May holds only a cash-to-bank deposit: April is the latest month with revenue or expenses.
      const d = await get('/dashboard');
      expect(d).toMatchObject({ month: '2026-04', latestActivityMonth: '2026-04' });
    });

    it('shows April KPIs that match the statements and aging', async () => {
      const [d, pl, ar, ap] = await Promise.all([
        get('/dashboard?month=2026-04'),
        get('/reports/profit-and-loss?from=2026-04-01&to=2026-04-30'),
        get('/reports/ar-aging?asOf=2026-04-30'),
        get('/reports/ap-aging?asOf=2026-04-30'),
      ]);
      expect(d.kpis.revenue).toEqual({
        value: pl.revenue.total,
        previous: '0.00',
        changePct: null,
      });
      expect(d.kpis.netProfit.value).toBe(pl.netProfit);
      expect(d.kpis.expenses).toEqual({
        value: '150000.00',
        previous: '130000.00',
        changePct: '15.4',
      });
      expect(d.kpis.grossMarginPct.value).toBe('50.0');
      expect(d.position).toMatchObject({
        asOf: '2026-04-30',
        cash: '1228000.00',
        receivables: ar.totals.total,
        receivablesOverdue: '0.00', // the invoice is due on 5 May
        payables: ap.totals.total,
        payablesDueNext30Days: '59000.00',
        dso: '20.4', // 68,000 / 300,000 revenue in the last 90 days x 90
      });
      expect(d.topExpenses.map((l: Json) => [l.code, l.amount])).toEqual([
        ['6000', '100000.00'],
        ['5000', '50000.00'],
      ]);
      expect(d.upcomingBills).toEqual([
        expect.objectContaining({
          supplier: 'Ceylon Wholesale',
          balance: '59000.00',
          dueDate: '2026-05-25',
        }),
      ]);
    });

    it('builds a 12-month trend whose totals match the P&L and the balance sheet', async () => {
      const d = await get('/dashboard?month=2026-04');
      expect(d.monthly).toHaveLength(12);
      expect(d.monthly[0].month).toBe('2025-05');
      expect(d.monthly[11]).toEqual({
        month: '2026-04',
        revenue: '100000.00',
        expenses: '150000.00',
        netProfit: '-50000.00',
        cashEnd: '1228000.00',
      });

      const pl = await get('/reports/profit-and-loss?from=2025-05-01&to=2026-04-30');
      const sum = (k: string) =>
        Money.sum((d.monthly as Json[]).map((m) => Money.of(m[k]))).toJSON().amount;
      expect(sum('revenue')).toBe(pl.revenue.total);
      expect(sum('netProfit')).toBe(pl.netProfit);
    });

    it('shows overdue invoices once they are past due', async () => {
      const d = await get('/dashboard?month=2026-06');
      expect(d.position.receivablesOverdue).toBe('68000.00');
      // As of 30 June; the invoice was due on 5 May.
      expect(d.overdueInvoices[0]).toMatchObject({
        customer: 'Hill Hotel',
        balance: '68000.00',
        daysOverdue: 56,
      });
    });
  });
});
