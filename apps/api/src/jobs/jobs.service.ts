import { Inject, Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { Prisma, type Job } from '@prisma/client';
import { ENV, type Env } from '../config/env';
import { PrismaService } from '../prisma/prisma.service';

export type JobHandler = (job: {
  id: string;
  type: string;
  businessId: string | null;
  payload: Prisma.JsonValue;
  attempts: number;
}) => Promise<unknown>;

const STALE_MINUTES = 15;
const BACKOFF_SECONDS = 30;
/** How often the scheduler checks whether tonight's run has been queued. */
const SCHEDULE_EVERY_MS = 10 * 60 * 1000;

/**
 * Postgres-backed job queue (ADR 0008).
 *
 * - claim: one UPDATE ... WHERE id = (SELECT ... FOR UPDATE SKIP LOCKED LIMIT 1), so any number of
 *   workers can poll without taking the same job;
 * - retries with exponential backoff (30 s, 60 s, ...), then FAILED with the error kept;
 * - a job left RUNNING by a crashed worker is requeued after 15 minutes;
 * - `dedupeKey` (unique while the job is queued/running) stops the same work being queued twice.
 */
@Injectable()
export class JobsService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(JobsService.name);
  private readonly handlers = new Map<string, JobHandler>();
  private timers: NodeJS.Timeout[] = [];
  private busy = false;

  constructor(
    private readonly prisma: PrismaService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  register(type: string, handler: JobHandler): void {
    this.handlers.set(type, handler);
  }

  onModuleInit(): void {
    const enabled = this.env.JOBS_ENABLED ?? this.env.NODE_ENV !== 'test';
    if (!enabled) return;
    this.timers.push(setInterval(() => void this.tick(), this.env.JOBS_POLL_MS));
    this.timers.push(setInterval(() => void this.scheduleNightly(), SCHEDULE_EVERY_MS));
    setTimeout(() => void this.scheduleNightly(), 5_000).unref();
    this.logger.log(`Job worker started (poll every ${this.env.JOBS_POLL_MS} ms)`);
  }

  onModuleDestroy(): void {
    for (const t of this.timers) clearInterval(t);
    this.timers = [];
  }

  async enqueue(
    type: string,
    businessId: string | null,
    payload: Record<string, unknown> = {},
    opts: { dedupeKey?: string; runAt?: Date; maxAttempts?: number } = {},
  ): Promise<Job> {
    if (opts.dedupeKey && businessId === null) {
      // NULL business ids are distinct in a unique index: check explicitly for global jobs.
      const existing = await this.prisma.job.findFirst({
        where: { type, businessId: null, dedupeKey: opts.dedupeKey },
      });
      if (existing) return existing;
    }
    try {
      return await this.prisma.job.create({
        data: {
          type,
          businessId,
          payload: payload as Prisma.InputJsonValue,
          dedupeKey: opts.dedupeKey ?? null,
          runAt: opts.runAt ?? new Date(),
          maxAttempts: opts.maxAttempts ?? 3,
        },
      });
    } catch (e) {
      if (
        e instanceof Prisma.PrismaClientKnownRequestError &&
        e.code === 'P2002' &&
        opts.dedupeKey
      ) {
        return this.prisma.job.findFirstOrThrow({
          where: { type, businessId, dedupeKey: opts.dedupeKey },
        });
      }
      throw e;
    }
  }

  /** Runs due jobs until none are left (or `max` were run). Used by the worker and by tests. */
  async runPending(max = 100): Promise<number> {
    await this.prisma.$executeRaw`
      UPDATE jobs SET status = 'QUEUED', locked_at = NULL
      WHERE status = 'RUNNING' AND locked_at < now() - make_interval(mins => ${STALE_MINUTES}::int)`;
    let ran = 0;
    while (ran < max) {
      const [job] = await this.prisma.$queryRaw<
        Array<{
          id: string;
          type: string;
          business_id: string | null;
          payload: Prisma.JsonValue;
          attempts: number;
          max_attempts: number;
        }>
      >`
        UPDATE jobs SET status = 'RUNNING', locked_at = now(), started_at = now(), attempts = attempts + 1
        WHERE id = (
          SELECT id FROM jobs WHERE status = 'QUEUED' AND run_at <= now()
          ORDER BY run_at, created_at FOR UPDATE SKIP LOCKED LIMIT 1
        )
        RETURNING id, type, business_id, payload, attempts, max_attempts`;
      if (!job) break;
      ran++;
      await this.execute(job);
    }
    return ran;
  }

  private async execute(job: {
    id: string;
    type: string;
    business_id: string | null;
    payload: Prisma.JsonValue;
    attempts: number;
    max_attempts: number;
  }) {
    const handler = this.handlers.get(job.type);
    try {
      if (!handler) throw new Error(`No handler registered for job type "${job.type}"`);
      const result = await handler({
        id: job.id,
        type: job.type,
        businessId: job.business_id,
        payload: job.payload,
        attempts: job.attempts,
      });
      await this.prisma.job.update({
        where: { id: job.id },
        data: {
          status: 'SUCCEEDED',
          finishedAt: new Date(),
          lockedAt: null,
          dedupeKey: null,
          error: null,
          result:
            (JSON.parse(JSON.stringify(result ?? null)) as Prisma.InputJsonValue) ??
            Prisma.JsonNull,
        },
      });
    } catch (e) {
      const error = (e instanceof Error ? e.message : String(e)).slice(0, 2000);
      const retry = job.attempts < job.max_attempts;
      this.logger.warn(
        `Job ${job.type} ${job.id} failed (attempt ${job.attempts}/${job.max_attempts}): ${error}`,
      );
      await this.prisma.job.update({
        where: { id: job.id },
        data: retry
          ? {
              status: 'QUEUED',
              lockedAt: null,
              error,
              runAt: new Date(Date.now() + BACKOFF_SECONDS * 1000 * 2 ** (job.attempts - 1)),
            }
          : { status: 'FAILED', lockedAt: null, error, finishedAt: new Date(), dedupeKey: null },
      });
    }
  }

  list(businessId: string, limit = 50) {
    return this.prisma.job.findMany({
      where: { businessId },
      orderBy: { createdAt: 'desc' },
      take: limit,
    });
  }

  private async tick() {
    if (this.busy) return;
    this.busy = true;
    try {
      await this.runPending(20);
    } catch (e) {
      this.logger.error(e instanceof Error ? e.stack : e);
    } finally {
      this.busy = false;
    }
  }

  /** Queues tonight's run once per UTC day (the "nightly" handler fans out per business). */
  async scheduleNightly(now = new Date()) {
    await this.enqueue('nightly', null, {}, { dedupeKey: now.toISOString().slice(0, 10) }).catch(
      (e: unknown) => this.logger.error(e),
    );
  }
}
