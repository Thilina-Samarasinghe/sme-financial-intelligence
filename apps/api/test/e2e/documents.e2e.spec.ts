import { randomUUID } from 'node:crypto';
import {
  createBusiness,
  createTestApp,
  registerUser,
  type TestApp,
  type TestUser,
} from '../helpers/app';

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

describe('invoices, bills, payments, expenses and aging (e2e)', () => {
  let t: TestApp;
  let owner: TestUser;
  let biz: Awaited<ReturnType<typeof createBusiness>>;
  let a: Record<string, string>;
  let tax: Record<string, string>;
  let customer: Json;
  let otherCustomer: Json;
  let supplier: Json;
  const url = (p = '') => `/api/v1/businesses/${biz.id}${p}`;
  const get = async (p: string, user = owner) =>
    (await t.http.get(url(p)).set(user.auth).expect(200)).body as Json;
  const post = (p: string, body: object, user = owner) =>
    t.http.post(url(p)).set(user.auth).send(body);

  const draft = (over: Json = {}) => ({
    customerId: customer.id,
    issueDate: '2026-01-10',
    lines: [
      {
        description: 'Rice 25kg bags',
        quantity: '10',
        unitPrice: '8500.00',
        accountId: a['4000'],
        taxCodeId: tax.VAT18,
      },
      {
        description: 'Delivery',
        quantity: '1',
        unitPrice: '1500.00',
        accountId: a['4100'],
        taxCodeId: tax.ZERO,
      },
    ],
    ...over,
  });
  const issued = async (over: Json = {}) => {
    const d = (await post('/invoices', draft(over)).expect(201)).body as Json;
    return (await post(`/invoices/${d.id}/issue`, {}).expect(200)).body as Json;
  };
  const receive = (invoiceId: string, amount: string, over: Json = {}, user = owner) =>
    post(
      '/payments',
      {
        direction: 'RECEIVED',
        date: '2026-02-01',
        amount,
        accountId: a['1100'],
        method: 'BANK_TRANSFER',
        customerId: customer.id,
        allocations: [{ invoiceId, amount }],
        ...over,
      },
      user,
    );
  const ledgerLines = async (entryId: string) =>
    ((await get(`/journal-entries/${entryId}`)).lines as Json[]).map((l) => [
      l.accountCode,
      l.debit,
      l.credit,
    ]);

  beforeAll(async () => {
    t = await createTestApp();
    owner = await registerUser(t.http);
    biz = await createBusiness(t.http, owner, {
      name: 'Perera Stores',
      type: 'RETAIL',
      vatNo: '114567890-7000',
    });
    a = biz.accounts;
    tax = Object.fromEntries(
      ((await get('/tax-codes')) as unknown as Json[]).map((c) => [c.code, c.id]),
    );
    customer = (
      await post('/customers', {
        name: 'Galle Hotels (Pvt) Ltd',
        email: 'ap@gallehotels.lk',
        paymentTermsDays: 30,
      }).expect(201)
    ).body;
    otherCustomer = (await post('/customers', { name: 'Kandy Bakers' }).expect(201)).body;
    supplier = (
      await post('/suppliers', { name: 'Ceylon Wholesale', paymentTermsDays: 45 }).expect(201)
    ).body;
  });
  afterAll(() => t.close());

  describe('setup', () => {
    it('seeds VAT 18% and zero-rated tax codes for a new business', async () => {
      const codes = (await get('/tax-codes')) as unknown as Json[];
      expect(codes.map((c) => [c.code, c.rate])).toEqual([
        ['VAT18', '0.18'],
        ['ZERO', '0'],
      ]);
    });

    it('rejects duplicate contact names', async () => {
      const res = await post('/customers', { name: 'Galle Hotels (Pvt) Ltd' }).expect(409);
      expect(res.body.error.code).toBe('CUSTOMER_EXISTS');
    });
  });

  describe('invoice lifecycle', () => {
    let inv: Json;

    it('creates a draft with totals computed per line (VAT on taxable lines only)', async () => {
      inv = (await post('/invoices', draft()).expect(201)).body;
      expect(inv).toMatchObject({
        status: 'DRAFT',
        number: null,
        dueDate: '2026-02-09', // issue date + 30-day customer terms
        subtotal: '86500.00',
        taxTotal: '15300.00',
        total: '101800.00',
        balanceDue: '101800.00',
      });
      expect(inv.lines.map((l: Json) => [l.taxCode, l.taxAmount])).toEqual([
        ['VAT18', '15300.00'],
        ['ZERO', '0.00'],
      ]);
    });

    it('replaces a draft completely', async () => {
      const res = await t.http
        .put(url(`/invoices/${inv.id}`))
        .set(owner.auth)
        .send(
          draft({
            lines: [
              {
                description: 'Sugar',
                quantity: '2.5',
                unitPrice: '320.00',
                accountId: a['4000'],
                taxCodeId: tax.VAT18,
              },
            ],
          }),
        )
        .expect(200);
      expect(res.body).toMatchObject({ subtotal: '800.00', taxTotal: '144.00', total: '944.00' });
      expect(res.body.lines).toHaveLength(1);
    });

    it('issues with a sequential number and posts Dr AR / Cr Sales / Cr VAT', async () => {
      const res = await post(`/invoices/${inv.id}/issue`, {}).expect(200);
      inv = res.body;
      expect(inv).toMatchObject({
        status: 'ISSUED',
        number: expect.stringMatching(/^INV-0000\d\d$/),
      });
      expect(await ledgerLines(inv.journalEntryId)).toEqual([
        ['1200', '944.00', '0.00'],
        ['4000', '0.00', '800.00'],
        ['2100', '0.00', '144.00'],
      ]);
      const next = await issued();
      expect(Number(next.number.slice(4))).toBe(Number(inv.number.slice(4)) + 1);
    });

    it('freezes issued invoices in the API and in the database', async () => {
      const put = await t.http
        .put(url(`/invoices/${inv.id}`))
        .set(owner.auth)
        .send(draft())
        .expect(409);
      expect(put.body.error.code).toBe('INVOICE_NOT_DRAFT');
      await t.http
        .delete(url(`/invoices/${inv.id}`))
        .set(owner.auth)
        .expect(409);
      await expect(
        t.prisma.invoice.update({ where: { id: inv.id }, data: { total: '1.00' } }),
      ).rejects.toThrow(/LG008|immutable|invoices_/);
      await expect(
        t.prisma.invoiceLine.deleteMany({ where: { invoiceId: inv.id } }),
      ).rejects.toThrow(/LG008|draft/);
    });

    it('deletes drafts', async () => {
      const d = (await post('/invoices', draft()).expect(201)).body;
      await t.http
        .delete(url(`/invoices/${d.id}`))
        .set(owner.auth)
        .expect(204);
      await t.http
        .get(url(`/invoices/${d.id}`))
        .set(owner.auth)
        .expect(404);
    });

    it('validates line accounts, tax codes and customers', async () => {
      const bad = await post(
        '/invoices',
        draft({
          lines: [{ description: 'x', quantity: '1', unitPrice: '10', accountId: a['6100'] }],
        }),
      ).expect(422);
      expect(bad.body.error).toMatchObject({
        code: 'INVALID_LINES',
        details: { lines: [{ line: 1 }] },
      });

      const inactive = (await post('/customers', { name: 'Closed Ltd' }).expect(201)).body;
      await t.http
        .patch(url(`/customers/${inactive.id}`))
        .set(owner.auth)
        .send({ isActive: false })
        .expect(200);
      const res = await post('/invoices', draft({ customerId: inactive.id })).expect(422);
      expect(res.body.error.code).toBe('CONTACT_INACTIVE');

      const due = await post('/invoices', draft({ dueDate: '2026-01-01' })).expect(422);
      expect(due.body.error.code).toBe('INVALID_DUE_DATE');
    });

    it('renders a PDF', async () => {
      const res = await t.http
        .get(url(`/invoices/${inv.id}/pdf`))
        .set(owner.auth)
        .expect(200);
      expect(res.headers['content-type']).toBe('application/pdf');
      expect(res.headers['content-disposition']).toContain(`${inv.number}.pdf`);
      const body = res.body as Buffer;
      expect(body.subarray(0, 5).toString()).toBe('%PDF-');
      expect(body.length).toBeGreaterThan(1500);
      // A short invoice fits on one page (a footer below the margin once caused a blank second page).
      expect(body.toString('latin1')).toMatch(/\/Count 1\b/);
    });
  });

  describe('payments', () => {
    let inv: Json;
    beforeAll(async () => {
      inv = await issued(); // 101,800.00
    });

    it('records a partial then a final payment, moving the status', async () => {
      const p1 = await receive(inv.id, '50000.00').expect(201);
      expect(await ledgerLines(p1.body.journalEntryId)).toEqual([
        ['1100', '50000.00', '0.00'],
        ['1200', '0.00', '50000.00'],
      ]);
      expect(await get(`/invoices/${inv.id}`)).toMatchObject({
        status: 'PARTIALLY_PAID',
        amountPaid: '50000.00',
        balanceDue: '51800.00',
      });

      await receive(inv.id, '51800.00', {
        date: '2026-02-20',
        method: 'CHEQUE',
        reference: 'CHQ 004512',
      }).expect(201);
      const paid = await get(`/invoices/${inv.id}`);
      expect(paid).toMatchObject({ status: 'PAID', balanceDue: '0.00' });
      expect(paid.payments).toHaveLength(2);
    });

    it('rejects over-allocation, mismatched totals, wrong customer and early dates', async () => {
      const fresh = await issued();
      const over = await receive(fresh.id, '999999.00').expect(422);
      expect(over.body.error.code).toBe('INVALID_ALLOCATIONS');

      const mismatch = await post('/payments', {
        direction: 'RECEIVED',
        date: '2026-02-01',
        amount: '100.00',
        accountId: a['1100'],
        method: 'CASH',
        customerId: customer.id,
        allocations: [{ invoiceId: fresh.id, amount: '90.00' }],
      }).expect(422);
      expect(mismatch.body.error.code).toBe('ALLOCATION_MISMATCH');

      const wrongParty = await receive(fresh.id, '100.00', { customerId: otherCustomer.id }).expect(
        422,
      );
      expect(wrongParty.body.error.details.allocations[0].message).toMatch(/another customer/);

      const early = await receive(fresh.id, '100.00', { date: '2026-01-01' }).expect(422);
      expect(early.body.error.details.allocations[0].message).toMatch(/dated after the payment/);

      const notCash = await receive(fresh.id, '100.00', { accountId: a['4000'] }).expect(422);
      expect(notCash.body.error.code).toBe('INVALID_ACCOUNT');
    });

    it('never over-settles an invoice under concurrent payments', async () => {
      const fresh = await issued();
      const results = await Promise.all([
        receive(fresh.id, fresh.total),
        receive(fresh.id, fresh.total),
      ]);
      expect(results.map((r) => r.status).sort()).toEqual([201, 422]);
      expect(await get(`/invoices/${fresh.id}`)).toMatchObject({
        status: 'PAID',
        amountPaid: fresh.total,
      });
    });

    it('is idempotent with an Idempotency-Key', async () => {
      const fresh = await issued();
      const key = `pay-${randomUUID()}`;
      const body = {
        direction: 'RECEIVED',
        date: '2026-02-01',
        amount: '1000.00',
        accountId: a['1000'],
        method: 'CASH',
        customerId: customer.id,
        allocations: [{ invoiceId: fresh.id, amount: '1000.00' }],
      };
      const r1 = await post('/payments', body).set('Idempotency-Key', key).expect(201);
      const r2 = await post('/payments', body).set('Idempotency-Key', key).expect(201);
      expect(r2.body.id).toBe(r1.body.id);
      expect(await get(`/invoices/${fresh.id}`)).toMatchObject({ amountPaid: '1000.00' });
    });

    it('voiding a payment reverses it and reopens the invoice', async () => {
      const fresh = await issued();
      const p = (await receive(fresh.id, fresh.total).expect(201)).body;
      const blocked = await post(`/invoices/${fresh.id}/void`, {
        reason: 'Customer cancelled',
      }).expect(422);
      expect(blocked.body.error.code).toBe('INVOICE_HAS_PAYMENTS');

      const voided = (
        await post(`/payments/${p.id}/void`, {
          reason: 'Cheque bounced',
          date: '2026-02-05',
        }).expect(200)
      ).body;
      expect(voided).toMatchObject({ status: 'VOID', voidDate: '2026-02-05' });
      expect(await get(`/invoices/${fresh.id}`)).toMatchObject({
        status: 'ISSUED',
        amountPaid: '0.00',
      });

      const again = await post(`/payments/${p.id}/void`, { reason: 'again' }).expect(409);
      expect(again.body.error.code).toBe('ALREADY_VOID');
    });

    it('the database refuses an amount_paid that does not match the allocations (LG009)', async () => {
      const fresh = await issued();
      await expect(
        t.prisma.invoice.update({
          where: { id: fresh.id },
          data: { amountPaid: fresh.total, status: 'PAID' },
        }),
      ).rejects.toThrow(/LG009|amount_paid/);
    });
  });

  describe('voiding invoices', () => {
    it('voids an unpaid invoice with a reversal and keeps it immutable', async () => {
      const inv = await issued();
      const v = (
        await post(`/invoices/${inv.id}/void`, {
          reason: 'Issued to wrong customer',
          date: '2026-01-15',
        }).expect(200)
      ).body;
      expect(v).toMatchObject({
        status: 'VOID',
        voidReason: 'Issued to wrong customer',
        voidDate: '2026-01-15',
      });
      expect(await ledgerLines(v.voidJournalEntryId)).toEqual(
        (await ledgerLines(inv.journalEntryId)).map(([code, dr, cr]) => [code, cr, dr]),
      );
      const again = await post(`/invoices/${inv.id}/void`, { reason: 'again' }).expect(409);
      expect(again.body.error.code).toBe('ALREADY_VOID');
    });
  });

  describe('bills and expenses', () => {
    let bill: Json;

    it('approves a bill: Dr expense, Dr input VAT / Cr Accounts Payable', async () => {
      const d = (
        await post('/bills', {
          supplierId: supplier.id,
          reference: 'CW-2026-0091',
          billDate: '2026-01-05',
          lines: [
            {
              description: 'Stock purchase',
              quantity: '1',
              unitPrice: '200000.00',
              accountId: a['5000'],
              taxCodeId: tax.VAT18,
            },
          ],
        }).expect(201)
      ).body;
      expect(d).toMatchObject({ status: 'DRAFT', dueDate: '2026-02-19', total: '236000.00' });

      bill = (await post(`/bills/${d.id}/approve`, {}).expect(200)).body;
      expect(bill.status).toBe('APPROVED');
      expect(await ledgerLines(bill.journalEntryId)).toEqual([
        ['5000', '200000.00', '0.00'],
        ['1500', '36000.00', '0.00'],
        ['2000', '0.00', '236000.00'],
      ]);
    });

    it('catches a duplicate supplier bill reference', async () => {
      const res = await post('/bills', {
        supplierId: supplier.id,
        reference: 'CW-2026-0091',
        billDate: '2026-01-06',
        lines: [{ description: 'Again', quantity: '1', unitPrice: '10', accountId: a['5000'] }],
      }).expect(409);
      expect(res.body.error.code).toBe('DUPLICATE_BILL');
    });

    it('pays a bill: Dr AP / Cr Bank', async () => {
      const p = await post('/payments', {
        direction: 'MADE',
        date: '2026-02-10',
        amount: '236000.00',
        accountId: a['1100'],
        method: 'BANK_TRANSFER',
        supplierId: supplier.id,
        allocations: [{ billId: bill.id, amount: '236000.00' }],
      }).expect(201);
      expect(await ledgerLines(p.body.journalEntryId)).toEqual([
        ['2000', '236000.00', '0.00'],
        ['1100', '0.00', '236000.00'],
      ]);
      expect(await get(`/bills/${bill.id}`)).toMatchObject({ status: 'PAID', balanceDue: '0.00' });
    });

    it('records an expense from a tax-inclusive receipt and backs out the VAT', async () => {
      const e = (
        await post('/expenses', {
          date: '2026-02-03',
          description: 'Printer paper and toner',
          total: '1180.00',
          accountId: a['6700'],
          paidFromAccountId: a['1000'],
          method: 'CASH',
          taxCodeId: tax.VAT18,
        }).expect(201)
      ).body;
      expect(e).toMatchObject({ subtotal: '1000.00', taxAmount: '180.00', total: '1180.00' });
      expect(await ledgerLines(e.journalEntryId)).toEqual([
        ['6700', '1000.00', '0.00'],
        ['1500', '180.00', '0.00'],
        ['1000', '0.00', '1180.00'],
      ]);

      const bad = await post('/expenses', {
        date: '2026-02-03',
        description: 'Paid from a non-cash account',
        total: '10.00',
        accountId: a['6700'],
        paidFromAccountId: a['6100'],
        method: 'CASH',
      }).expect(422);
      expect(bad.body.error.code).toBe('INVALID_ACCOUNT');

      const v = (await post(`/expenses/${e.id}/void`, { reason: 'Duplicate receipt' }).expect(200))
        .body;
      expect(v.status).toBe('VOID');
      await expect(
        t.prisma.expense.update({ where: { id: e.id }, data: { total: '1.00' } }),
      ).rejects.toThrow(/LG008|immutable/);
    });
  });

  describe('aging', () => {
    it('buckets AR by days past due and reconciles to the ledger on any date', async () => {
      const ar = await get('/reports/ar-aging?asOf=2026-03-15');
      expect(ar.ledger).toMatchObject({
        accountCode: '1200',
        reconciled: true,
        difference: '0.00',
      });
      expect(ar.totals.total).toBe(ar.ledger.balance);
      // Invoices issued 2026-01-10 are due 2026-02-09: 34 days past due on 2026-03-15.
      const docs = (ar.parties as Json[]).flatMap((p) => p.documents as Json[]);
      expect(docs.every((d) => d.bucket === 'd31_60' && d.daysPastDue === 34)).toBe(true);

      for (const asOf of ['2026-01-09', '2026-01-12', '2026-02-02', '2026-02-06', '2026-12-31']) {
        const r = await get(`/reports/ar-aging?asOf=${asOf}`);
        expect({ asOf, reconciled: r.ledger.reconciled }).toEqual({ asOf, reconciled: true });
      }
      expect((await get('/reports/ar-aging?asOf=2026-01-09')).totals.total).toBe('0.00');
    });

    it('reflects a payment voided later as still paid on earlier dates', async () => {
      const before = await get('/reports/ar-aging?asOf=2026-02-04');
      const after = await get('/reports/ar-aging?asOf=2026-02-06');
      // The bounced cheque was voided on 2026-02-05: that invoice is open again afterwards.
      expect(Number(after.totals.total)).toBeGreaterThan(Number(before.totals.total));
      expect(after.ledger.reconciled && before.ledger.reconciled).toBe(true);
    });

    it('AP aging reconciles to Accounts Payable', async () => {
      const mid = await get('/reports/ap-aging?asOf=2026-02-01');
      expect(mid.totals.total).toBe('236000.00');
      expect(mid.ledger).toMatchObject({ accountCode: '2000', reconciled: true });
      expect((await get('/reports/ap-aging?asOf=2026-02-28')).totals.total).toBe('0.00');
    });

    it('the trial balance still balances after every document type', async () => {
      const tb = await get('/reports/trial-balance?asOf=2026-12-31');
      expect(tb.balanced).toBe(true);
    });
  });

  describe('permissions', () => {
    let staff: TestUser;
    let viewer: TestUser;
    beforeAll(async () => {
      staff = await registerUser(t.http, 'Staff');
      viewer = await registerUser(t.http, 'Viewer');
      await post('/members', { email: staff.email, role: 'STAFF' }).expect(201);
      await post('/members', { email: viewer.email, role: 'VIEWER' }).expect(201);
    });

    it('STAFF can invoice and take payments but not void', async () => {
      const d = (await post('/invoices', draft(), staff).expect(201)).body;
      const inv = (await post(`/invoices/${d.id}/issue`, {}, staff).expect(200)).body;
      const p = (await receive(inv.id, '100.00', {}, staff).expect(201)).body;
      await post(`/payments/${p.id}/void`, { reason: 'test' }, staff).expect(403);
      await post(`/invoices/${inv.id}/void`, { reason: 'test' }, staff).expect(403);
    });

    it('VIEWER can read documents and reports but not create anything', async () => {
      await get('/invoices', viewer);
      await get('/reports/ar-aging', viewer);
      await post('/invoices', draft(), viewer).expect(403);
      await post('/customers', { name: 'Viewer Co' }, viewer).expect(403);
      const inv = await issued();
      await receive(inv.id, '10.00', {}, viewer).expect(403);
    });
  });
});
