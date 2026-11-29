import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import {
  anomalyScanSchema,
  listAlertsQuerySchema,
  runForecastSchema,
  updateAlertSchema,
  type RunForecastInput,
  type UpdateAlertInput,
} from '@finsight/shared';
import type { z } from 'zod';
import {
  Actor,
  type ActorContext,
  CurrentMembership,
  type Membership,
  RequirePermission,
} from '../common/request-context';
import { ApiZodBody, ApiZodQuery, ZodPipe } from '../common/zod';
import { JobsService } from '../jobs/jobs.service';
import type { IntelCtx } from './inputs.service';
import { IntelligenceJobs } from './intelligence.jobs';
import { IntelligenceService } from './intelligence.service';

const ctxOf = (a: ActorContext, m: Membership): IntelCtx & { ip?: string } => ({
  businessId: m.businessId,
  userId: a.userId,
  ip: a.ip,
  currency: m.baseCurrency,
  timezone: m.timezone,
  fiscalYearStartMonth: m.fiscalYearStartMonth,
});

@ApiTags('intelligence')
@ApiBearerAuth()
@Controller('businesses/:businessId/intelligence')
export class IntelligenceController {
  constructor(
    private readonly intelligence: IntelligenceService,
    private readonly jobs: JobsService,
    private readonly intelJobs: IntelligenceJobs,
  ) {}

  /** Run a cash forecast now (hybrid: known flows + backtested model, with P10-P90 bands). */
  @Post('forecast')
  @HttpCode(200)
  @RequirePermission('intelligence.run')
  @ApiZodBody(runForecastSchema)
  forecast(
    @Actor() a: ActorContext,
    @CurrentMembership() m: Membership,
    @Body(new ZodPipe(runForecastSchema)) body: RunForecastInput,
  ) {
    return this.intelligence.runForecast(ctxOf(a, m), body);
  }

  @Get('forecast/latest')
  @RequirePermission('intelligence.view')
  latestForecast(@Actor() a: ActorContext, @CurrentMembership() m: Membership) {
    return this.intelligence.latestForecast(ctxOf(a, m));
  }

  /** Scan recent payments and sales for anomalies; new findings land in the alert inbox. */
  @Post('anomalies/scan')
  @HttpCode(200)
  @RequirePermission('intelligence.run')
  @ApiZodBody(anomalyScanSchema)
  scan(
    @Actor() a: ActorContext,
    @CurrentMembership() m: Membership,
    @Body(new ZodPipe(anomalyScanSchema)) body: z.output<typeof anomalyScanSchema>,
  ) {
    return this.intelligence.scanAnomalies(ctxOf(a, m), body.windowDays);
  }

  @Post('health-score')
  @HttpCode(200)
  @RequirePermission('intelligence.run')
  healthScore(@Actor() a: ActorContext, @CurrentMembership() m: Membership) {
    return this.intelligence.runHealthScore(ctxOf(a, m));
  }

  @Get('health-score/latest')
  @RequirePermission('intelligence.view')
  latestHealthScore(@Actor() a: ActorContext, @CurrentMembership() m: Membership) {
    return this.intelligence.latestHealthScore(ctxOf(a, m));
  }

  /** Queue recurring posting, forecast, anomaly scan and health score in the background. */
  @Post('refresh')
  @HttpCode(202)
  @RequirePermission('intelligence.run')
  async refresh(@CurrentMembership() m: Membership) {
    const jobs = await this.intelJobs.enqueueAll(
      m.businessId,
      `manual:${Math.floor(Date.now() / 60_000)}`,
    );
    return { jobs: jobs.map((j) => ({ id: j.id, type: j.type, status: j.status })) };
  }

  @Get('jobs')
  @RequirePermission('intelligence.view')
  async listJobs(@CurrentMembership() m: Membership) {
    const jobs = await this.jobs.list(m.businessId);
    return jobs.map((j) => ({
      id: j.id,
      type: j.type,
      status: j.status,
      attempts: j.attempts,
      error: j.error,
      result: j.result,
      createdAt: j.createdAt,
      finishedAt: j.finishedAt,
    }));
  }
}

@ApiTags('alerts')
@ApiBearerAuth()
@Controller('businesses/:businessId/alerts')
export class AlertsController {
  constructor(private readonly intelligence: IntelligenceService) {}

  @Get()
  @RequirePermission('intelligence.view')
  @ApiZodQuery(listAlertsQuerySchema)
  list(
    @CurrentMembership() m: Membership,
    @Query(new ZodPipe(listAlertsQuerySchema)) q: z.output<typeof listAlertsQuerySchema>,
  ) {
    return this.intelligence.listAlerts(m.businessId, q);
  }

  @Get('summary')
  @RequirePermission('intelligence.view')
  summary(@CurrentMembership() m: Membership) {
    return this.intelligence.alertSummary(m.businessId);
  }

  /** Dismiss ("not a problem"), resolve ("dealt with") or reopen an alert. */
  @Patch(':id')
  @RequirePermission('intelligence.run')
  @ApiZodBody(updateAlertSchema)
  update(
    @Actor() a: ActorContext,
    @CurrentMembership() m: Membership,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodPipe(updateAlertSchema)) body: UpdateAlertInput,
  ) {
    return this.intelligence.updateAlert(ctxOf(a, m), id, body);
  }
}
