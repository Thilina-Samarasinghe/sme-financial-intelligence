/**
 * Intelligence API: the ledger -> engine input builders, result storage, the
 * alert inbox and the Postgres job queue. The Python engines are replaced by a
 * recording fake (they have their own pytest suite), so this checks exactly
 * what the API sends and what it does with the answer.
 */
import { addDays } from '@finsight/shared';
import { todayIn } from '../../src/common/format';
import type {
  AnomalyFlag,
  AnomalyRequest,
  ForecastRequest,
  HealthRequest,
  IntelligenceClient,
} from '../../src/intelligence/intelligence.client';
import { JobsService } from '../../src/jobs/jobs.service';
import {
  createBusiness,
  createTestApp,
  entry,
  registerUser,
  type TestApp,
  type TestUser,
} from '../helpers/app';

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const today = todayIn('Asia/Colombo');
const day = (n: number) => addDays(today, n);

/** A fake engine: records requests, answers with whatever the test sets. */
const fake = {
  forecasts: [] as ForecastRequest[],
  anomalyRequests: [] as AnomalyRequest[],
  healthRequests: [] as HealthRequest[],
  shortfall: true,
  flags: [] as AnomalyFlag[],
};

const forecastResult = (req: ForecastRequest) => {
  const d = {
    date: day(1),
    p10: '-50000.00',
    p50: '20000.00',
    p90: '90000.00',
    known: '0.00',
    unscheduled: '0.00',
  };
  return {
    asOf: req.asOf,
    model: 'weekday_average',
    daily: [d],
    horizons: [{ days: 30, p10: '-50000.00', p50: '20000.00', p90: '90000.00' }],
    lowest: d,
    expectedCollections: [],
    alerts: fake.shortfall
      ? [
          {
            type: 'CASH_SHORTFALL' as const,
            severity: 'critical' as const,
            date: day(1),
            message: 'Cash may fall to LKR 20,000',
          },
        ]
      : [],
    backtest: {
      horizonDays: 30,
      origins: 12,
      candidates: [{ model: 'weekday_average', mae: 1, rmse: 1 }],
      coverage80: 0.83,
    },
    notes: [],
  };
};

const client: Partial<IntelligenceClient> = {
  forecast: (req) => {
    fake.forecasts.push(req);
    return Promise.resolve(forecastResult(req));
  },
  anomalies: (req) => {
    fake.anomalyRequests.push(req);
    return Promise.resolve({ flags: fake.flags });
  },
  healthScore: (req) => {
    fake.healthRequests.push(req);
    return Promise.resolve({
      asOf: req.asOf,
      score: 72,
      grade: 'Healthy',
      components: [
        {
          key: 'liquidity',
          label: 'Liquidity',
          value: 2,
          display: '2.00',
          score: 90,
          weight: 0.25,
          contribution: 22.5,
          explanation: 'ok',
        },
      ],
      method: 'Weighted bands',
    });
  },
  classify: () => Promise.reject(new Error('not used')),
};

describe('intelligence: forecast, anomalies, health score, alerts, jobs (e2e)', () => {
  let t: TestApp;
  let owner: TestUser;
  let biz: Awaited<ReturnType<typeof createBusiness>>;
  let a: Record<string, string>;
  let rentEntryId: string;
  let openInvoiceId: string;
  let customerId: string;
  const url = (p: string) => `/api/v1/businesses/${biz.id}${p}`;
  const get = async (p: string, status = 200) =>
    (await t.http.get(url(p)).set(owner.auth).expect(status)).body as Json;
  const post = async (p: string, body: object = {}, status = 201) =>
    (await t.http.post(url(p)).set(owner.auth).send(body).expect(status)).body as Json;

  beforeAll(async () => {
    t = await createTestApp({ intelligence: client });
    owner = await registerUser(t.http);
    biz = await createBusiness(t.http, owner, { name: 'Intel Test Cafe' });
    a = biz.accounts;

    await post(
      '/journal-entries',
      entry(
        day(-60),
        [
          [a['1100']!, '1000000.00', '0'],
          [a['3000']!, '0', '1000000.00'],
        ],
        'Capital',
      ),
    );
    for (let i = 1; i <= 5; i++) {
      await post(
        '/journal-entries',
        entry(
          day(-i),
          [
            [a['1000']!, '30000.00', '0'],
            [a['4000']!, '0', '30000.00'],
          ],
          'Cash sales',
        ),
      );
    }
    const rent = await post('/expenses', {
      date: day(-3),
      description: 'Shop rent',
      total: '150000.00',
      accountId: a['6100'],
      paidFromAccountId: a['1100'],
      method: 'BANK_TRANSFER',
    });
    rentEntryId = rent.journalEntryId as string;

    const customer = await post('/customers', { name: 'Hill Hotel', paymentTermsDays: 30 });
    customerId = customer.id as string;
    const line = {
      description: 'Catering',
      quantity: '1',
      unitPrice: '80000.00',
      accountId: a['4000'],
    };
    // Paid 5 days after its due date (day -40 + 30 = day -10, paid day -5).
    const paid = await post('/invoices', { customerId, issueDate: day(-40), lines: [line] });
    await post(`/invoices/${paid.id}/issue`, {}, 200);
    await post('/payments', {
      direction: 'RECEIVED',
      date: day(-5),
      amount: '80000.00',
      accountId: a['1100'],
      method: 'BANK_TRANSFER',
      customerId,
      allocations: [{ invoiceId: paid.id, amount: '80000.00' }],
    });
    const open = await post('/invoices', { customerId, issueDate: day(-2), lines: [line] });
    await post(`/invoices/${open.id}/issue`, {}, 200);
    openInvoiceId = open.id as string;
  });

  afterAll(() => t.close());

  it('builds the forecast input from the ledger without double counting', async () => {
    const res = await post('/intelligence/forecast', { horizonDays: 60, minCash: '25000' }, 200);
    const req = fake.forecasts.at(-1)!;

    // Cash + bank: 1,000,000 + 5 x 30,000 - 150,000 + 80,000 received.
    expect(req.openingCash).toBe('1080000.00');
    expect(req.asOf).toBe(today);
    expect(req.horizonDays).toBe(60);
    expect(req.threshold).toBe('25000.00');
    expect(req.history).toHaveLength(365);
    const hist = new Map(req.history.map((h) => [h.date, h.net]));
    expect(hist.get(day(-1))).toBe('30000.00');
    expect(hist.get(day(-3))).toBe('-120000.00'); // sales 30,000 - rent 150,000
    // The invoice payment is a known AR flow, not part of the history.
    expect(hist.get(day(-5))).toBe('30000.00');

    expect(req.receivables).toEqual([
      expect.objectContaining({
        id: openInvoiceId,
        customerId,
        balance: '80000.00',
        dueDate: day(28),
      }),
    ]);
    expect(req.customerDelays).toEqual({ [customerId]: [5] });

    expect(res.model).toBe('weekday_average');
    expect(res.inputHash).toMatch(/^[0-9a-f]{64}$/);
    expect(res.openingCash).toBe('1080000.00');
    expect(res.history).toHaveLength(60);
    expect(res.history.at(-1).balance).toBe('1080000.00');

    const latest = await get('/intelligence/forecast/latest');
    expect(latest.id).toBe(res.id);
  });

  it('keeps one shortfall alert, refreshed and resolved by later forecasts', async () => {
    let alerts = (await get('/alerts?type=CASH_SHORTFALL')) as unknown as Json[];
    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toMatchObject({
      status: 'OPEN',
      severity: 'critical',
      title: 'Cash is forecast to run short',
    });

    await post('/intelligence/forecast', {}, 200);
    alerts = (await get('/alerts?type=CASH_SHORTFALL')) as unknown as Json[];
    expect(alerts).toHaveLength(1);

    fake.shortfall = false;
    await post('/intelligence/forecast', {}, 200);
    alerts = (await get('/alerts?type=CASH_SHORTFALL')) as unknown as Json[];
    expect(alerts).toHaveLength(1);
    expect(alerts[0]!.status).toBe('RESOLVED');
  });

  it('sends payments by category and daily sales to the anomaly engine', async () => {
    fake.flags = [];
    const res = await post('/intelligence/anomalies/scan', { windowDays: 30 }, 200);
    const req = fake.anomalyRequests.at(-1)!;
    expect(req.windowStart).toBe(day(-29));
    const rent = req.transactions.find((x) => x.id === rentEntryId)!;
    expect(rent).toMatchObject({
      category: '6100',
      amount: '150000.00',
      direction: 'OUT',
      date: day(-3),
    });
    // Only money out: sales and the customer payment are not "payments".
    expect(req.transactions.every((x) => x.direction === 'OUT')).toBe(true);
    expect(req.transactions).toHaveLength(1);
    expect(req.dailyRevenue.map((r) => r.amount)).toEqual([
      '30000.00',
      '30000.00',
      '30000.00',
      '30000.00',
      '30000.00',
    ]);
    expect(res).toMatchObject({ scanned: 1, flagged: 0, newAlerts: 0 });
  });

  it('turns flags into deduplicated alerts that can be dismissed and stay dismissed', async () => {
    fake.flags = [
      {
        id: rentEntryId,
        kind: 'DUPLICATE_PAYMENT',
        date: day(-3),
        severity: 'warning',
        score: 1,
        amount: '150000.00',
        reason: 'Same amount and payee',
        category: '6100',
        relatedId: null,
      },
      {
        id: `revenue:${day(-1)}`,
        kind: 'REVENUE_DROP',
        date: day(-1),
        severity: 'critical',
        score: 0.9,
        amount: '3000.00',
        reason: 'Sales were 10%',
        category: null,
        relatedId: null,
      },
    ];
    expect(await post('/intelligence/anomalies/scan', {}, 200)).toMatchObject({
      flagged: 2,
      newAlerts: 2,
    });
    expect(await post('/intelligence/anomalies/scan', {}, 200)).toMatchObject({
      flagged: 2,
      newAlerts: 0,
    });

    const alerts = (await get('/alerts?type=ANOMALY')) as unknown as Json[];
    expect(alerts).toHaveLength(2);
    const dup = alerts.find((x) => x.kind === 'DUPLICATE_PAYMENT')!;
    expect(dup).toMatchObject({
      title: 'Possible duplicate payment',
      entityType: 'journal_entry',
      entityId: rentEntryId,
      amount: '150000.00',
    });
    expect(alerts.find((x) => x.kind === 'REVENUE_DROP')!.entityId).toBeNull();

    const summary = await get('/alerts/summary');
    expect(summary).toEqual({ open: 2, critical: 1, warning: 1, info: 0 });

    const dismissed = (
      await t.http
        .patch(url(`/alerts/${dup.id}`))
        .set(owner.auth)
        .send({ status: 'DISMISSED', note: 'Two months paid' })
        .expect(200)
    ).body as Json;
    expect(dismissed).toMatchObject({ status: 'DISMISSED', note: 'Two months paid' });
    expect(dismissed.reviewedAt).toBeTruthy();

    await post('/intelligence/anomalies/scan', {}, 200);
    expect(
      ((await get('/alerts?status=OPEN&type=ANOMALY')) as unknown as Json[]).map((x) => x.kind),
    ).toEqual(['REVENUE_DROP']);

    const audit = await t.prisma.auditLog.findFirst({
      where: { businessId: biz.id, action: 'alert.reviewed' },
    });
    expect(audit?.entityId).toBe(dup.id);
  });

  it('computes health metrics from the statements and stores the score', async () => {
    const res = await post('/intelligence/health-score', {}, 200);
    const m = fake.healthRequests.at(-1)!.metrics;
    expect(m.currentAssets).toBe('1160000.00'); // cash 1,080,000 + AR 80,000
    expect(m.currentLiabilities).toBe('0.00');
    expect(m.revenue12m).toBe('310000.00'); // 150,000 cash sales + 2 x 80,000 invoices
    expect(m.netProfit12m).toBe('160000.00');
    expect(m.receivables).toBe('80000.00');
    expect(m.debt).toBe('0.00');
    expect(m.equity).toBe('1160000.00');
    expect(res).toMatchObject({ score: 72, grade: 'Healthy', method: 'Weighted bands' });
    expect((await get('/intelligence/health-score/latest')).id).toBe(res.id);
  });

  it('keeps intelligence data private to the business', async () => {
    const other = await registerUser(t.http, 'Other');
    await t.http.get(url('/alerts')).set(other.auth).expect(404);
    await t.http.post(url('/intelligence/forecast')).set(other.auth).send({}).expect(404);
  });

  it('runs queued work through the job queue with dedupe and retries', async () => {
    const jobs = t.app.get(JobsService);
    const queued = (await post('/intelligence/refresh', {}, 202)).jobs as Json[];
    expect(queued.map((j) => j.type)).toEqual([
      'recurring_run',
      'forecast',
      'anomaly_scan',
      'health_score',
    ]);
    // The same minute's refresh is deduplicated.
    const again = (await post('/intelligence/refresh', {}, 202)).jobs as Json[];
    expect(again.map((j) => j.id)).toEqual(queued.map((j) => j.id));

    await t.prisma.job.updateMany({
      where: { businessId: biz.id },
      data: { runAt: new Date(Date.now() - 1000) },
    });
    // Other suites may have left jobs queued in the shared test database; only ours are asserted.
    expect(await jobs.runPending()).toBeGreaterThanOrEqual(4);
    const done = (await get('/intelligence/jobs')) as unknown as Json[];
    expect(
      done.filter((j) => queued.some((q) => q.id === j.id)).every((j) => j.status === 'SUCCEEDED'),
    ).toBe(true);

    let calls = 0;
    jobs.register('flaky', () => {
      calls++;
      return calls < 2 ? Promise.reject(new Error('boom')) : Promise.resolve({ ok: true });
    });
    const job = await jobs.enqueue('flaky', biz.id, {}, { dedupeKey: 'x', maxAttempts: 2 });
    expect((await jobs.enqueue('flaky', biz.id, {}, { dedupeKey: 'x' })).id).toBe(job.id);
    await jobs.runPending();
    let row = await t.prisma.job.findUniqueOrThrow({ where: { id: job.id } });
    expect(row).toMatchObject({ status: 'QUEUED', attempts: 1, error: 'boom' });
    expect(row.runAt.getTime()).toBeGreaterThan(Date.now());

    await t.prisma.job.update({
      where: { id: job.id },
      data: { runAt: new Date(Date.now() - 1000) },
    });
    await jobs.runPending();
    row = await t.prisma.job.findUniqueOrThrow({ where: { id: job.id } });
    expect(row).toMatchObject({
      status: 'SUCCEEDED',
      attempts: 2,
      dedupeKey: null,
      result: { ok: true },
    });

    // A job left RUNNING by a dead worker is picked up again.
    const stuck = await jobs.enqueue('flaky', biz.id);
    await t.prisma.job.update({
      where: { id: stuck.id },
      data: { status: 'RUNNING', lockedAt: new Date(Date.now() - 20 * 60_000) },
    });
    await jobs.runPending();
    expect((await t.prisma.job.findUniqueOrThrow({ where: { id: stuck.id } })).status).toBe(
      'SUCCEEDED',
    );
  });
});
