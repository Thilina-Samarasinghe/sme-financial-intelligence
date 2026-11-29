import { Controller, Get, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { agingQuerySchema } from '@finsight/shared';
import type { z } from 'zod';
import { todayIn } from '../common/format';
import { CurrentMembership, type Membership, RequirePermission } from '../common/request-context';
import { ApiZodQuery, ZodPipe } from '../common/zod';
import { AgingService } from './aging.service';

type Q = z.output<typeof agingQuerySchema>;

@ApiTags('reports')
@ApiBearerAuth()
@Controller('businesses/:businessId/reports')
export class AgingController {
  constructor(private readonly aging: AgingService) {}

  /** Who owes the business money, bucketed by days past due. */
  @Get('ar-aging')
  @RequirePermission('reports.view')
  @ApiZodQuery(agingQuerySchema)
  receivables(@CurrentMembership() m: Membership, @Query(new ZodPipe(agingQuerySchema)) q: Q) {
    return this.aging.aging(m.businessId, m.baseCurrency, 'AR', q.asOf ?? todayIn(m.timezone));
  }

  /** What the business owes suppliers, bucketed by days past due. */
  @Get('ap-aging')
  @RequirePermission('reports.view')
  @ApiZodQuery(agingQuerySchema)
  payables(@CurrentMembership() m: Membership, @Query(new ZodPipe(agingQuerySchema)) q: Q) {
    return this.aging.aging(m.businessId, m.baseCurrency, 'AP', q.asOf ?? todayIn(m.timezone));
  }
}
