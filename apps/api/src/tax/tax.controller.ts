import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import {
  createTaxCodeSchema,
  updateTaxCodeSchema,
  type CreateTaxCodeInput,
  type UpdateTaxCodeInput,
} from '@finsight/shared';
import {
  Actor,
  type ActorContext,
  CurrentMembership,
  type Membership,
  RequirePermission,
} from '../common/request-context';
import { ApiZodBody, ZodPipe } from '../common/zod';
import { TaxService } from './tax.service';

@ApiTags('tax-codes')
@ApiBearerAuth()
@Controller('businesses/:businessId/tax-codes')
export class TaxController {
  constructor(private readonly tax: TaxService) {}

  @Get()
  @RequirePermission('accounts.view')
  list(@CurrentMembership() m: Membership) {
    return this.tax.list(m.businessId);
  }

  @Post()
  @RequirePermission('tax.manage')
  @ApiZodBody(createTaxCodeSchema)
  create(
    @Actor() actor: ActorContext,
    @Body(new ZodPipe(createTaxCodeSchema)) body: CreateTaxCodeInput,
  ) {
    return this.tax.create(actor, body);
  }

  @Patch(':id')
  @RequirePermission('tax.manage')
  @ApiZodBody(updateTaxCodeSchema)
  update(
    @Actor() actor: ActorContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodPipe(updateTaxCodeSchema)) body: UpdateTaxCodeInput,
  ) {
    return this.tax.update(actor, id, body);
  }
}
