import { randomUUID } from 'node:crypto';
import {
  createBusiness,
  createTestApp,
  entry,
  registerUser,
  type TestApp,
  type TestUser,
} from '../helpers/app';

describe('ledger (e2e)', () => {
  let t: TestApp;
  let owner: TestUser;
  let biz: Awaited<ReturnType<typeof createBusiness>>;
  let a: Record<string, string>;
  const url = (path = '') => `/api/v1/businesses/${biz.id}${path}`;
  const post = (body: object, key?: string) => {
    const req = t.http.post(url('/journal-entries')).set(owner.auth);
    return key ? req.set('Idempotency-Key', key).send(body) : req.send(body);
  };
  const trialBalance = async (asOf?: string) =>
    (
      await t.http
        .get(url(`/reports/trial-balance${asOf ? `?asOf=${asOf}` : ''}`))
        .set(owner.auth)
        .expect(200)
    ).body;

  beforeAll(async () => {
    t = await createTestApp();
    owner = await registerUser(t.http);
    biz = await createBusiness(t.http, owner, { name: 'Colombo Retail', type: 'RETAIL' });
    a = biz.accounts;
  });
  afterAll(() => t.close());

  describe('posting', () => {
    it('posts an opening balance and a VAT sale with exact decimal totals', async () => {
      await post(
        entry(
          '2026-04-01',
          [
            [a['1100']!, '500000.00', '0'],
            [a['3900']!, '0', '500000.00'],
          ],
          'Opening balance',
        ),
      ).expect(201);

      const sale = await post(
        entry(
          '2026-04-15',
          [
            [a['1200']!, '118000.00', '0'],
            [a['4000']!, '0', '100000.00'],
            [a['2100']!, '0', '18000.00'],
          ],
          'INV-0001',
        ),
      ).expect(201);

      expect(sale.body).toMatchObject({
        status: 'POSTED',
        currency: 'LKR',
        date: '2026-04-15',
        sourceType: 'MANUAL',
        totals: { debit: '118000.00', credit: '118000.00' },
      });
      expect(
        sale.body.lines.map((l: { accountCode: string; debit: string; credit: string }) => [
          l.accountCode,
          l.debit,
          l.credit,
        ]),
      ).toEqual([
        ['1200', '118000.00', '0.00'],
        ['4000', '0.00', '100000.00'],
        ['2100', '0.00', '18000.00'],
      ]);
    });

    it('handles amounts that break floating point (0.1 + 0.2)', async () => {
      await post(
        entry('2026-04-16', [
          [a['6700']!, '0.10', '0'],
          [a['6700']!, '0.20', '0'],
          [a['1000']!, '0', '0.30'],
        ]),
      ).expect(201);
    });

    it('rejects a single-line entry at validation (400)', async () => {
      const res = await post(entry('2026-04-20', [[a['1100']!, '100.00', '0']])).expect(400);
      expect(res.body.error.code).toBe('VALIDATION_FAILED');
    });

    it('rejects an unbalanced entry with the totals in the error', async () => {
      const res = await post(
        entry('2026-04-20', [
          [a['1100']!, '1500.00', '0'],
          [a['4000']!, '0', '1499.99'],
        ]),
      ).expect(422);
      expect(res.body.error).toMatchObject({
        code: 'UNBALANCED_ENTRY',
        details: { debit: '1500.00', credit: '1499.99', difference: '0.01' },
      });
    });

    it('rejects sub-cent amounts, foreign currencies and inactive accounts', async () => {
      const precision = await post(
        entry('2026-04-20', [
          [a['1100']!, '10.005', '0'],
          [a['4000']!, '0', '10.005'],
        ]),
      ).expect(422);
      expect(precision.body.error.code).toBe('INVALID_PRECISION');

      const usd = await post({
        ...entry('2026-04-20', [
          [a['1100']!, '10', '0'],
          [a['4000']!, '0', '10'],
        ]),
        currency: 'USD',
      }).expect(422);
      expect(usd.body.error.code).toBe('CURRENCY_MISMATCH');

      await t.http
        .patch(url(`/accounts/${a['1010']}`))
        .set(owner.auth)
        .send({ isActive: false })
        .expect(200);
      const inactive = await post(
        entry('2026-04-20', [
          [a['1010']!, '10', '0'],
          [a['4000']!, '0', '10'],
        ]),
      ).expect(422);
      expect(inactive.body.error).toMatchObject({
        code: 'INACTIVE_ACCOUNT',
        details: { accountCodes: ['1010'] },
      });
    });

    it('refuses to deactivate a system account', async () => {
      const res = await t.http
        .patch(url(`/accounts/${a['1100']}`))
        .set(owner.auth)
        .send({ isActive: false })
        .expect(422);
      expect(res.body.error.code).toBe('SYSTEM_ACCOUNT');
    });

    it('rejects a duplicate account code', async () => {
      const res = await t.http
        .post(url('/accounts'))
        .set(owner.auth)
        .send({ code: '1100', name: 'Another bank', type: 'ASSET' })
        .expect(409);
      expect(res.body.error.code).toBe('ACCOUNT_CODE_TAKEN');
    });
  });

  describe('trial balance', () => {
    it('balances and shows each account on its normal side', async () => {
      const tb = await trialBalance('2026-04-30');
      expect(tb.balanced).toBe(true);
      expect(tb.totals.debitBalance).toBe(tb.totals.creditBalance);

      const byCode = Object.fromEntries(tb.accounts.map((r: { code: string }) => [r.code, r]));
      expect(byCode['1100']).toMatchObject({
        debitBalance: '500000.00',
        balance: '500000.00',
        normalBalance: 'DEBIT',
      });
      expect(byCode['4000']).toMatchObject({
        creditBalance: '100000.00',
        balance: '100000.00',
        normalBalance: 'CREDIT',
      });
      expect(byCode['2100']).toMatchObject({ creditBalance: '18000.00' });
      expect(byCode['1000']).toMatchObject({ creditBalance: '0.30', balance: '-0.30' });
    });

    it('respects the as-of date', async () => {
      const tb = await trialBalance('2026-04-01');
      expect(tb.accounts.map((r: { code: string }) => r.code).sort()).toEqual(['1100', '3900']);
    });
  });

  describe('reversal', () => {
    let original: { id: string };

    beforeAll(async () => {
      original = (
        await post(
          entry(
            '2026-05-02',
            [
              [a['6100']!, '85000.00', '0'],
              [a['1100']!, '0', '85000.00'],
            ],
            'May rent',
          ),
        )
      ).body;
    });

    it('posts a mirror entry and leaves the original untouched', async () => {
      const before = await trialBalance('2026-05-31');
      const res = await t.http
        .post(url(`/journal-entries/${original.id}/reverse`))
        .set(owner.auth)
        .send({ date: '2026-05-03' })
        .expect(201);

      expect(res.body).toMatchObject({
        sourceType: 'REVERSAL',
        sourceId: original.id,
        reversesEntryId: original.id,
        date: '2026-05-03',
      });
      expect(res.body.memo).toMatch(/Reversal of 2026-05-02 entry: May rent/);
      expect(
        res.body.lines.map((l: { accountCode: string; debit: string; credit: string }) => [
          l.accountCode,
          l.debit,
          l.credit,
        ]),
      ).toEqual([
        ['6100', '0.00', '85000.00'],
        ['1100', '85000.00', '0.00'],
      ]);

      const orig = await t.http
        .get(url(`/journal-entries/${original.id}`))
        .set(owner.auth)
        .expect(200);
      expect(orig.body).toMatchObject({ status: 'POSTED', reversedByEntryId: res.body.id });

      const after = await trialBalance('2026-05-31');
      const rent = after.accounts.find((r: { code: string }) => r.code === '6100');
      expect(rent.balance).toBe('0.00');
      expect(after.balanced).toBe(true);
      expect(before.balanced).toBe(true);
    });

    it('cannot reverse the same entry twice', async () => {
      const res = await t.http
        .post(url(`/journal-entries/${original.id}/reverse`))
        .set(owner.auth)
        .send({})
        .expect(409);
      expect(res.body.error.code).toBe('ALREADY_REVERSED');
    });

    it('cannot date a reversal before the original', async () => {
      const e = (
        await post(
          entry('2026-06-10', [
            [a['6200']!, '12500.00', '0'],
            [a['1100']!, '0', '12500.00'],
          ]),
        )
      ).body;
      const res = await t.http
        .post(url(`/journal-entries/${e.id}/reverse`))
        .set(owner.auth)
        .send({ date: '2026-06-01' })
        .expect(422);
      expect(res.body.error.code).toBe('INVALID_DATE');
    });

    it('the database blocks direct edits to posted entries even if the API were bypassed', async () => {
      await expect(
        t.prisma.journalEntry.update({ where: { id: original.id }, data: { memo: 'tampered' } }),
      ).rejects.toThrow(/LG001|immutable/);
    });
  });

  describe('idempotency', () => {
    const body = () =>
      entry(
        '2026-07-01',
        [
          [a['1000']!, '2500.00', '0'],
          [a['4000']!, '0', '2500.00'],
        ],
        'Cash sale',
      );

    it('replays the original response for a retried request and posts only once', async () => {
      const key = `retry-${randomUUID()}`;
      const first = await post(body(), key).expect(201);
      const second = await post(body(), key).expect(201);

      expect(second.headers['idempotent-replayed']).toBe('true');
      expect(second.body.id).toBe(first.body.id);
      const count = await t.prisma.journalEntry.count({
        where: { businessId: biz.id, memo: 'Cash sale' },
      });
      expect(count).toBe(1);
    });

    it('rejects reusing a key with a different body', async () => {
      const key = `reuse-${randomUUID()}`;
      await post(body(), key).expect(201);
      const res = await post({ ...body(), memo: 'Different' }, key).expect(422);
      expect(res.body.error.code).toBe('IDEMPOTENCY_KEY_REUSED');
    });

    it('releases the key when the request fails, so a corrected retry can succeed', async () => {
      const key = `fail-${randomUUID()}`;
      await post(
        entry('2026-07-02', [
          [a['1000']!, '1.00', '0'],
          [a['4000']!, '0', '2.00'],
        ]),
        key,
      ).expect(422);
      expect(await t.prisma.idempotencyKey.count({ where: { key } })).toBe(0);
    });

    it('rejects malformed keys', async () => {
      const res = await post(body(), 'short').expect(400);
      expect(res.body.error.code).toBe('INVALID_IDEMPOTENCY_KEY');
    });
  });

  describe('listing and audit', () => {
    it('lists entries newest first with cursor pagination and account filter', async () => {
      const page1 = await t.http.get(url('/journal-entries?limit=2')).set(owner.auth).expect(200);
      expect(page1.body.items).toHaveLength(2);
      expect(page1.body.nextCursor).toEqual(expect.any(String));
      const page2 = await t.http
        .get(url(`/journal-entries?limit=2&cursor=${page1.body.nextCursor}`))
        .set(owner.auth)
        .expect(200);
      const ids1 = page1.body.items.map((i: { id: string }) => i.id);
      expect(page2.body.items.every((i: { id: string }) => !ids1.includes(i.id))).toBe(true);

      const rent = await t.http
        .get(url(`/journal-entries?accountId=${a['6100']}`))
        .set(owner.auth)
        .expect(200);
      expect(rent.body.items).toHaveLength(2); // original + reversal
    });

    it('writes an audit record for every posting and reversal', async () => {
      const logs = await t.prisma.auditLog.findMany({
        where: { businessId: biz.id, entityType: 'journal_entry' },
      });
      const entries = await t.prisma.journalEntry.count({ where: { businessId: biz.id } });
      expect(logs).toHaveLength(entries);
      expect(logs.some((l) => l.action === 'journal_entry.reversed')).toBe(true);
    });
  });
});
