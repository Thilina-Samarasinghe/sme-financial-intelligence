/**
 * "Try the demo" (Phase 8): a stranger gets a private, seeded business in one
 * request. Checks: off by default, the session works, the books are consistent
 * (trial balance, aging = ledger), there is something to look at on every page,
 * visitors are isolated from each other, and demo businesses get no emails.
 */
import { createTestApp, type TestApp } from '../helpers/app';

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

describe('demo (e2e)', () => {
  describe('when disabled (the default)', () => {
    let t: TestApp;
    beforeAll(async () => {
      delete process.env.DEMO_ENABLED;
      t = await createTestApp();
    });
    afterAll(() => t.close());

    it('does not exist', async () => {
      const res = await t.http.post('/api/v1/auth/demo').expect(404);
      expect((res.body as Json).error.code).toBe('DEMO_DISABLED');
      expect(
        await t.prisma.user.count({ where: { email: { endsWith: '@demo.finsight.invalid' } } }),
      ).toBe(0);
    });
  });

  describe('when enabled', () => {
    let t: TestApp;
    let first: Json;
    let auth: { Authorization: string };
    let ms: number;
    const url = (p = '') => `/api/v1/businesses/${first.businessId}${p}`;
    const get = async (p: string) => (await t.http.get(url(p)).set(auth).expect(200)).body as Json;

    beforeAll(async () => {
      process.env.DEMO_ENABLED = 'true';
      t = await createTestApp();
      const started = Date.now();
      const res = await t.http.post('/api/v1/auth/demo').expect(201);
      ms = Date.now() - started;
      first = res.body as Json;
      auth = { Authorization: `Bearer ${first.accessToken as string}` };
      expect(String(res.headers['set-cookie'])).toMatch(/fs_rt=.*HttpOnly.*SameSite=Strict/i);
    }, 180_000);
    afterAll(async () => {
      await t.close();
      delete process.env.DEMO_ENABLED;
    });

    it('signs the visitor in to their own seeded business, fast enough to try in 30 seconds', async () => {
      expect(ms).toBeLessThan(30_000);
      const me = (await t.http.get('/api/v1/auth/me').set(auth).expect(200)).body as Json;
      expect(me.email).toMatch(/^visitor-[0-9a-f]{12}@demo\.finsight\.invalid$/);
      expect(me.businesses).toEqual([
        expect.objectContaining({
          id: first.businessId,
          role: 'OWNER',
          name: 'Lanka Brew Cafe (your demo)',
        }),
      ]);
      const biz = await t.prisma.business.findUniqueOrThrow({
        where: { id: first.businessId as string },
      });
      expect(biz.isDemo).toBe(true);
    });

    it('has consistent books with six months of history', async () => {
      const tb = await get('/reports/trial-balance');
      expect(tb.totals.debit).toBe(tb.totals.credit);
      const dash = await get('/dashboard');
      expect(Number(dash.kpis.revenue.value)).toBeGreaterThan(1_000_000);
      expect(dash.monthly.filter((m: Json) => Number(m.revenue) > 0).length).toBeGreaterThanOrEqual(
        6,
      );
      expect(Number(dash.position.cash)).toBeGreaterThan(0);

      const ar = await get('/reports/ar-aging');
      expect(Number(ar.totals.total)).toBeGreaterThan(0); // the late payers still owe
      expect(ar.ledger.difference).toBe('0.00');
      const ap = await get('/reports/ap-aging');
      expect(Number(ap.totals.total)).toBeGreaterThan(0); // the latest supplier bill is open
      expect(ap.ledger.difference).toBe('0.00');

      const invoices = (await get('/invoices?limit=200')).items as Json[];
      expect(invoices.length).toBeGreaterThan(15);
      expect(new Set(invoices.map((i) => i.status))).toEqual(new Set(['PAID', 'ISSUED']));
      const upcoming = await get('/recurring-templates/upcoming?days=60');
      expect(upcoming.items.length).toBeGreaterThan(0);
    });

    it('contains the planted surprises the alert inbox should find', async () => {
      const entries = await t.prisma.journalEntry.findMany({
        where: { businessId: first.businessId as string, memo: { startsWith: 'Shop rent' } },
        select: { memo: true },
      });
      const memos = entries.map((e) => e.memo);
      expect(memos.length).toBeGreaterThan(new Set(memos).size); // one month paid twice
      const repair = await t.prisma.journalEntry.count({
        where: { businessId: first.businessId as string, memo: 'Emergency equipment repair' },
      });
      expect(repair).toBe(1);
    });

    it('queues the forecast, anomaly scan and health score for the background worker', async () => {
      const jobs = await t.prisma.job.findMany({
        where: { businessId: first.businessId as string },
        orderBy: { runAt: 'asc' },
      });
      expect(jobs.map((j) => j.type)).toEqual([
        'recurring_run',
        'forecast',
        'anomaly_scan',
        'health_score',
      ]);
    });

    it('gives every visitor a separate sandbox', async () => {
      const second = (await t.http.post('/api/v1/auth/demo').expect(201)).body as Json;
      expect(second.businessId).not.toBe(first.businessId);
      await t.http
        .get(url('/dashboard'))
        .set('Authorization', `Bearer ${second.accessToken as string}`)
        .expect(404);
    }, 180_000);

    it('never sends report emails for demo businesses', async () => {
      const { ReportEmailService } = await import('../../src/email/report-email.service');
      const res = await t.app
        .get(ReportEmailService)
        .sendMonthly(first.businessId as string, '2026-01');
      expect(res.recipients).toBe(0);
    });
  });
});
