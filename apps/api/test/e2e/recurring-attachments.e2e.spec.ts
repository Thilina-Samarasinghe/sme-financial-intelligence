import {
  createBusiness,
  createTestApp,
  registerUser,
  type TestApp,
  type TestUser,
} from '../helpers/app';

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const PNG = Buffer.from(
  '89504e470d0a1a0a0000000d4948445200000001000000010806000000' +
    '1f15c4890000000d49444154789c6360000002000154a24f5d0000000049454e44ae426082',
  'hex',
);

describe('recurring templates and attachments (e2e)', () => {
  let t: TestApp;
  let owner: TestUser;
  let biz: Awaited<ReturnType<typeof createBusiness>>;
  let a: Record<string, string>;
  const url = (p: string) => `/api/v1/businesses/${biz.id}${p}`;
  const get = async (p: string, user = owner) =>
    (await t.http.get(url(p)).set(user.auth).expect(200)).body;
  const post = (p: string, body: object = {}) => t.http.post(url(p)).set(owner.auth).send(body);

  beforeAll(async () => {
    t = await createTestApp();
    owner = await registerUser(t.http);
    biz = await createBusiness(t.http, owner, { name: 'Recurring Test Cafe', type: 'RESTAURANT' });
    a = biz.accounts;
  });
  afterAll(() => t.close());

  describe('recurring templates', () => {
    let rent: Json;

    it('creates a monthly rent template', async () => {
      rent = (
        await post('/recurring-templates', {
          name: 'Shop rent',
          kind: 'EXPENSE',
          frequency: 'MONTHLY',
          dayOfMonth: 1,
          startDate: '2026-07-01',
          payload: {
            description: 'Shop rent',
            total: '165000.00',
            accountId: a['6100'],
            paidFromAccountId: a['1100'],
            method: 'BANK_TRANSFER',
          },
        }).expect(201)
      ).body;
      expect(rent).toMatchObject({ nextRunDate: '2026-07-01', isActive: true, occurrences: [] });
    });

    it('posts every due occurrence once, however often it runs', async () => {
      const first = (await post(`/recurring-templates/${rent.id}/run?asOf=2026-09-15`).expect(200))
        .body;
      expect(first.posted.map((p: Json) => p.dueDate)).toEqual([
        '2026-07-01',
        '2026-08-01',
        '2026-09-01',
      ]);
      const again = (await post(`/recurring-templates/${rent.id}/run?asOf=2026-09-15`).expect(200))
        .body;
      expect(again.posted).toEqual([]);

      const detail = await get(`/recurring-templates/${rent.id}`);
      expect(detail).toMatchObject({ nextRunDate: '2026-10-01', lastRunDate: '2026-09-01' });
      expect(detail.occurrences).toHaveLength(3);

      const expenses = (await get('/expenses')).items as Json[];
      expect(expenses.map((e) => [e.date, e.total, e.accountCode])).toEqual([
        ['2026-09-01', '165000.00', '6100'],
        ['2026-08-01', '165000.00', '6100'],
        ['2026-07-01', '165000.00', '6100'],
      ]);
    });

    it('lists upcoming occurrences with their cash impact, overdue ones included', async () => {
      const up = await get('/recurring-templates/upcoming?days=60');
      expect(up.items[0]).toMatchObject({
        name: 'Shop rent',
        dueDate: '2026-10-01',
        overdue: true,
        cashImpact: '-165000.00',
      });
      expect(up.items.every((i: Json) => i.cashImpact === '-165000.00')).toBe(true);
    });

    it('supports journal templates (payroll with EPF/ETF) and rejects unbalanced ones', async () => {
      const lines = [
        { accountId: a['6000'], debit: '400000.00' },
        { accountId: a['6010'], debit: '48000.00' },
        { accountId: a['6020'], debit: '12000.00' },
        { accountId: a['1100'], credit: '368000.00' },
        { accountId: a['2200'], credit: '80000.00' },
        { accountId: a['2210'], credit: '12000.00' },
      ];
      const payroll = (
        await post('/recurring-templates', {
          name: 'Payroll',
          kind: 'JOURNAL',
          frequency: 'MONTHLY',
          dayOfMonth: 31,
          startDate: '2026-01-01',
          payload: { memo: 'Monthly payroll', lines },
        }).expect(201)
      ).body;
      const run = (await post(`/recurring-templates/${payroll.id}/run?asOf=2026-03-31`).expect(200))
        .body;
      expect(run.posted.map((p: Json) => p.dueDate)).toEqual([
        '2026-01-31',
        '2026-02-28',
        '2026-03-31',
      ]);

      const up = await get('/recurring-templates/upcoming?days=30');
      expect(up.items.find((i: Json) => i.name === 'Payroll').cashImpact).toBe('-368000.00');

      const bad = await post('/recurring-templates', {
        name: 'Broken',
        kind: 'JOURNAL',
        frequency: 'MONTHLY',
        startDate: '2026-01-01',
        payload: { memo: 'Oops', lines: [lines[0], { accountId: a['1100'], credit: '1.00' }] },
      }).expect(422);
      expect(bad.body.error.code).toBe('UNBALANCED_ENTRY');
    });

    it('can be paused, and run-due skips paused templates', async () => {
      await t.http
        .patch(url(`/recurring-templates/${rent.id}`))
        .set(owner.auth)
        .send({ isActive: false })
        .expect(200);
      const res = (await post('/recurring-templates/run-due?asOf=2026-10-15').expect(200)).body;
      expect(res.posted.filter((p: Json) => p.name === 'Shop rent')).toEqual([]);
      await expect(
        t.prisma.recurringOccurrence.deleteMany({ where: { templateId: rent.id } }),
      ).rejects.toThrow(/LG008|append-only/);
    });
  });

  describe('attachments', () => {
    let expenseId: string;
    beforeAll(async () => {
      expenseId = ((await get('/expenses')).items as Json[])[0]!.id;
    });

    it('stores a receipt, sniffing its real type, and serves it back unchanged', async () => {
      const up = await t.http
        .post(url('/attachments'))
        .set(owner.auth)
        .field('entityType', 'expense')
        .field('entityId', expenseId)
        .attach('file', PNG, {
          filename: '../../etc/receipt.png',
          contentType: 'application/octet-stream',
        })
        .expect(201);
      expect(up.body).toMatchObject({
        contentType: 'image/png',
        size: PNG.length,
        fileName: 'receipt.png',
      });

      const list = await get(`/attachments?entityType=expense&entityId=${expenseId}`);
      expect(list).toHaveLength(1);

      const dl = await t.http
        .get(url(`/attachments/${up.body.id}/download`))
        .set(owner.auth)
        .buffer(true)
        .parse((res, cb) => {
          const chunks: Buffer[] = [];
          res.on('data', (c: Buffer) => chunks.push(c));
          res.on('end', () => cb(null, Buffer.concat(chunks)));
        })
        .expect(200);
      expect(dl.headers['content-type']).toBe('image/png');
      expect(dl.headers['content-disposition']).toContain('receipt.png');
      expect((dl.body as Buffer).equals(PNG)).toBe(true);
    });

    it('rejects files that are not receipts, whatever their extension', async () => {
      const res = await t.http
        .post(url('/attachments'))
        .set(owner.auth)
        .field('entityType', 'expense')
        .field('entityId', expenseId)
        .attach('file', Buffer.from('<script>alert(1)</script>'), {
          filename: 'receipt.pdf',
          contentType: 'application/pdf',
        })
        .expect(422);
      expect(res.body.error.code).toBe('UNSUPPORTED_FILE_TYPE');
    });

    it("cannot attach to, list or download another business's records", async () => {
      const other = await registerUser(t.http, 'Other');
      const otherBiz = await createBusiness(t.http, other, { name: 'Other Biz' });
      const res = await t.http
        .post(`/api/v1/businesses/${otherBiz.id}/attachments`)
        .set(other.auth)
        .field('entityType', 'expense')
        .field('entityId', expenseId)
        .attach('file', PNG, 'x.png')
        .expect(404);
      expect(res.body.error.code).toBe('ENTITY_NOT_FOUND');
      const mine = (await get(`/attachments?entityType=expense&entityId=${expenseId}`))[0];
      await t.http
        .get(`/api/v1/businesses/${otherBiz.id}/attachments/${mine.id}/download`)
        .set(other.auth)
        .expect(404);
    });

    it('viewers can download but not upload or delete', async () => {
      const viewer = await registerUser(t.http, 'Viewer');
      await post('/members', { email: viewer.email, role: 'VIEWER' }).expect(201);
      const mine = (await get(`/attachments?entityType=expense&entityId=${expenseId}`))[0];
      await t.http
        .get(url(`/attachments/${mine.id}/download`))
        .set(viewer.auth)
        .expect(200);
      await t.http
        .delete(url(`/attachments/${mine.id}`))
        .set(viewer.auth)
        .expect(403);
      await t.http
        .delete(url(`/attachments/${mine.id}`))
        .set(owner.auth)
        .expect(204);
      expect(await get(`/attachments?entityType=expense&entityId=${expenseId}`)).toEqual([]);
    });
  });
});
