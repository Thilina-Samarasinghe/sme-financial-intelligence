import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { AppError } from '../common/app-error';
import { ReportEmailService } from '../email/report-email.service';
import { todayIn } from '../common/format';
import { JobsService } from '../jobs/jobs.service';
import { PrismaService } from '../prisma/prisma.service';
import { RecurringService } from '../recurring/recurring.service';
import type { IntelCtx } from './inputs.service';
import { IntelligenceService } from './intelligence.service';

export const BUSINESS_JOB_TYPES = [
  'recurring_run',
  'forecast',
  'anomaly_scan',
  'health_score',
] as const;
export type BusinessJobType = (typeof BUSINESS_JOB_TYPES)[number];

/**
 * Registers the job handlers. Scheduled work runs on behalf of the business's
 * first owner (so audit entries and postings have a real actor).
 */
@Injectable()
export class IntelligenceJobs implements OnModuleInit {
  private readonly logger = new Logger(IntelligenceJobs.name);

  constructor(
    private readonly jobs: JobsService,
    private readonly prisma: PrismaService,
    private readonly intelligence: IntelligenceService,
    private readonly recurring: RecurringService,
    private readonly reportEmails: ReportEmailService,
  ) {}

  onModuleInit(): void {
    this.jobs.register('nightly', () => this.nightly());
    this.jobs.register('monthly_report', async (j) => {
      const { month } = j.payload as { month: string };
      return this.reportEmails.sendMonthly(j.businessId!, month);
    });
    this.jobs.register('recurring_run', async (j) => {
      const ctx = await this.ctxFor(j.businessId!);
      const r = await this.recurring.runDue({ ...ctx, ip: undefined });
      return { posted: r.posted.length, skipped: r.skipped };
    });
    this.jobs.register('forecast', async (j) => {
      const ctx = await this.ctxFor(j.businessId!);
      const f = await this.intelligence.runForecast(ctx, { horizonDays: 90, minCash: '0' });
      return { forecastId: f.id, model: f.model, alerts: f.result.alerts.length };
    });
    this.jobs.register('anomaly_scan', async (j) =>
      this.intelligence.scanAnomalies(await this.ctxFor(j.businessId!), 90),
    );
    this.jobs.register('health_score', async (j) => {
      const h = await this.intelligence.runHealthScore(await this.ctxFor(j.businessId!));
      return { score: h.score, grade: h.grade };
    });
  }

  /** Queues the four business jobs, recurring first so forecasts see today's postings. */
  async enqueueAll(businessId: string, dedupeKey?: string) {
    const out = [];
    for (const [i, type] of BUSINESS_JOB_TYPES.entries()) {
      out.push(
        await this.jobs.enqueue(
          type,
          businessId,
          {},
          { dedupeKey, runAt: new Date(Date.now() + i * 1000) },
        ),
      );
    }
    return out;
  }

  private async nightly() {
    const businesses = await this.prisma.business.findMany({
      where: { journalEntries: { some: { status: 'POSTED' } } },
      select: { id: true, timezone: true },
    });
    for (const b of businesses) {
      const today = todayIn(b.timezone);
      await this.enqueueAll(b.id, `nightly:${today}`);
      // Monthly report on the 1st-3rd (a missed night still sends it; deliveries are idempotent),
      // after the business jobs so it includes today's forecast and alerts.
      if (Number(today.slice(8, 10)) <= 3) {
        const month = ReportEmailService.reportMonth(b.timezone, today);
        await this.jobs.enqueue(
          'monthly_report',
          b.id,
          { month },
          { dedupeKey: `report:${month}:${today}`, runAt: new Date(Date.now() + 60_000) },
        );
      }
    }
    this.logger.log(`Nightly run queued for ${businesses.length} businesses`);
    return { businesses: businesses.length };
  }

  async ctxFor(businessId: string): Promise<IntelCtx> {
    const b = await this.prisma.business.findUnique({
      where: { id: businessId },
      include: { members: { where: { role: 'OWNER' }, orderBy: { createdAt: 'asc' }, take: 1 } },
    });
    if (!b || !b.members[0])
      throw AppError.notFound('BUSINESS_NOT_FOUND', 'Business or owner not found');
    return {
      businessId,
      userId: b.members[0].userId,
      currency: b.baseCurrency,
      timezone: b.timezone,
      fiscalYearStartMonth: b.fiscalYearStartMonth,
    };
  }
}
