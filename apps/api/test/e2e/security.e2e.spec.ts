/**
 * Security suite (Phase 7): tries to break access instead of checking the happy path.
 *
 * Every route is *discovered* from the Nest metadata, so a route added later is
 * covered automatically:
 *  - every business route declares a permission (static check: nothing is left open);
 *  - without a token, every non-public route answers 401;
 *  - an authenticated non-member gets 404 on every business route (IDs cannot be probed);
 *  - every role that lacks a route's permission gets 403, every role that has it does not.
 *
 * Plus forged and expired tokens, IDs from another business, mass assignment,
 * rate limits, security headers, error hygiene and the OpenAPI document.
 */
import { RequestMethod } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { ModulesContainer } from '@nestjs/core';
import { can, type Permission, type Role } from '@finsight/shared';
import { createHmac, randomUUID } from 'node:crypto';
import { IS_PUBLIC, REQUIRED_PERMISSION } from '../../src/common/request-context';
import {
  createBusiness,
  createTestApp,
  registerUser,
  type TestApp,
  type TestUser,
} from '../helpers/app';

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

interface Route {
  method: 'get' | 'post' | 'put' | 'patch' | 'delete';
  path: string;
  isPublic: boolean;
  permission?: Permission;
}

function discoverRoutes(t: TestApp): Route[] {
  const routes: Route[] = [];
  for (const mod of t.app.get(ModulesContainer).values()) {
    for (const wrapper of mod.controllers.values()) {
      const cls = wrapper.metatype as (new (...a: unknown[]) => unknown) | null;
      if (!cls) continue;
      const base = (Reflect.getMetadata(PATH_METADATA, cls) as string | undefined) ?? '';
      for (const name of Object.getOwnPropertyNames(cls.prototype)) {
        const handler = (cls.prototype as Record<string, unknown>)[name];
        if (name === 'constructor' || typeof handler !== 'function') continue;
        const sub = Reflect.getMetadata(PATH_METADATA, handler) as string | undefined;
        if (sub === undefined) continue;
        const verb = (
          RequestMethod[Reflect.getMetadata(METHOD_METADATA, handler) as number] ?? 'GET'
        ).toLowerCase();
        routes.push({
          method: verb as Route['method'],
          path: `/${[base, sub].filter((p) => p && p !== '/').join('/')}`.replace(/\/+/g, '/'),
          isPublic: Boolean(
            Reflect.getMetadata(IS_PUBLIC, handler) ?? Reflect.getMetadata(IS_PUBLIC, cls),
          ),
          permission: (Reflect.getMetadata(REQUIRED_PERMISSION, handler) ??
            Reflect.getMetadata(REQUIRED_PERMISSION, cls)) as Permission | undefined,
        });
      }
    }
  }
  return routes;
}

const isBusinessRoute = (r: Route) => r.path.includes(':businessId');

function concrete(r: Route, businessId: string): string {
  const path = r.path.replace(':businessId', businessId).replace(/:[A-Za-z]+/g, () => randomUUID());
  return r.path.startsWith('/health') ? path : `/api/v1${path}`;
}

const b64 = (v: object) => Buffer.from(JSON.stringify(v)).toString('base64url');
function jwt(payload: object, secret: string, header: object = { alg: 'HS256', typ: 'JWT' }) {
  const unsigned = `${b64(header)}.${b64(payload)}`;
  return `${unsigned}.${createHmac('sha256', secret).update(unsigned).digest('base64url')}`;
}

describe('security (e2e)', () => {
  let t: TestApp;
  let routes: Route[];
  let owner: TestUser;
  let outsider: TestUser;
  const members: Partial<Record<Role, TestUser>> = {};
  let biz: Awaited<ReturnType<typeof createBusiness>>;
  const previousLimit = process.env.RATE_LIMIT_PER_MINUTE;

  beforeAll(async () => {
    process.env.RATE_LIMIT_PER_MINUTE = '100000'; // hundreds of probes; the limit itself is tested below
    t = await createTestApp();
    routes = discoverRoutes(t);
    owner = await registerUser(t.http, 'Owner');
    outsider = await registerUser(t.http, 'Outsider');
    biz = await createBusiness(t.http, owner, { name: 'Fortress Traders' });
    for (const role of ['ACCOUNTANT', 'STAFF', 'VIEWER'] as const) {
      const u = await registerUser(t.http, role);
      await t.http
        .post(`/api/v1/businesses/${biz.id}/members`)
        .set(owner.auth)
        .send({ email: u.email, role })
        .expect(201);
      members[role] = u;
    }
  });

  afterAll(async () => {
    await t.close();
    if (previousLimit === undefined) delete process.env.RATE_LIMIT_PER_MINUTE;
    else process.env.RATE_LIMIT_PER_MINUTE = previousLimit;
  });

  describe('every route, discovered from the application', () => {
    it('finds the whole API', () => {
      expect(routes.length).toBeGreaterThan(80);
      expect(routes.filter(isBusinessRoute).length).toBeGreaterThan(70);
    });

    it('leaves no business route without a permission and no business route public', () => {
      const open = routes.filter((r) => isBusinessRoute(r) && (!r.permission || r.isPublic));
      expect(open.map((r) => `${r.method.toUpperCase()} ${r.path}`)).toEqual([]);
    });

    it('lists the only public routes, and nothing else is public', () => {
      const pub = routes
        .filter((r) => r.isPublic)
        .map((r) => `${r.method.toUpperCase()} ${r.path}`)
        .sort();
      expect(pub).toEqual([
        'GET /health/live',
        'GET /health/ready',
        'POST /auth/demo',
        'POST /auth/login',
        'POST /auth/logout',
        'POST /auth/refresh',
        'POST /auth/register',
      ]);
    });

    it('answers 401 without a token on every non-public route', async () => {
      const failures: string[] = [];
      for (const r of routes.filter((x) => !x.isPublic)) {
        const res = await t.http[r.method](concrete(r, biz.id)).send({});
        if (res.status !== 401)
          failures.push(`${r.method.toUpperCase()} ${r.path} -> ${res.status}`);
      }
      expect(failures).toEqual([]);
    });

    it('answers 404 to an authenticated outsider on every business route', async () => {
      const failures: string[] = [];
      for (const r of routes.filter(isBusinessRoute)) {
        const res = await t.http[r.method](concrete(r, biz.id)).set(outsider.auth).send({});
        if (res.status !== 404 || (res.body as Json).error?.code !== 'BUSINESS_NOT_FOUND') {
          failures.push(`${r.method.toUpperCase()} ${r.path} -> ${res.status}`);
        }
      }
      expect(failures).toEqual([]);
    });

    it('gives 403 to every role without the permission, and never to a role with it', async () => {
      const failures: string[] = [];
      let checked = 0;
      for (const r of routes.filter(isBusinessRoute)) {
        for (const role of ['ACCOUNTANT', 'STAFF', 'VIEWER'] as const) {
          const allowed = can(role, r.permission!);
          const res = await t.http[r.method](concrete(r, biz.id)).set(members[role]!.auth).send({});
          checked++;
          if (allowed ? res.status === 403 || res.status === 401 : res.status !== 403) {
            failures.push(
              `${role} ${r.method.toUpperCase()} ${r.path} (${r.permission}) -> ${res.status}`,
            );
          }
        }
      }
      expect(checked).toBeGreaterThan(200);
      expect(failures).toEqual([]);
    });
  });

  describe('tokens', () => {
    const secret = () => process.env.JWT_ACCESS_SECRET!;
    const me = (token: string) =>
      t.http.get('/api/v1/auth/me').set('Authorization', `Bearer ${token}`);
    const claims = () => ({
      sub: owner.id,
      email: owner.email,
      typ: 'access',
      iat: Math.floor(Date.now() / 1000),
      exp: Math.floor(Date.now() / 1000) + 600,
    });

    it('accepts a correctly signed token (control)', async () => {
      await me(jwt(claims(), secret())).expect(200);
    });

    it('rejects alg=none, a wrong secret, an expired token, a refresh-type token and garbage', async () => {
      const unsigned = `${b64({ alg: 'none', typ: 'JWT' })}.${b64(claims())}.`;
      for (const token of [
        unsigned,
        jwt(claims(), 'not-the-secret-0123456789-abcdefghijkl'),
        jwt({ ...claims(), exp: Math.floor(Date.now() / 1000) - 5 }, secret()),
        jwt({ ...claims(), typ: 'refresh' }, secret()),
        jwt(claims(), secret(), { alg: 'HS512', typ: 'JWT' }),
        'not.a.jwt',
      ]) {
        const res = await me(token).expect(401);
        expect((res.body as Json).error.code).toBe('INVALID_TOKEN');
      }
    });

    it('does not let a valid token for one user act as another', async () => {
      // Re-signing is impossible without the secret; swapping the payload breaks the signature.
      const [h, , s] = owner.token.split('.');
      const forged = `${h}.${b64({ ...claims(), sub: outsider.id })}.${s}`;
      await me(forged).expect(401);
    });
  });

  describe('data from another business', () => {
    let other: Awaited<ReturnType<typeof createBusiness>>;
    beforeAll(async () => {
      other = await createBusiness(t.http, owner, { name: 'Second Shop' });
    });

    it('cannot be read or changed through this business, even by the owner of both', async () => {
      const cust = (
        await t.http
          .post(`/api/v1/businesses/${other.id}/customers`)
          .set(owner.auth)
          .send({ name: 'Elsewhere Ltd' })
          .expect(201)
      ).body as Json;
      const scen = (
        await t.http
          .post(`/api/v1/businesses/${other.id}/scenarios`)
          .set(owner.auth)
          .send({ name: 'Theirs', adjustments: [] })
          .expect(201)
      ).body as Json;
      const base = `/api/v1/businesses/${biz.id}`;
      await t.http.get(`${base}/customers/${cust.id}`).set(owner.auth).expect(404);
      await t.http
        .patch(`${base}/customers/${cust.id}`)
        .set(owner.auth)
        .send({ name: 'Hijacked' })
        .expect(404);
      await t.http.get(`${base}/scenarios/${scen.id}`).set(owner.auth).expect(404);
      await t.http.delete(`${base}/scenarios/${scen.id}`).set(owner.auth).expect(404);
      const still = (
        await t.http
          .get(`/api/v1/businesses/${other.id}/customers/${cust.id}`)
          .set(owner.auth)
          .expect(200)
      ).body as Json;
      expect(still.name).toBe('Elsewhere Ltd');
    });

    it('ignores a businessId smuggled into the body (no mass assignment)', async () => {
      const res = (
        await t.http
          .post(`/api/v1/businesses/${biz.id}/customers`)
          .set(owner.auth)
          .send({ name: 'Smuggler', businessId: other.id })
          .expect(201)
      ).body as Json;
      const row = await t.prisma.customer.findUniqueOrThrow({ where: { id: res.id as string } });
      expect(row.businessId).toBe(biz.id);
    });

    it('does not let a member promote themselves', async () => {
      const list = (
        await t.http.get(`/api/v1/businesses/${biz.id}/members`).set(owner.auth).expect(200)
      ).body as Json[];
      const acc = list.find(
        (m) => m.user?.email === members.ACCOUNTANT!.email || m.email === members.ACCOUNTANT!.email,
      );
      expect(acc).toBeDefined();
      await t.http
        .patch(`/api/v1/businesses/${biz.id}/members/${acc!.id}`)
        .set(members.ACCOUNTANT!.auth)
        .send({ role: 'OWNER' })
        .expect(403);
    });
  });

  describe('HTTP hygiene', () => {
    it('sends security headers and no framework fingerprint', async () => {
      const res = await t.http.get('/health/live').expect(200);
      expect(res.headers['x-content-type-options']).toBe('nosniff');
      expect(res.headers['x-frame-options']).toBe('SAMEORIGIN');
      expect(res.headers['strict-transport-security']).toBeDefined();
      expect(res.headers['content-security-policy']).toBeDefined();
      expect(res.headers['x-powered-by']).toBeUndefined();
    });

    it('only allows the web origin in CORS', async () => {
      const ok = await t.http
        .options('/api/v1/auth/me')
        .set('Origin', 'http://localhost:3100')
        .set('Access-Control-Request-Method', 'GET');
      expect(ok.headers['access-control-allow-origin']).toBe('http://localhost:3100');
      const evil = await t.http
        .options('/api/v1/auth/me')
        .set('Origin', 'https://evil.example')
        .set('Access-Control-Request-Method', 'GET');
      // The allowed origin is a fixed value, never the caller's: a browser on another site is refused.
      expect(evil.headers['access-control-allow-origin']).not.toBe('https://evil.example');
      expect(evil.headers['access-control-allow-origin']).toBe('http://localhost:3100');
    });

    it('returns the error envelope without stack traces or SQL for bad input', async () => {
      const res = await t.http
        .get(`/api/v1/businesses/${biz.id}/journal-entries?limit=abc`)
        .set(owner.auth);
      expect(res.status).toBe(400);
      const text = JSON.stringify(res.body);
      expect(text).not.toMatch(/at \w+ \(|node_modules|SELECT |prisma/i);
      expect((res.body as Json).error.code).toBe('VALIDATION_FAILED');
    });

    it('publishes an OpenAPI document that covers every route and declares bearer auth', async () => {
      const res = await t.http.get('/docs-json').expect(200);
      const doc = res.body as Json;
      expect(doc.components.securitySchemes.bearer).toMatchObject({
        type: 'http',
        scheme: 'bearer',
      });
      const documented = new Set(
        Object.entries(doc.paths as Record<string, Record<string, unknown>>).flatMap(([p, ops]) =>
          Object.keys(ops).map(
            (m) => `${m} ${p.replace(/\{(\w+)\}/g, ':$1').replace(/^\/api\/v1/, '')}`,
          ),
        ),
      );
      const missing = routes.map((r) => `${r.method} ${r.path}`).filter((k) => !documented.has(k));
      expect(missing).toEqual([]);
    });
  });
});

describe('rate limiting (e2e)', () => {
  let t: TestApp;
  const previous = process.env.RATE_LIMIT_PER_MINUTE;
  beforeAll(async () => {
    process.env.RATE_LIMIT_PER_MINUTE = '10'; // the smallest limit the config accepts
    process.env.RATE_LIMIT_ENABLED = 'true';
    t = await createTestApp();
  });
  afterAll(async () => {
    await t.close();
    process.env.RATE_LIMIT_ENABLED = 'false';
    if (previous === undefined) delete process.env.RATE_LIMIT_PER_MINUTE;
    else process.env.RATE_LIMIT_PER_MINUTE = previous;
  });

  it('limits login attempts per minute and says when to retry', async () => {
    const statuses: number[] = [];
    let retryAfter: string | undefined;
    for (let i = 0; i < 12; i++) {
      const res = await t.http
        .post('/api/v1/auth/login')
        .send({ email: 'nobody@example.lk', password: 'wrong-password-123' });
      statuses.push(res.status);
      if (res.status === 429) retryAfter = res.headers['retry-after'] as string | undefined;
    }
    expect(statuses.filter((s) => s === 401).length).toBeLessThanOrEqual(10);
    expect(statuses.at(-1)).toBe(429);
    expect(Number(retryAfter)).toBeGreaterThan(0);
  });

  it('applies the global per-IP limit to every route', async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 12; i++) statuses.push((await t.http.get('/api/v1/auth/me')).status);
    expect(statuses).toContain(429);
  });
});
