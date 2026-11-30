import { defineConfig, devices } from '@playwright/test';

/**
 * The golden path runs against the real stack: Next.js -> NestJS -> Postgres
 * (PGlite in memory, fresh every run), with the real migrations.
 *
 * Ports are separate from the dev stack (3100/4000/5444) so a running dev
 * environment never collides with the test run.
 *
 * Browser: in CI Playwright's Chromium (`playwright install chromium`); locally the
 * installed Google Chrome (`channel: 'chrome'`), so nothing is downloaded.
 */
const CI = Boolean(process.env.CI);
/** Media runs (SHOTS=1) also start the Python engines and the job worker, so forecasts and alerts exist. */
const SHOTS = Boolean(process.env.SHOTS);
const INTEL_PORT = 8100;
const DB_PORT = 5446;
const API_PORT = 4100;
const WEB_PORT = 3200;
const api = `http://localhost:${API_PORT}`;
const web = `http://localhost:${WEB_PORT}`;
const DATABASE_URL = `postgresql://postgres:postgres@localhost:${DB_PORT}/postgres?sslmode=disable&pgbouncer=true&connection_limit=1`;

export default defineConfig({
  testDir: './tests',
  timeout: 90_000,
  expect: { timeout: 15_000 },
  fullyParallel: false,
  workers: 1,
  retries: CI ? 1 : 0,
  reporter: CI
    ? [['github'], ['html', { open: 'never' }]]
    : [['list'], ['html', { open: 'never' }]],
  use: {
    baseURL: web,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    ...devices['Desktop Chrome'],
    ...(CI ? {} : { channel: 'chrome' }),
  },
  webServer: [
    ...(SHOTS
      ? [
          {
            name: 'intelligence',
            command: `uv run uvicorn app.main:app --port ${INTEL_PORT}`,
            cwd: '../../services/intelligence',
            url: `http://localhost:${INTEL_PORT}/health`,
            reuseExistingServer: false,
            timeout: 120_000,
          },
        ]
      : []),
    {
      name: 'database',
      command: `pnpm --filter @finsight/api exec pglite-server --port=${DB_PORT} --max-connections=4`,
      cwd: '../..',
      port: DB_PORT,
      reuseExistingServer: false,
      timeout: 60_000,
    },
    {
      name: 'api',
      command: 'pnpm exec prisma migrate deploy && node dist/main.js',
      cwd: '../api',
      url: `${api}/health/live`,
      reuseExistingServer: false,
      timeout: 120_000,
      env: {
        DATABASE_URL,
        API_PORT: String(API_PORT),
        WEB_ORIGIN: web,
        JWT_ACCESS_SECRET: 'e2e-access-secret-0123456789-abcdefghijkl',
        JOBS_ENABLED: SHOTS ? 'true' : 'false',
        JOBS_POLL_MS: '1000',
        INTELLIGENCE_URL: `http://localhost:${INTEL_PORT}`,
        RATE_LIMIT_ENABLED: 'false',
        DEMO_ENABLED: 'true',
        STORAGE_DIR: '.e2e-storage',
      },
    },
    {
      name: 'web',
      // CI runs the production build; locally the dev server (no build needed).
      command: CI
        ? `pnpm exec next start --port ${WEB_PORT}`
        : `pnpm exec next dev --port ${WEB_PORT}`,
      cwd: '../web',
      url: web,
      reuseExistingServer: false,
      timeout: 180_000,
      env: { NEXT_PUBLIC_API_URL: api, NEXT_PUBLIC_DEMO_ENABLED: 'true' },
    },
  ],
});
