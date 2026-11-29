import { Controller, Get, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import {
  asOfQuerySchema,
  type BalanceSheet,
  type CashFlowStatement,
  dashboardQuerySchema,
  type DashboardSummary,
  periodQuerySchema,
  type ProfitAndLoss,
} from '@finsight/shared';
import type { z } from 'zod';
import { todayIn } from '../common/format';
import { CurrentMembership, type Membership, RequirePermission } from '../common/request-context';
import { ApiZodQuery, ZodPipe } from '../common/zod';
import { DashboardService } from './dashboard.service';
import { StatementsService } from './statements.service';

@ApiTags('reports')
@ApiBearerAuth()
@Controller('businesses/:businessId')
export class StatementsController {
  constructor(
    private readonly statements: StatementsService,
    private readonly dashboard: DashboardService,
  ) {}

  /** Income statement for a period; `compare=true` adds the previous period of equal length. */
  @Get('reports/profit-and-loss')
  @RequirePermission('reports.view')
  @ApiZodQuery(periodQuerySchema)
  profitAndLoss(
    @CurrentMembership() m: Membership,
    @Query(new ZodPipe(periodQuerySchema)) q: z.output<typeof periodQuerySchema>,
  ): Promise<ProfitAndLoss> {
    return this.statements.profitAndLoss(
      m.businessId,
      m.baseCurrency,
      q.from,
      q.to,
      q.compare ?? false,
    );
  }

  @Get('reports/balance-sheet')
  @RequirePermission('reports.view')
  @ApiZodQuery(asOfQuerySchema)
  balanceSheet(
    @CurrentMembership() m: Membership,
    @Query(new ZodPipe(asOfQuerySchema)) q: z.output<typeof asOfQuerySchema>,
  ): Promise<BalanceSheet> {
    return this.statements.balanceSheet(
      m.businessId,
      m.baseCurrency,
      q.asOf ?? todayIn(m.timezone),
      m.fiscalYearStartMonth,
    );
  }

  /** Direct-method cash flow statement for a period. */
  @Get('reports/cash-flow')
  @RequirePermission('reports.view')
  @ApiZodQuery(periodQuerySchema)
  cashFlow(
    @CurrentMembership() m: Membership,
    @Query(new ZodPipe(periodQuerySchema)) q: z.output<typeof periodQuerySchema>,
  ): Promise<CashFlowStatement> {
    return this.statements.cashFlow(m.businessId, m.baseCurrency, q.from, q.to);
  }

  @Get('dashboard')
  @RequirePermission('reports.view')
  @ApiZodQuery(dashboardQuerySchema)
  summary(
    @CurrentMembership() m: Membership,
    @Query(new ZodPipe(dashboardQuerySchema)) q: z.output<typeof dashboardQuerySchema>,
  ): Promise<DashboardSummary> {
    return this.dashboard.summary(
      { businessId: m.businessId, currency: m.baseCurrency, timezone: m.timezone },
      q.month,
    );
  }
}
