import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import request from 'supertest';
import type TestAgent from 'supertest/lib/agent';
import { AppModule } from '../../src/app.module';
import { IntelligenceClient } from '../../src/intelligence/intelligence.client';
import { configureApp } from '../../src/bootstrap';
import { loadEnv } from '../../src/config/env';
import { PrismaService } from '../../src/prisma/prisma.service';

export interface TestApp {
  app: INestApplication;
  http: TestAgent;
  prisma: PrismaService;
  close: () => Promise<void>;
}

/** Default: the intelligence service is "down", so nothing depends on a Python process by accident. */
const unavailableIntelligence: Partial<IntelligenceClient> = {
  forecast: () => Promise.reject(new Error('intelligence service not available in tests')),
  anomalies: () => Promise.reject(new Error('intelligence service not available in tests')),
  classify: () => Promise.reject(new Error('intelligence service not available in tests')),
  healthScore: () => Promise.reject(new Error('intelligence service not available in tests')),
};

export async function createTestApp(
  opts: { intelligence?: Partial<IntelligenceClient> } = {},
): Promise<TestApp> {
  process.env.NODE_ENV = 'test';
  process.env.RATE_LIMIT_ENABLED ??= 'false';
  process.env.JWT_ACCESS_SECRET ??= 'test-access-secret-0123456789-abcdefghij';
  process.env.STORAGE_DIR ??= join(__dirname, '..', '..', '.test-storage');
  const env = loadEnv();

  const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(IntelligenceClient)
    .useValue(opts.intelligence ?? unavailableIntelligence)
    .compile();
  const app = moduleRef.createNestApplication({ logger: ['error'] });
  configureApp(app, env);
  await app.init();

  return {
    app,
    http: request(app.getHttpServer()),
    prisma: app.get(PrismaService),
    close: () => app.close(),
  };
}

export interface TestUser {
  id: string;
  email: string;
  token: string;
  /** Raw Set-Cookie header value(s) carrying the refresh token. */
  cookies: string[];
  auth: { Authorization: string };
}

export async function registerUser(http: TestAgent, name = 'Test User'): Promise<TestUser> {
  const email = `user-${randomUUID()}@example.lk`;
  const res = await http
    .post('/api/v1/auth/register')
    .send({ email, password: 'correct-horse-battery', fullName: name })
    .expect(201);
  const body = res.body as { user: { id: string }; accessToken: string };
  return {
    id: body.user.id,
    email,
    token: body.accessToken,
    cookies: setCookies(res.headers),
    auth: { Authorization: `Bearer ${body.accessToken}` },
  };
}

export async function createBusiness(
  http: TestAgent,
  owner: TestUser,
  data: Record<string, unknown> = {},
): Promise<{ id: string; accounts: Record<string, string> }> {
  const res = await http
    .post('/api/v1/businesses')
    .set(owner.auth)
    .send({ name: 'Lanka Cafe', type: 'RESTAURANT', ...data })
    .expect(201);
  const id = (res.body as { id: string }).id;
  const accounts = await http.get(`/api/v1/businesses/${id}/accounts`).set(owner.auth).expect(200);
  const byCode = Object.fromEntries(
    (accounts.body as Array<{ code: string; id: string }>).map((a) => [a.code, a.id]),
  );
  return { id, accounts: byCode };
}

export function setCookies(headers: Record<string, unknown>): string[] {
  const raw = headers['set-cookie'];
  return Array.isArray(raw) ? (raw as string[]) : typeof raw === 'string' ? [raw] : [];
}

/** "fs_rt=abc; Path=...; HttpOnly" -> "fs_rt=abc" for sending back as a Cookie header. */
export const cookiePair = (cookies: string[]): string =>
  cookies.map((c) => c.split(';')[0]).find((c) => c?.startsWith('fs_rt=')) ?? '';

export const entry = (
  date: string,
  lines: Array<[accountId: string, debit: string, credit: string]>,
  memo?: string,
) => ({
  date,
  ...(memo ? { memo } : {}),
  lines: lines.map(([accountId, debit, credit]) => ({
    accountId,
    ...(debit !== '0' ? { debit } : {}),
    ...(credit !== '0' ? { credit } : {}),
  })),
});
