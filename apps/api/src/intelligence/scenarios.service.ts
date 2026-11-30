import { HttpStatus, Injectable } from '@nestjs/common';
import type {
  ForecastResult,
  RunScenarioInput,
  SaveScenarioInput,
  ScenarioAdjustment,
  ScenarioResult,
  ScenarioView,
} from '@finsight/shared';
import { Prisma, type Scenario } from '@prisma/client';
import { createHash } from 'node:crypto';
import { AuditService } from '../audit/audit.service';
import { AppError } from '../common/app-error';
import { todayIn } from '../common/format';
import { stableStringify } from '../common/idempotency.interceptor';
import { PrismaService } from '../prisma/prisma.service';
import { type IntelCtx, InputsService } from './inputs.service';
import { IntelligenceClient } from './intelligence.client';

const hash = (v: unknown) => createHash('sha256').update(stableStringify(v)).digest('hex');

/**
 * What-if scenarios (Phase 6). The simulator applies adjustments to the baseline
 * forecast (delta method, services/intelligence/app/scenarios/engine.py). When a
 * forecast was already stored today for exactly the same inputs (same input
 * hash), it is sent as the baseline so the models are not fitted again.
 */
@Injectable()
export class ScenariosService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly inputs: InputsService,
    private readonly client: IntelligenceClient,
    private readonly audit: AuditService,
  ) {}

  async run(ctx: IntelCtx, input: RunScenarioInput): Promise<ScenarioResult> {
    const asOf = todayIn(ctx.timezone);
    const [base, salesHistory] = await Promise.all([
      this.inputs.forecast(ctx, asOf, input.horizonDays, input.minCash),
      this.inputs.salesHistory(ctx, asOf),
    ]);
    const stored = await this.prisma.financialForecast.findFirst({
      where: { businessId: ctx.businessId, inputHash: hash(base) },
      orderBy: { createdAt: 'desc' },
      select: { result: true },
    });
    const res = await this.client.scenario({
      base,
      salesHistory,
      adjustments: input.adjustments,
      ...(stored ? { baseline: stored.result as unknown as ForecastResult } : {}),
    });
    return { asOf, openingCash: base.openingCash, baselineReused: Boolean(stored), ...res };
  }

  async list(businessId: string): Promise<ScenarioView[]> {
    const rows = await this.prisma.scenario.findMany({
      where: { businessId },
      orderBy: { updatedAt: 'desc' },
    });
    return rows.map(view);
  }

  async get(businessId: string, id: string): Promise<ScenarioView> {
    return view(await this.find(businessId, id));
  }

  async create(ctx: IntelCtx & { ip?: string }, input: SaveScenarioInput): Promise<ScenarioView> {
    return this.write(ctx, null, input);
  }

  async update(
    ctx: IntelCtx & { ip?: string },
    id: string,
    input: SaveScenarioInput,
  ): Promise<ScenarioView> {
    return this.write(ctx, await this.find(ctx.businessId, id), input);
  }

  async remove(ctx: IntelCtx & { ip?: string }, id: string): Promise<void> {
    const s = await this.find(ctx.businessId, id);
    await this.prisma.$transaction(async (tx) => {
      await tx.scenario.delete({ where: { id } });
      await this.audit.record(tx, {
        businessId: ctx.businessId,
        actorId: ctx.userId,
        action: 'scenario.deleted',
        entityType: 'scenario',
        entityId: id,
        before: { name: s.name },
        ip: ctx.ip,
      });
    });
  }

  private async write(
    ctx: IntelCtx & { ip?: string },
    existing: Scenario | null,
    input: SaveScenarioInput,
  ) {
    const data = {
      name: input.name,
      adjustments: input.adjustments as unknown as Prisma.InputJsonValue,
    };
    try {
      const row = await this.prisma.$transaction(async (tx) => {
        const r = existing
          ? await tx.scenario.update({ where: { id: existing.id }, data })
          : await tx.scenario.create({
              data: { ...data, businessId: ctx.businessId, createdById: ctx.userId },
            });
        await this.audit.record(tx, {
          businessId: ctx.businessId,
          actorId: ctx.userId,
          action: existing ? 'scenario.updated' : 'scenario.created',
          entityType: 'scenario',
          entityId: r.id,
          before: existing ? { name: existing.name, adjustments: existing.adjustments } : undefined,
          after: { name: r.name, adjustments: r.adjustments },
          ip: ctx.ip,
        });
        return r;
      });
      return view(row);
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
        throw new AppError(
          HttpStatus.CONFLICT,
          'SCENARIO_NAME_TAKEN',
          `A scenario called "${input.name}" already exists`,
        );
      }
      throw e;
    }
  }

  private async find(businessId: string, id: string): Promise<Scenario> {
    const s = await this.prisma.scenario.findFirst({ where: { id, businessId } });
    if (!s) throw AppError.notFound('SCENARIO_NOT_FOUND', 'Scenario not found');
    return s;
  }
}

function view(s: Scenario): ScenarioView {
  return {
    id: s.id,
    name: s.name,
    adjustments: s.adjustments as unknown as ScenarioAdjustment[],
    createdAt: s.createdAt.toISOString(),
    updatedAt: s.updatedAt.toISOString(),
  };
}
