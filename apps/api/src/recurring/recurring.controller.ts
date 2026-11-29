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
  asOfQuerySchema,
  recurringTemplateSchema,
  updateRecurringTemplateSchema,
  upcomingQuerySchema,
  type RecurringTemplateInput,
  type UpdateRecurringTemplateInput,
} from '@finsight/shared';
import type { z } from 'zod';
import { Idempotent } from '../common/idempotency.interceptor';
import {
  Actor,
  type ActorContext,
  CurrentMembership,
  type Membership,
  RequirePermission,
} from '../common/request-context';
import { ApiZodBody, ApiZodQuery, ZodPipe } from '../common/zod';
import { RecurringService } from './recurring.service';

const ctxOf = (a: ActorContext, m: Membership) => ({
  ...a,
  currency: m.baseCurrency,
  timezone: m.timezone,
});

@ApiTags('recurring')
@ApiBearerAuth()
@Controller('businesses/:businessId/recurring-templates')
export class RecurringController {
  constructor(private readonly recurring: RecurringService) {}

  // Static routes first, so "upcoming" and "run-due" are not parsed as ids.

  /** Occurrences due in the next N days with their cash impact (for planning and forecasting). */
  @Get('upcoming')
  @RequirePermission('ledger.view')
  @ApiZodQuery(upcomingQuerySchema)
  upcoming(
    @Actor() a: ActorContext,
    @CurrentMembership() m: Membership,
    @Query(new ZodPipe(upcomingQuerySchema)) q: z.output<typeof upcomingQuerySchema>,
  ) {
    return this.recurring.upcoming(ctxOf(a, m), q.days);
  }

  /** Post every due occurrence of every active template (idempotent; safe to call daily). */
  @Post('run-due')
  @HttpCode(200)
  @RequirePermission('recurring.manage')
  @Idempotent()
  @ApiZodQuery(asOfQuerySchema)
  runDue(
    @Actor() a: ActorContext,
    @CurrentMembership() m: Membership,
    @Query(new ZodPipe(asOfQuerySchema)) q: z.output<typeof asOfQuerySchema>,
  ) {
    return this.recurring.runDue(ctxOf(a, m), undefined, q.asOf);
  }

  @Get()
  @RequirePermission('ledger.view')
  list(@CurrentMembership() m: Membership) {
    return this.recurring.list(m.businessId);
  }

  @Post()
  @RequirePermission('recurring.manage')
  @ApiZodBody(recurringTemplateSchema)
  create(
    @Actor() a: ActorContext,
    @CurrentMembership() m: Membership,
    @Body(new ZodPipe(recurringTemplateSchema)) body: RecurringTemplateInput,
  ) {
    return this.recurring.create(ctxOf(a, m), body);
  }

  @Get(':id')
  @RequirePermission('ledger.view')
  get(@CurrentMembership() m: Membership, @Param('id', ParseUUIDPipe) id: string) {
    return this.recurring.get(m.businessId, id);
  }

  @Patch(':id')
  @RequirePermission('recurring.manage')
  @ApiZodBody(updateRecurringTemplateSchema)
  update(
    @Actor() a: ActorContext,
    @CurrentMembership() m: Membership,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodPipe(updateRecurringTemplateSchema)) body: UpdateRecurringTemplateInput,
  ) {
    return this.recurring.update(ctxOf(a, m), id, body);
  }

  @Post(':id/run')
  @HttpCode(200)
  @RequirePermission('recurring.manage')
  @Idempotent()
  @ApiZodQuery(asOfQuerySchema)
  run(
    @Actor() a: ActorContext,
    @CurrentMembership() m: Membership,
    @Param('id', ParseUUIDPipe) id: string,
    @Query(new ZodPipe(asOfQuerySchema)) q: z.output<typeof asOfQuerySchema>,
  ) {
    return this.recurring.runDue(ctxOf(a, m), id, q.asOf);
  }
}
