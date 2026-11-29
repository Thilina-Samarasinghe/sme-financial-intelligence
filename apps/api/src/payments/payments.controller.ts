import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import {
  can,
  listPaymentsQuerySchema,
  paymentSchema,
  voidDocumentSchema,
  type ListPaymentsQuery,
  type PaymentInput,
  type VoidDocumentInput,
} from '@finsight/shared';
import { AppError } from '../common/app-error';
import { Idempotent } from '../common/idempotency.interceptor';
import {
  Actor,
  type ActorContext,
  CurrentMembership,
  type Membership,
  RequirePermission,
} from '../common/request-context';
import { ApiZodBody, ApiZodQuery, ZodPipe } from '../common/zod';
import { PaymentsService } from './payments.service';

const ctxOf = (a: ActorContext, m: Membership) => ({
  ...a,
  currency: m.baseCurrency,
  timezone: m.timezone,
});

/**
 * The route-level permission is the weaker of the two directions; the
 * direction-specific permission (sales.* or purchases.*) is checked in the handler.
 */
@ApiTags('payments')
@ApiBearerAuth()
@Controller('businesses/:businessId/payments')
export class PaymentsController {
  constructor(private readonly payments: PaymentsService) {}

  @Post()
  @RequirePermission('payments.view')
  @Idempotent()
  @ApiZodBody(paymentSchema)
  create(
    @Actor() a: ActorContext,
    @CurrentMembership() m: Membership,
    @Body(new ZodPipe(paymentSchema)) body: PaymentInput,
  ) {
    if (!can(m.role, body.direction === 'RECEIVED' ? 'sales.manage' : 'purchases.manage'))
      throw AppError.forbidden();
    return this.payments.create(ctxOf(a, m), body);
  }

  @Get()
  @RequirePermission('payments.view')
  @ApiZodQuery(listPaymentsQuerySchema)
  list(
    @CurrentMembership() m: Membership,
    @Query(new ZodPipe(listPaymentsQuerySchema)) q: ListPaymentsQuery,
  ) {
    return this.payments.list(m, q);
  }

  @Get(':id')
  @RequirePermission('payments.view')
  get(@CurrentMembership() m: Membership, @Param('id', ParseUUIDPipe) id: string) {
    return this.payments.get(m, id);
  }

  @Post(':id/void')
  @HttpCode(200)
  @RequirePermission('payments.view')
  @Idempotent()
  @ApiZodBody(voidDocumentSchema)
  async void(
    @Actor() a: ActorContext,
    @CurrentMembership() m: Membership,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodPipe(voidDocumentSchema)) body: VoidDocumentInput,
  ) {
    const payment = await this.payments.get(m, id);
    if (!can(m.role, payment.direction === 'RECEIVED' ? 'sales.void' : 'purchases.void'))
      throw AppError.forbidden();
    return this.payments.void(ctxOf(a, m), id, body);
  }
}
