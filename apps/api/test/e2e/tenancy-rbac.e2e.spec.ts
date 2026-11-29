import {
  createBusiness,
  createTestApp,
  entry,
  registerUser,
  type TestApp,
  type TestUser,
} from '../helpers/app';

describe('tenancy and RBAC (e2e)', () => {
  let t: TestApp;
  let owner: TestUser;
  let outsider: TestUser;
  let biz: Awaited<ReturnType<typeof createBusiness>>;
  const url = (path = '') => `/api/v1/businesses/${biz.id}${path}`;

  beforeAll(async () => {
    t = await createTestApp();
    owner = await registerUser(t.http, 'Owner');
    outsider = await registerUser(t.http, 'Outsider');
    biz = await createBusiness(t.http, owner);
  });
  afterAll(() => t.close());

  describe('business creation', () => {
    it('makes the creator OWNER and seeds the Sri Lankan chart of accounts', async () => {
      const res = await t.http.get(url()).set(owner.auth).expect(200);
      expect(res.body).toMatchObject({
        role: 'OWNER',
        baseCurrency: 'LKR',
        fiscalYearStartMonth: 4,
        timezone: 'Asia/Colombo',
      });

      const accounts = (await t.http.get(url('/accounts')).set(owner.auth).expect(200))
        .body as Array<{
        code: string;
        isSystem: boolean;
      }>;
      const codes = accounts.map((a) => a.code);
      expect(codes).toEqual(
        expect.arrayContaining([
          '1000',
          '1100',
          '1200',
          '2000',
          '2100',
          '2200',
          '2210',
          '4000',
          '5000',
          '5010',
        ]),
      );
      expect(accounts.find((a) => a.code === '1100')?.isSystem).toBe(true);
    });

    it('records the creation in the audit log', async () => {
      const res = await t.http.get(url('/audit-logs')).set(owner.auth).expect(200);
      expect(res.body.items.map((i: { action: string }) => i.action)).toContain('business.created');
    });

    it('lists only the businesses the user belongs to', async () => {
      const mine = await t.http.get('/api/v1/businesses').set(owner.auth).expect(200);
      expect(mine.body.map((b: { id: string }) => b.id)).toContain(biz.id);
      const theirs = await t.http.get('/api/v1/businesses').set(outsider.auth).expect(200);
      expect(theirs.body.map((b: { id: string }) => b.id)).not.toContain(biz.id);
    });
  });

  describe('tenant isolation', () => {
    it.each([
      ['GET', ''],
      ['GET', '/accounts'],
      ['GET', '/journal-entries'],
      ['GET', '/reports/trial-balance'],
      ['GET', '/members'],
      ['GET', '/audit-logs'],
      ['POST', '/journal-entries'],
      ['GET', '/customers'],
      ['GET', '/suppliers'],
      ['GET', '/tax-codes'],
      ['GET', '/invoices'],
      ['POST', '/invoices'],
      ['GET', '/bills'],
      ['GET', '/payments'],
      ['POST', '/payments'],
      ['GET', '/expenses'],
      ['GET', '/reports/ar-aging'],
      ['GET', '/reports/ap-aging'],
      ['GET', '/reports/profit-and-loss?from=2026-01-01&to=2026-01-31'],
      ['GET', '/dashboard'],
      ['GET', '/bank-imports'],
      ['POST', '/bank-imports'],
      ['GET', '/classification-rules'],
      ['GET', '/recurring-templates'],
      ['GET', '/recurring-templates/upcoming'],
      ['POST', '/recurring-templates/run-due'],
    ])('outsider gets 404 (not 403) for %s %s', async (method, path) => {
      const req = method === 'GET' ? t.http.get(url(path)) : t.http.post(url(path)).send({});
      const res = await req.set(outsider.auth).expect(404);
      expect(res.body.error.code).toBe('BUSINESS_NOT_FOUND');
    });

    it("cannot invoice another business's customer or pay another business's invoice", async () => {
      const other = await createBusiness(t.http, outsider, { name: 'Rival Traders' });
      const theirCustomer = (
        await t.http
          .post(`/api/v1/businesses/${other.id}/customers`)
          .set(outsider.auth)
          .send({ name: 'Their Customer' })
          .expect(201)
      ).body as { id: string };
      const draft = await t.http
        .post(`/api/v1/businesses/${other.id}/invoices`)
        .set(outsider.auth)
        .send({
          customerId: theirCustomer.id,
          issueDate: '2026-03-01',
          lines: [
            {
              description: 'Goods',
              quantity: '1',
              unitPrice: '1000',
              accountId: other.accounts['4000'],
            },
          ],
        })
        .expect(201);
      const theirInvoice = (
        await t.http
          .post(`/api/v1/businesses/${other.id}/invoices/${draft.body.id}/issue`)
          .set(outsider.auth)
          .expect(200)
      ).body as { id: string };

      // Owner of the first business tries to use the other tenant's records.
      const inv = await t.http
        .post(url('/invoices'))
        .set(owner.auth)
        .send({
          customerId: theirCustomer.id,
          issueDate: '2026-03-01',
          lines: [
            { description: 'x1', quantity: '1', unitPrice: '1', accountId: biz.accounts['4000'] },
          ],
        })
        .expect(422);
      expect(inv.body.error.code).toBe('CUSTOMER_NOT_FOUND');

      const mine = (
        await t.http
          .post(url('/customers'))
          .set(owner.auth)
          .send({ name: 'My Customer' })
          .expect(201)
      ).body as { id: string };
      const pay = await t.http
        .post(url('/payments'))
        .set(owner.auth)
        .send({
          direction: 'RECEIVED',
          date: '2026-03-02',
          amount: '1000.00',
          accountId: biz.accounts['1100'],
          method: 'CASH',
          customerId: mine.id,
          allocations: [{ invoiceId: theirInvoice.id, amount: '1000.00' }],
        })
        .expect(422);
      expect(pay.body.error).toMatchObject({
        code: 'INVALID_ALLOCATIONS',
        details: { allocations: [{ message: 'not found' }] },
      });
    });

    it('returns 404 for a malformed or unknown business id', async () => {
      await t.http.get('/api/v1/businesses/not-a-uuid').set(owner.auth).expect(404);
      await t.http
        .get('/api/v1/businesses/00000000-0000-4000-8000-000000000000')
        .set(owner.auth)
        .expect(404);
    });

    it("cannot post to another business's accounts", async () => {
      const other = await createBusiness(t.http, outsider, { name: 'Other Shop', type: 'RETAIL' });
      const res = await t.http
        .post(url('/journal-entries'))
        .set(owner.auth)
        .send(
          entry('2026-11-01', [
            [other.accounts['1100']!, '100.00', '0'],
            [biz.accounts['4000']!, '0', '100.00'],
          ]),
        )
        .expect(422);
      expect(res.body.error.code).toBe('INVALID_ACCOUNT');
    });

    it("cannot read another business's journal entry by id", async () => {
      const posted = await t.http
        .post(url('/journal-entries'))
        .set(owner.auth)
        .send(
          entry('2026-11-01', [
            [biz.accounts['1100']!, '50.00', '0'],
            [biz.accounts['4000']!, '0', '50.00'],
          ]),
        )
        .expect(201);
      const other = await createBusiness(t.http, outsider, { name: 'Third Shop' });
      await t.http
        .get(`/api/v1/businesses/${other.id}/journal-entries/${posted.body.id}`)
        .set(outsider.auth)
        .expect(404);
    });
  });

  describe('roles', () => {
    let staff: TestUser;
    let viewer: TestUser;
    let accountant: TestUser;

    beforeAll(async () => {
      staff = await registerUser(t.http, 'Staff');
      viewer = await registerUser(t.http, 'Viewer');
      accountant = await registerUser(t.http, 'Accountant');
      for (const [u, role] of [
        [staff, 'STAFF'],
        [viewer, 'VIEWER'],
        [accountant, 'ACCOUNTANT'],
      ] as const) {
        await t.http
          .post(url('/members'))
          .set(owner.auth)
          .send({ email: u.email, role })
          .expect(201);
      }
    });

    const balanced = () =>
      entry('2026-11-02', [
        [biz.accounts['1000']!, '10.00', '0'],
        [biz.accounts['4000']!, '0', '10.00'],
      ]);

    it('everyone in the business can read the chart of accounts and trial balance', async () => {
      for (const u of [staff, viewer, accountant]) {
        await t.http.get(url('/accounts')).set(u.auth).expect(200);
        await t.http.get(url('/reports/trial-balance')).set(u.auth).expect(200);
      }
    });

    it('only OWNER and ACCOUNTANT can post journal entries', async () => {
      await t.http.post(url('/journal-entries')).set(accountant.auth).send(balanced()).expect(201);
      for (const u of [staff, viewer]) {
        const res = await t.http
          .post(url('/journal-entries'))
          .set(u.auth)
          .send(balanced())
          .expect(403);
        expect(res.body.error.code).toBe('FORBIDDEN');
      }
    });

    it('only OWNER and ACCOUNTANT can manage accounts', async () => {
      const body = { code: '6999', name: 'Test Expense', type: 'EXPENSE' };
      await t.http.post(url('/accounts')).set(viewer.auth).send(body).expect(403);
      await t.http.post(url('/accounts')).set(staff.auth).send(body).expect(403);
      await t.http.post(url('/accounts')).set(accountant.auth).send(body).expect(201);
    });

    it('only OWNER can manage members and business settings', async () => {
      await t.http
        .post(url('/members'))
        .set(accountant.auth)
        .send({ email: outsider.email, role: 'VIEWER' })
        .expect(403);
      await t.http.patch(url()).set(accountant.auth).send({ name: 'Hacked' }).expect(403);
      await t.http.patch(url()).set(owner.auth).send({ name: 'Lanka Cafe (Pvt) Ltd' }).expect(200);
    });

    it('STAFF and VIEWER cannot read audit logs or the member list', async () => {
      for (const u of [staff, viewer]) {
        await t.http.get(url('/audit-logs')).set(u.auth).expect(403);
        await t.http.get(url('/members')).set(u.auth).expect(403);
      }
    });

    it('rejects adding an existing member or an unknown email', async () => {
      const dup = await t.http
        .post(url('/members'))
        .set(owner.auth)
        .send({ email: staff.email, role: 'VIEWER' })
        .expect(409);
      expect(dup.body.error.code).toBe('ALREADY_MEMBER');
      const none = await t.http
        .post(url('/members'))
        .set(owner.auth)
        .send({ email: 'ghost@example.lk', role: 'VIEWER' })
        .expect(404);
      expect(none.body.error.code).toBe('USER_NOT_FOUND');
    });

    it('protects the last owner, but allows handing over ownership', async () => {
      const members = (await t.http.get(url('/members')).set(owner.auth).expect(200))
        .body as Array<{
        id: string;
        role: string;
        user: { id: string };
      }>;
      const ownerMember = members.find((m) => m.user.id === owner.id)!;
      const accountantMember = members.find((m) => m.user.id === accountant.id)!;

      const demote = await t.http
        .patch(url(`/members/${ownerMember.id}`))
        .set(owner.auth)
        .send({ role: 'VIEWER' })
        .expect(422);
      expect(demote.body.error.code).toBe('LAST_OWNER');
      await t.http
        .delete(url(`/members/${ownerMember.id}`))
        .set(owner.auth)
        .expect(422);

      await t.http
        .patch(url(`/members/${accountantMember.id}`))
        .set(owner.auth)
        .send({ role: 'OWNER' })
        .expect(200);
      await t.http
        .patch(url(`/members/${ownerMember.id}`))
        .set(owner.auth)
        .send({ role: 'ACCOUNTANT' })
        .expect(200);

      // Former owner lost member management immediately.
      await t.http
        .post(url('/members'))
        .set(owner.auth)
        .send({ email: outsider.email, role: 'VIEWER' })
        .expect(403);
      const audit = await t.http
        .get(url('/audit-logs?entityType=business_member'))
        .set(accountant.auth)
        .expect(200);
      expect(
        audit.body.items.filter((i: { action: string }) => i.action === 'member.role_changed'),
      ).toHaveLength(2);
    });
  });
});
