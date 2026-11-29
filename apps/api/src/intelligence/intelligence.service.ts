import { Injectable } from '@nestjs/common';
import type {
  AlertView,
  ForecastResult,
  HealthScoreView,
  StoredForecast,
  UpdateAlertInput,
} from '@finsight/shared';
import { Prisma, type Alert } from '@prisma/client';
import { createHash } from 'node:crypto';
import { AuditService } from '../audit/audit.service';
import { AppError } from '../common/app-error';
import { amount, fromDbDate, todayIn, toDbDate } from '../common/format';
import { stableStringify } from '../common/idempotency.interceptor';
import { PrismaService } from '../prisma/prisma.service';
import { type AnomalyFlag, IntelligenceClient } from './intelligence.client';
import { type IntelCtx, InputsService } from './inputs.service';

const KIND_TITLES: Record<AnomalyFlag['kind'], string> = {
  AMOUNT_OUTLIER: 'Unusually large payment',
  DUPLICATE_PAYMENT: 'Possible duplicate payment',
  LARGE_ONE_OFF: 'Large one-off payment',
  REVENUE_DROP: 'Sales much lower than usual',
};

const hash = (v: unknown) => createHash('sha256').update(stableStringify(v)).digest('hex');

@Injectable()
export class IntelligenceService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly inputs: InputsService,
    private readonly client: IntelligenceClient,
    private readonly audit: AuditService,
  ) {}

  // ---------------------------------------------------------------------------
  // Forecast
  // ---------------------------------------------------------------------------

  async runForecast(
    ctx: IntelCtx,
    opts: { horizonDays: number; minCash: string; asOf?: string },
  ): Promise<StoredForecast> {
    const asOf = opts.asOf ?? todayIn(ctx.timezone);
    const input = await this.inputs.forecast(ctx, asOf, opts.horizonDays, opts.minCash);
    const result = await this.client.forecast(input);
    const stored = await this.prisma.$transaction(async (tx) => {
      const f = await tx.financialForecast.create({
        data: {
          businessId: ctx.businessId,
          asOf: toDbDate(asOf),
          horizonDays: opts.horizonDays,
          model: result.model,
          inputHash: hash(input),
          input: input as unknown as Prisma.InputJsonValue,
          result: result as unknown as Prisma.InputJsonValue,
          createdById: ctx.userId,
        },
      });
      await this.syncShortfallAlerts(tx, ctx.businessId, result);
      return f;
    });
    return this.forecastView(ctx, stored.id);
  }

  async latestForecast(ctx: IntelCtx): Promise<StoredForecast> {
    const f = await this.prisma.financialForecast.findFirst({
      where: { businessId: ctx.businessId },
      orderBy: { createdAt: 'desc' },
      select: { id: true },
    });
    if (!f) throw AppError.notFound('NO_FORECAST', 'No forecast has been run yet');
    return this.forecastView(ctx, f.id);
  }

  private async forecastView(ctx: IntelCtx, id: string): Promise<StoredForecast> {
    const f = await this.prisma.financialForecast.findUniqueOrThrow({ where: { id } });
    const input = f.input as unknown as {
      openingCash: string;
      payables: StoredForecast['payables'];
      scheduled: StoredForecast['scheduled'];
    };
    const asOf = fromDbDate(f.asOf);
    return {
      id: f.id,
      asOf,
      horizonDays: f.horizonDays,
      model: f.model,
      inputHash: f.inputHash,
      createdAt: f.createdAt.toISOString(),
      openingCash: input.openingCash,
      history: await this.inputs.cashHistory(ctx, asOf, 60),
      payables: input.payables,
      scheduled: input.scheduled,
      result: f.result as unknown as ForecastResult,
    };
  }

  /** One open shortfall alert per business: refreshed by each forecast, resolved when it no longer applies. */
  private async syncShortfallAlerts(
    tx: Prisma.TransactionClient,
    businessId: string,
    result: ForecastResult,
  ) {
    const current = result.alerts[0];
    const dedupeKey = 'CASH_SHORTFALL';
    if (!current) {
      await tx.alert.updateMany({
        where: { businessId, dedupeKey, status: 'OPEN' },
        data: { status: 'RESOLVED', reviewedAt: new Date(), note: 'No longer forecast' },
      });
      return;
    }
    const data = {
      severity: current.severity,
      title:
        current.severity === 'critical' ? 'Cash is forecast to run short' : 'Cash may run short',
      message: current.message,
      date: toDbDate(current.date),
      data: { lowest: result.lowest, model: result.model } as unknown as Prisma.InputJsonValue,
    };
    await tx.alert.upsert({
      where: { businessId_dedupeKey: { businessId, dedupeKey } },
      create: { businessId, type: 'CASH_SHORTFALL', dedupeKey, ...data },
      // A new forecast that still shows a shortfall reopens the alert with fresh numbers.
      update: { ...data, status: 'OPEN', reviewedAt: null, reviewedById: null, note: null },
    });
  }

  // ---------------------------------------------------------------------------
  // Anomalies
  // ---------------------------------------------------------------------------

  async scanAnomalies(ctx: IntelCtx, windowDays: number, asOfOverride?: string) {
    const asOf = asOfOverride ?? todayIn(ctx.timezone);
    const input = await this.inputs.anomalies(ctx, asOf, windowDays);
    const { flags } = await this.client.anomalies(input);
    let created = 0;
    for (const f of flags) {
      const isEntry = !f.id.startsWith('revenue:');
      // createMany + skipDuplicates: re-scanning never duplicates, and dismissed alerts stay dismissed.
      const res = await this.prisma.alert.createMany({
        data: [
          {
            businessId: ctx.businessId,
            type: 'ANOMALY',
            kind: f.kind,
            severity: f.severity,
            title: KIND_TITLES[f.kind],
            message: f.reason,
            date: toDbDate(f.date),
            entityType: isEntry ? 'journal_entry' : null,
            entityId: isEntry ? f.id : null,
            amount: f.amount,
            data: {
              score: f.score,
              category: f.category,
              relatedId: f.relatedId,
            } as Prisma.InputJsonValue,
            dedupeKey: `ANOMALY:${f.kind}:${f.id}`,
          },
        ],
        skipDuplicates: true,
      });
      created += res.count;
    }
    return {
      asOf,
      windowStart: input.windowStart,
      scanned: input.transactions.length,
      flagged: flags.length,
      newAlerts: created,
    };
  }

  // ---------------------------------------------------------------------------
  // Health score
  // ---------------------------------------------------------------------------

  async runHealthScore(ctx: IntelCtx, asOfOverride?: string): Promise<HealthScoreView> {
    const asOf = asOfOverride ?? todayIn(ctx.timezone);
    const input = await this.inputs.health(ctx, asOf);
    const res = await this.client.healthScore(input);
    const row = await this.prisma.healthScore.create({
      data: {
        businessId: ctx.businessId,
        asOf: toDbDate(asOf),
        score: Math.max(0, Math.min(100, Math.round(res.score))),
        grade: res.grade,
        components: {
          components: res.components,
          method: res.method,
        } as unknown as Prisma.InputJsonValue,
        metrics: input.metrics,
      },
    });
    return healthView(row);
  }

  async latestHealthScore(ctx: IntelCtx): Promise<HealthScoreView> {
    const row = await this.prisma.healthScore.findFirst({
      where: { businessId: ctx.businessId },
      orderBy: { createdAt: 'desc' },
    });
    if (!row) throw AppError.notFound('NO_HEALTH_SCORE', 'No health score has been calculated yet');
    return healthView(row);
  }

  // ---------------------------------------------------------------------------
  // Alerts inbox
  // ---------------------------------------------------------------------------

  async listAlerts(
    businessId: string,
    q: { status?: Alert['status']; type?: string; limit: number },
  ): Promise<AlertView[]> {
    const rows = await this.prisma.alert.findMany({
      where: {
        businessId,
        ...(q.status ? { status: q.status } : {}),
        ...(q.type ? { type: q.type } : {}),
      },
      orderBy: [{ status: 'asc' }, { date: 'desc' }, { createdAt: 'desc' }],
      take: q.limit,
    });
    return rows.map(alertView);
  }

  async alertSummary(businessId: string) {
    const counts = await this.prisma.alert.groupBy({
      by: ['severity'],
      where: { businessId, status: 'OPEN' },
      _count: { _all: true },
    });
    const by = Object.fromEntries(counts.map((c) => [c.severity, c._count._all])) as Record<
      string,
      number
    >;
    return {
      open: Object.values(by).reduce((s, n) => s + n, 0),
      critical: by.critical ?? 0,
      warning: by.warning ?? 0,
      info: by.info ?? 0,
    };
  }

  async updateAlert(
    ctx: IntelCtx & { ip?: string },
    id: string,
    input: UpdateAlertInput,
  ): Promise<AlertView> {
    const alert = await this.prisma.alert.findFirst({ where: { id, businessId: ctx.businessId } });
    if (!alert) throw AppError.notFound('ALERT_NOT_FOUND', 'Alert not found');
    const reviewed = input.status !== 'OPEN';
    const updated = await this.prisma.$transaction(async (tx) => {
      const u = await tx.alert.update({
        where: { id },
        data: {
          status: input.status,
          note: input.note ?? null,
          reviewedAt: reviewed ? new Date() : null,
          reviewedById: reviewed ? ctx.userId : null,
        },
      });
      await this.audit.record(tx, {
        businessId: ctx.businessId,
        actorId: ctx.userId,
        action: 'alert.reviewed',
        entityType: 'alert',
        entityId: id,
        before: { status: alert.status },
        after: { status: input.status, note: input.note },
        ip: ctx.ip,
      });
      return u;
    });
    return alertView(updated);
  }
}

function alertView(a: Alert): AlertView {
  return {
    id: a.id,
    type: a.type as AlertView['type'],
    kind: a.kind,
    severity: a.severity as AlertView['severity'],
    title: a.title,
    message: a.message,
    date: a.date ? fromDbDate(a.date) : null,
    entityType: a.entityType,
    entityId: a.entityId,
    amount: a.amount ? amount(a.amount) : null,
    status: a.status,
    note: a.note,
    reviewedAt: a.reviewedAt?.toISOString() ?? null,
    createdAt: a.createdAt.toISOString(),
  };
}

function healthView(row: {
  id: string;
  asOf: Date;
  score: number;
  grade: string;
  components: Prisma.JsonValue;
  metrics: Prisma.JsonValue;
  createdAt: Date;
}): HealthScoreView {
  const c = row.components as unknown as {
    components: HealthScoreView['components'];
    method: string;
  };
  return {
    id: row.id,
    asOf: fromDbDate(row.asOf),
    score: row.score,
    grade: row.grade as HealthScoreView['grade'],
    components: c.components,
    method: c.method,
    metrics: row.metrics as Record<string, string>,
    createdAt: row.createdAt.toISOString(),
  };
}
