import { z } from 'zod';

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  API_PORT: z.coerce.number().int().positive().default(4000),
  DATABASE_URL: z.url(),
  REDIS_URL: z.url().default('redis://localhost:6380'),
  WEB_ORIGIN: z.url().default('http://localhost:3100'),
  INTELLIGENCE_URL: z.url().default('http://localhost:8000'),
  JWT_ACCESS_SECRET: z.string().min(32),
  /** Access tokens are short-lived; the refresh cookie renews them. */
  ACCESS_TOKEN_TTL_SECONDS: z.coerce.number().int().min(60).max(3600).default(900),
  REFRESH_TOKEN_TTL_DAYS: z.coerce.number().int().min(1).max(90).default(30),
  /** Global per-IP request limit. Auth endpoints have their own stricter limits. */
  RATE_LIMIT_PER_MINUTE: z.coerce.number().int().min(10).default(300),
  /** Where uploaded receipts are stored (relative to the API working directory). */
  STORAGE_DIR: z.string().min(1).default('storage'),
  /** Shared secret sent as X-Service-Token to the intelligence service (set the same INTEL_SERVICE_TOKEN there). */
  INTELLIGENCE_SERVICE_TOKEN: z.string().min(16).optional(),
  INTELLIGENCE_TIMEOUT_MS: z.coerce.number().int().min(500).max(180000).default(60000),
  /** Run the background job worker and nightly scheduler in this process. */
  JOBS_ENABLED: z
    .enum(['true', 'false'])
    .transform((v) => v === 'true')
    .optional(),
  /** SMTP connection for outgoing email. Unset: emails are written to STORAGE_DIR/outbox as .eml files. */
  SMTP_URL: z.url().optional(),
  EMAIL_FROM: z.string().min(3).default('FinSight SME <reports@finsight.local>'),
  /**
   * Which proxies to trust for the client IP (Express `trust proxy`). Behind the production reverse
   * proxy in another container use `uniquelocal`, or every visitor shares the proxy's IP and its rate limit.
   */
  TRUST_PROXY: z.string().min(1).default('loopback'),
  /** Public "Try the demo" button: POST /auth/demo creates a visitor with a seeded sandbox business. */
  DEMO_ENABLED: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),
  /** Per-IP rate limiting (on by default; the e2e helper turns it off except in the rate-limit tests). */
  RATE_LIMIT_ENABLED: z
    .enum(['true', 'false'])
    .default('true')
    .transform((v) => v === 'true'),
  /** Serve Swagger UI at /docs and the OpenAPI JSON at /docs-json (default: on, except in production). */
  DOCS_ENABLED: z
    .enum(['true', 'false'])
    .transform((v) => v === 'true')
    .optional(),
  JOBS_POLL_MS: z.coerce.number().int().min(250).default(2000),
});

export type Env = z.infer<typeof envSchema>;

export const ENV = Symbol('ENV');

/** Fail fast on startup with a readable message if configuration is invalid. */
export function loadEnv(source: NodeJS.ProcessEnv = process.env): Env {
  const parsed = envSchema.safeParse(source);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `  - ${i.path.join('.')}: ${i.message}`);
    throw new Error(`Invalid environment configuration:\n${issues.join('\n')}`);
  }
  return parsed.data;
}
