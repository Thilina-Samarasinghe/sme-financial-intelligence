/**
 * Scenarios API: what the simulator is sent (baseline input, a year of cash
 * sales, validated adjustments), reuse of a stored forecast as the baseline
 * when the inputs are identical, saved scenarios and their permissions.
 */
import { addDays, type ForecastResult } from '@finsight/shared';
import { todayIn } from '../../src/common/format';
import type {
  ForecastRequest,
  IntelligenceClient,
  ScenarioRequest,
} from '../../src/intelligence/intelligence.client';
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

const scenarioRequests: ScenarioRequest[] = [];

const result = (req: ForecastRequest): ForecastResult => {
  const d = {
    date: day(1),
    p10: '0.00',
    p50: '100.00',
    p90: '200.00',
    known: '0.00',
    unscheduled: '0.00',
  };
  return {
    asOf: req.asOf,
    model: 'sarima',
    daily: [d],
    horizons: [{ days: 30, p10: '0.00', p50: '100.00', p90: '200.00' }],
    lowest: d,
    expectedCollections: [],
    alerts: [],
    backtest: { horizonDays: 30, origins: 12, candidates: [], coverage80: 0.8 },
    notes: [],
  };
};

const client: Partial<IntelligenceClient> = {
  forecast: (req) => Promise.resolve(result(req)),
  scenario: (req) => {
    scenarioRequests.push(req);
    const baseline = req.baseline ?? result(req.base);
    return Promise.resolve({
      baseline,
      daily: baseline.daily,
      horizons: baseline.horizons,
      lowest: baseline.lowest,
      alerts: [],
      impact: [
        { days: 30, baselineP50: '100.00', scenarioP50: '-91900.00', difference: '-92000.00' },
      ],
      effects: req.adjustments.map((a, index) => ({
        index,
        label: a.label,
        total: '-92000.00',
        description: 'x',
      })),
      notes: [],
    });
  },
  classify: () => Promise.reject(new Error('not used')),
};

describe('scenarios (e2e)', () => {
  let t: TestApp;
  let owner: TestUser;
  let biz: Awaited<ReturnType<typeof createBusiness>>;
  const url = (p: string) => `/api/v1/businesses/${biz.id}${p}`;
  const send = async (method: 'post' | 'put' | 'delete', p: string, body: object, status: number) =>
    (await t.http[method](url(p)).set(owner.auth).send(body).expect(status)).body as Json;

  const hire = { type: 'new_hire', monthlySalary: '80000.00', startDate: day(5) };

  beforeAll(async () => {
    t = await createTestApp({ intelligence: client });
    owner = await registerUser(t.http);
    biz = await createBusiness(t.http, owner, { name: 'Scenario Cafe' });
    const a = biz.accounts;
    await send(
      'post',
      '/journal-entries',
      entry(
        day(-30),
        [
          [a['1100']!, '500000.00', '0'],
          [a['3000']!, '0', '500000.00'],
        ],
        'Capital',
      ),
      201,
    );
    for (const n of [1, 2, 8]) {
      await send(
        'post',
        '/journal-entries',
        entry(
          day(-n),
          [
            [a['1000']!, '25000.00', '0'],
            [a['4000']!, '0', '25000.00'],
          ],
          'Cash sales',
        ),
        201,
      );
    }
  });

  afterAll(() => t.close());

  it('sends the baseline input, a year of cash sales and validated adjustments', async () => {
    const res = await send(
      'post',
      '/scenarios/run',
      { adjustments: [hire], minCash: '100000' },
      200,
    );
    const req = scenarioRequests.at(-1)!;
    expect(req.base.openingCash).toBe('575000.00');
    expect(req.base.threshold).toBe('100000.00');
    expect(req.salesHistory).toEqual([
      { date: day(-8), net: '25000.00' },
      { date: day(-2), net: '25000.00' },
      { date: day(-1), net: '25000.00' },
    ]);
    // Defaults filled in by the shared schema.
    expect(req.adjustments).toEqual([{ ...hire, label: 'New employee', dayOfMonth: 25 }]);
    expect(req.baseline).toBeUndefined();
    expect(res).toMatchObject({ asOf: today, openingCash: '575000.00', baselineReused: false });
    expect(res.effects[0]).toMatchObject({ label: 'New employee', total: '-92000.00' });
  });

  it('reuses a stored forecast for identical inputs instead of refitting', async () => {
    await send('post', '/intelligence/forecast', { horizonDays: 90, minCash: '0' }, 200);
    const res = await send('post', '/scenarios/run', { adjustments: [hire] }, 200);
    expect(res.baselineReused).toBe(true);
    expect(scenarioRequests.at(-1)!.baseline?.model).toBe('sarima');
    // A different threshold is a different input: no reuse.
    expect(
      (await send('post', '/scenarios/run', { adjustments: [hire], minCash: '1' }, 200))
        .baselineReused,
    ).toBe(false);
  });

  it('rejects invalid adjustments', async () => {
    await send(
      'post',
      '/scenarios/run',
      { adjustments: [{ type: 'new_hire', monthlySalary: '-5' }] },
      400,
    );
    await send(
      'post',
      '/scenarios/run',
      { adjustments: [{ type: 'sales_change', percent: -150 }] },
      400,
    );
    await send('post', '/scenarios/run', { adjustments: [{ type: 'lottery_win' }] }, 400);
  });

  it('saves, renames, lists and deletes scenarios with an audit trail', async () => {
    const s = await send(
      'post',
      '/scenarios',
      { name: 'Hire a barista', adjustments: [hire] },
      201,
    );
    await send('post', '/scenarios', { name: 'Hire a barista', adjustments: [] }, 409);
    const u = await send(
      'put',
      `/scenarios/${s.id}`,
      {
        name: 'Barista + slow season',
        adjustments: [hire, { type: 'sales_change', percent: -20 }],
      },
      200,
    );
    expect(u.adjustments).toHaveLength(2);
    const list = (await t.http.get(url('/scenarios')).set(owner.auth).expect(200)).body as Json[];
    expect(list.map((x) => x.name)).toEqual(['Barista + slow season']);
    await send('delete', `/scenarios/${s.id}`, {}, 204);
    await t.http
      .get(url(`/scenarios/${s.id}`))
      .set(owner.auth)
      .expect(404);
    const actions = (
      await t.prisma.auditLog.findMany({
        where: { businessId: biz.id, entityType: 'scenario' },
        orderBy: { createdAt: 'asc' },
      })
    ).map((x) => x.action);
    expect(actions).toEqual(['scenario.created', 'scenario.updated', 'scenario.deleted']);
  });

  it('keeps scenarios private to the business', async () => {
    const other = await registerUser(t.http, 'Other');
    await t.http.get(url('/scenarios')).set(other.auth).expect(404);
    await t.http.post(url('/scenarios/run')).set(other.auth).send({ adjustments: [] }).expect(404);
  });
});
