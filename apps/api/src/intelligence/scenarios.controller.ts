import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import {
  runScenarioSchema,
  saveScenarioSchema,
  type RunScenarioInput,
  type SaveScenarioInput,
} from '@finsight/shared';
import {
  Actor,
  type ActorContext,
  CurrentMembership,
  type Membership,
  RequirePermission,
} from '../common/request-context';
import { ApiZodBody, ZodPipe } from '../common/zod';
import type { IntelCtx } from './inputs.service';
import { ScenariosService } from './scenarios.service';

const ctxOf = (a: ActorContext, m: Membership): IntelCtx & { ip?: string } => ({
  businessId: m.businessId,
  userId: a.userId,
  ip: a.ip,
  currency: m.baseCurrency,
  timezone: m.timezone,
  fiscalYearStartMonth: m.fiscalYearStartMonth,
});

@ApiTags('scenarios')
@ApiBearerAuth()
@Controller('businesses/:businessId/scenarios')
export class ScenariosController {
  constructor(private readonly scenarios: ScenariosService) {}

  /** Simulate adjustments against today's baseline forecast without saving them. */
  @Post('run')
  @HttpCode(200)
  @RequirePermission('intelligence.run')
  @ApiZodBody(runScenarioSchema)
  run(
    @Actor() a: ActorContext,
    @CurrentMembership() m: Membership,
    @Body(new ZodPipe(runScenarioSchema)) body: RunScenarioInput,
  ) {
    return this.scenarios.run(ctxOf(a, m), body);
  }

  @Get()
  @RequirePermission('intelligence.view')
  list(@CurrentMembership() m: Membership) {
    return this.scenarios.list(m.businessId);
  }

  @Get(':id')
  @RequirePermission('intelligence.view')
  get(@CurrentMembership() m: Membership, @Param('id', ParseUUIDPipe) id: string) {
    return this.scenarios.get(m.businessId, id);
  }

  @Post()
  @RequirePermission('intelligence.run')
  @ApiZodBody(saveScenarioSchema)
  create(
    @Actor() a: ActorContext,
    @CurrentMembership() m: Membership,
    @Body(new ZodPipe(saveScenarioSchema)) body: SaveScenarioInput,
  ) {
    return this.scenarios.create(ctxOf(a, m), body);
  }

  @Put(':id')
  @RequirePermission('intelligence.run')
  @ApiZodBody(saveScenarioSchema)
  update(
    @Actor() a: ActorContext,
    @CurrentMembership() m: Membership,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodPipe(saveScenarioSchema)) body: SaveScenarioInput,
  ) {
    return this.scenarios.update(ctxOf(a, m), id, body);
  }

  @Delete(':id')
  @HttpCode(204)
  @RequirePermission('intelligence.run')
  async remove(
    @Actor() a: ActorContext,
    @CurrentMembership() m: Membership,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    await this.scenarios.remove(ctxOf(a, m), id);
  }
}
