/**
 * Phase 4 done-criterion: a 3-month bank statement imports with one review pass.
 */
import { APRIL, JUNE, MAY, OPENING_BALANCE, statementCsv } from '../fixtures/bank-statement';
import {
  createBusiness,
  createTestApp,
  entry,
  registerUser,
  type TestApp,
  type TestUser,
} from '../helpers/app';

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

describe('bank statement import (e2e)', () => {
  let t: TestApp;
  let owner: TestUser;
  let biz: Awaited<ReturnType<typeof createBusiness>>;
  let a: Record<string, string>;
  let imp: Json;
  let rows: Json[];
  const statement = statementCsv([...APRIL, ...MAY, ...JUNE]);
  const url = (p: string) => `/api/v1/businesses/${biz.id}${p}`;
  const get = async (p: string, user = owner) =>
    (await t.http.get(url(p)).set(user.auth).expect(200)).body;
  const post = async (p: string, body: object = {}, status = 201) =>
    (await t.http.post(url(p)).set(owner.auth).send(body).expect(status)).body as Json;
  const upload = (csv: string, name: string, user = owner) =>
    t.http
      .post(url('/bank-imports'))
      .set(user.auth)
      .field('bankAccountId', a['1100']!)
      .attach('file', Buffer.from(csv, 'utf8'), name);
  const row = (desc: string, nth = 0) => rows.filter((r) => r.description === desc)[nth]!;
  const refresh = async () => {
    rows = await get(`/bank-imports/${imp.id}/rows`);
  };

  beforeAll(async () => {
    t = await createTestApp();
    owner = await registerUser(t.http);
    biz = await createBusiness(t.http, owner, { name: 'Lanka Brew Cafe', type: 'RESTAURANT' });
    a = biz.accounts;

    // Ledger before the import: opening bank balance, rent already entered by hand, an open invoice
    // to each of two customers and an open supplier bill.
    await post(
      '/journal-entries',
      entry(
        '2026-03-31',
        [
          [a['1100']!, OPENING_BALANCE, '0'],
          [a['3000']!, '0', OPENING_BALANCE],
        ],
        'Opening',
      ),
    );
    await post('/expenses', {
      date: '2026-04-01',
      description: 'April shop rent',
      total: '165000.00',
      accountId: a['6100'],
      paidFromAccountId: a['1100'],
      method: 'BANK_TRANSFER',
    });
    for (const [name, total] of [
      ['Lotus Hotels Group', '85000.00'],
      ['Colombo Events & Co', '120000.00'],
    ] as const) {
      const c = await post('/customers', { name });
      const d = await post('/invoices', {
        customerId: c.id,
        issueDate: '2026-04-01',
        lines: [{ description: 'Catering', quantity: '1', unitPrice: total, accountId: a['4100'] }],
      });
      await post(`/invoices/${d.id}/issue`, {}, 200);
    }
    const s = await post('/suppliers', { name: 'Lanka Fresh Produce Suppliers' });
    const bill = await post('/bills', {
      supplierId: s.id,
      reference: 'LFP-0425',
      billDate: '2026-04-01',
      lines: [
        { description: 'Vegetables', quantity: '1', unitPrice: '45000.00', accountId: a['5010'] },
      ],
    });
    await post(`/bills/${bill.id}/approve`, {}, 200);
  });
  afterAll(() => t.close());

  describe('upload', () => {
    it('detects the bank layout and stages every transaction', async () => {
      const res = await upload(statement.csv, 'combank-apr-jun-2026.csv').expect(201);
      imp = res.body;
      expect(imp).toMatchObject({
        status: 'STAGED',
        rowCount: 44,
        mapping: {
          headerRow: 2,
          dateColumn: 0,
          descriptionColumns: [2],
          debitColumn: 4,
          creditColumn: 5,
          balanceColumn: 6,
          dateFormat: 'DD/MM/YYYY',
        },
        period: { from: '2026-04-02', to: '2026-06-30' },
        report: { rows: 44, ignored: 1, errors: [] },
      });
      await refresh();
    });

    it('refuses the same file twice', async () => {
      const res = await upload(statement.csv, 'again.csv').expect(409);
      expect(res.body.error).toMatchObject({
        code: 'DUPLICATE_IMPORT',
        details: { importId: imp.id },
      });
    });

    it('flags the rent that was already entered by hand', () => {
      const rent = row('SLIPS TRF SHOP RENT APRIL');
      expect(rent.status).toBe('DUPLICATE');
      expect(rent.duplicate.reason).toMatch(/Already recorded on 2026-04-01/);
    });

    it('flags a same-day repeat for review instead of silently excluding it', () => {
      const [first, second] = rows.filter((r) => r.description === 'PICKME TRIP 90001');
      expect(first!.status).toBe('READY');
      expect(second).toMatchObject({
        status: 'PENDING',
        duplicate: { reason: expect.stringMatching(/more than once/) },
      });
    });
  });

  describe('suggestions', () => {
    it.each([
      ['CEB BILL PMT 0412345678', '6200', 'KEYWORD'],
      ['DIALOG FIBRE 0112345678', '6220', 'KEYWORD'],
      ['NWSDB WATER BILL 1234', '6210', 'KEYWORD'],
      ['KEELLS SUPER NUGEGODA POS PURCHASE', '5010', 'KEYWORD'],
      ['PICKME TRIP 88231', '6300', 'KEYWORD'],
      ['SALARY TRANSFER BATCH APR', '6000', 'KEYWORD'],
      ['SMS ALERT CHARGE', '6600', 'KEYWORD'],
      ['POS SETTLEMENT VISA/MC 00451', '4000', 'KEYWORD'],
      ['CDM CASH DEPOSIT KANDY', '1000', 'KEYWORD'],
      ['SLIPS TRF SHOP RENT MAY', '6100', 'KEYWORD'],
    ])('%s -> %s', (desc, code, source) => {
      const r = row(desc);
      expect(r.status).toBe('READY');
      expect(r.decision.label).toMatch(new RegExp(`^${code} `));
      expect(r.suggestion.source).toBe(source);
    });

    it('matches customer receipts and supplier payments to open documents', () => {
      expect(row('CEFT CR LOTUS HOTELS INV-000001')).toMatchObject({
        status: 'READY',
        decision: { type: 'INVOICE' },
        suggestion: { confidence: 0.97 },
      });
      expect(row('SLIPS CR COLOMBO EVENTS')).toMatchObject({
        status: 'READY',
        decision: { type: 'INVOICE' },
        suggestion: { confidence: 0.85 },
      });
      expect(row('CEFT DR LANKA FRESH LFP-0425')).toMatchObject({
        status: 'READY',
        decision: { type: 'BILL' },
      });
    });

    it('classifies most rows automatically (one review pass)', () => {
      const considered = rows.filter((r) => r.status !== 'DUPLICATE');
      const auto = considered.filter((r) => r.status === 'READY').length;
      expect(auto / considered.length).toBeGreaterThanOrEqual(0.85);
      const pending = rows
        .filter((r) => r.status === 'PENDING')
        .map((r) => r.description)
        .sort();
      expect(pending).toEqual([
        'ABC MARKETING SOLUTIONS',
        'ABC MARKETING SOLUTIONS',
        'ABC MARKETING SOLUTIONS',
        'PICKME TRIP 90001',
        'TRF TO K PERERA',
      ]);
    });
  });

  describe('review pass and commit', () => {
    it('one "remember" decision classifies every row from that payee', async () => {
      const res = await t.http
        .patch(url(`/bank-imports/${imp.id}/rows/${row('ABC MARKETING SOLUTIONS').id}`))
        .set(owner.auth)
        .send({ decision: { type: 'ACCOUNT', accountId: a['6500'] }, remember: true })
        .expect(200);
      expect(res.body).toMatchObject({ status: 'READY', alsoApplied: 2 });
      const rules = await get('/classification-rules');
      expect(rules).toEqual([
        expect.objectContaining({
          pattern: 'ABC MARKETING',
          direction: 'OUT',
          accountId: a['6500'],
        }),
      ]);
    });

    it('validates decisions', async () => {
      const r = row('TRF TO K PERERA');
      const ar = await t.http
        .patch(url(`/bank-imports/${imp.id}/rows/${r.id}`))
        .set(owner.auth)
        .send({ decision: { type: 'ACCOUNT', accountId: a['1200'] } })
        .expect(422);
      expect(ar.body.error.code).toBe('USE_DOCUMENT_MATCH');
      const self = await t.http
        .patch(url(`/bank-imports/${imp.id}/rows/${r.id}`))
        .set(owner.auth)
        .send({ decision: { type: 'ACCOUNT', accountId: a['1100'] } })
        .expect(422);
      expect(self.body.error.code).toBe('INVALID_ACCOUNT');
      const dir = await t.http
        .patch(url(`/bank-imports/${imp.id}/rows/${r.id}`))
        .set(owner.auth)
        .send({
          decision: {
            type: 'INVOICE',
            invoiceId: row('CEFT CR LOTUS HOTELS INV-000001').decision.invoiceId,
          },
        })
        .expect(422);
      expect(dir.body.error.code).toBe('DIRECTION_MISMATCH');
    });

    it('finishes the review and commits everything in one go', async () => {
      await t.http
        .patch(url(`/bank-imports/${imp.id}/rows/${row('TRF TO K PERERA').id}`))
        .set(owner.auth)
        .send({ decision: { type: 'ACCOUNT', accountId: a['3100'] } })
        .expect(200);
      await t.http
        .patch(url(`/bank-imports/${imp.id}/rows/${row('PICKME TRIP 90001', 1).id}`))
        .set(owner.auth)
        .send({ decision: { type: 'ACCOUNT', accountId: a['6300'] } })
        .expect(200);

      const res = await post(`/bank-imports/${imp.id}/commit`, {}, 200);
      expect(res).toMatchObject({
        posted: 43,
        failed: [],
        remaining: 0,
        completed: true,
        import: { status: 'COMPLETED', counts: { POSTED: 43, DUPLICATE: 1 } },
      });
    });

    it('the ledger bank balance now equals the statement closing balance', async () => {
      const tb = await get('/reports/trial-balance?asOf=2026-06-30');
      const bank = (tb.accounts as Json[]).find((r) => r.code === '1100');
      expect(bank!.balance).toBe(statement.closing);
      expect(tb.balanced).toBe(true);
    });

    it('settled the invoices and the bill through payments, and recorded expenses', async () => {
      const invoices = (await get('/invoices')).items as Json[];
      expect(invoices.map((i) => i.status).sort()).toEqual(['PAID', 'PAID']);
      const bills = (await get('/bills')).items as Json[];
      expect(bills[0]!.status).toBe('PAID');
      const expenses = (await get('/expenses?limit=200')).items as Json[];
      // 1 hand-entered rent + 27 bank rows to expense accounts (April 8, May 9, June 10).
      // Drawings, cash deposits and card settlements are journal entries; receipts/bill are payments.
      expect(expenses).toHaveLength(28);
      expect((await get('/reports/ar-aging?asOf=2026-06-30')).ledger.reconciled).toBe(true);
    });

    it('posted rows are immutable, and the import can no longer change', async () => {
      await t.http
        .patch(url(`/bank-imports/${imp.id}/rows/${row('CEB BILL PMT 0412345678').id}`))
        .set(owner.auth)
        .send({ decision: { type: 'SKIP' } })
        .expect(409);
      await t.http
        .delete(url(`/bank-imports/${imp.id}`))
        .set(owner.auth)
        .expect(409);
      const r = row('CEB BILL PMT 0412345678');
      await expect(
        t.prisma.bankImportRow.update({ where: { id: r.id }, data: { description: 'tampered' } }),
      ).rejects.toThrow(/LG008|immutable/);
    });
  });

  describe('the next statement', () => {
    it('learns from the first import and skips rows already imported', async () => {
      const next = statementCsv(
        [
          ['30/06/2026', 'POS SETTLEMENT VISA/MC 00459', '', '182700.00'], // overlaps the June statement
          ['14/07/2026', 'ABC MARKETING SOLUTIONS', '35000.00', ''],
          ['29/07/2026', 'TRF TO K PERERA', '50000.00', ''],
        ],
        statement.closing,
        'Statement period 30/06/2026 - 31/07/2026',
      );
      const res = await upload(next.csv, 'combank-jul-2026.csv').expect(201);
      const r2: Json[] = await get(`/bank-imports/${res.body.id}/rows`);
      const by = (d: string) => r2.find((r) => r.description === d)!;
      expect(by('POS SETTLEMENT VISA/MC 00459')).toMatchObject({
        status: 'DUPLICATE',
        duplicate: {
          reason: expect.stringMatching(/Already imported from combank-apr-jun-2026.csv/),
        },
      });
      expect(by('ABC MARKETING SOLUTIONS')).toMatchObject({
        status: 'READY',
        suggestion: { source: 'RULE', confidence: 0.95 },
      });
      expect(by('TRF TO K PERERA')).toMatchObject({
        status: 'READY',
        suggestion: { source: 'HISTORY' },
        decision: { label: expect.stringMatching(/^3100 /) },
      });

      // A staged import with nothing posted can be discarded.
      await t.http
        .delete(url(`/bank-imports/${res.body.id}`))
        .set(owner.auth)
        .expect(204);
    });

    it('asks for a mapping when columns cannot be detected, and accepts one', async () => {
      const csv = 'When,What,How much\n2026-07-01,DIALOG FIBRE,-9990.00\n';
      const res = await upload(csv, 'odd.csv').expect(201);
      expect(res.body).toMatchObject({
        status: 'NEEDS_MAPPING',
        report: { problems: [expect.stringMatching(/header/)] },
      });
      expect(res.body.preview[1]).toEqual(['2026-07-01', 'DIALOG FIBRE', '-9990.00']);

      const mapped = await t.http
        .put(url(`/bank-imports/${res.body.id}/mapping`))
        .set(owner.auth)
        .send({
          headerRow: 0,
          dateColumn: 0,
          descriptionColumns: [1],
          amountColumn: 2,
          dateFormat: 'YYYY-MM-DD',
        })
        .expect(200);
      expect(mapped.body).toMatchObject({ status: 'STAGED', rowCount: 1, counts: { READY: 1 } });
    });

    it('rejects non-CSV uploads and enforces permissions', async () => {
      const bin = await t.http
        .post(url('/bank-imports'))
        .set(owner.auth)
        .field('bankAccountId', a['1100']!)
        .attach('file', Buffer.from([0, 1, 2, 0]), 'x.csv')
        .expect(422);
      expect(bin.body.error.code).toBe('NOT_CSV');
      const wrongAccount = await t.http
        .post(url('/bank-imports'))
        .set(owner.auth)
        .field('bankAccountId', a['6100']!)
        .attach('file', Buffer.from('a,b'), 'x.csv')
        .expect(422);
      expect(wrongAccount.body.error.code).toBe('INVALID_ACCOUNT');

      const staff = await registerUser(t.http, 'Staff');
      await t.http
        .post(url('/members'))
        .set(owner.auth)
        .send({ email: staff.email, role: 'STAFF' })
        .expect(201);
      await get('/bank-imports', staff);
      await upload('Date,Narration,Amount\n2026-07-02,X Y,-1\n', 'staff.csv', staff).expect(403);
    });
  });
});
