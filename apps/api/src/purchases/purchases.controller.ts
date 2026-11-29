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
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import {
  billDraftSchema,
  expenseSchema,
  listBillsQuerySchema,
  listExpensesQuerySchema,
  voidDocumentSchema,
  type BillDraftInput,
  type ExpenseInput,
  type ListBillsQuery,
  type ListExpensesQuery,
  type VoidDocumentInput,
} from '@finsight/shared';
import { Idempotent } from '../common/idempotency.interceptor';
import {
  Actor,
  type ActorContext,
  CurrentMembership,
  type Membership,
  RequirePermission,
} from '../common/request-context';
import { ApiZodBody, ApiZodQuery, ZodPipe } from '../common/zod';
import { BillsService } from './bills.service';
import { ExpensesService } from './expenses.service';

const ctxOf = (a: ActorContext, m: Membership) => ({
  ...a,
  currency: m.baseCurrency,
  timezone: m.timezone,
});

@ApiTags('bills')
@ApiBearerAuth()
@Controller('businesses/:businessId/bills')
export class BillsController {
  constructor(private readonly bills: BillsService) {}

  @Post()
  @RequirePermission('purchases.manage')
  @Idempotent()
  @ApiZodBody(billDraftSchema)
  create(
    @Actor() a: ActorContext,
    @CurrentMembership() m: Membership,
    @Body(new ZodPipe(billDraftSchema)) body: BillDraftInput,
  ) {
    return this.bills.createDraft(ctxOf(a, m), body);
  }

  @Get()
  @RequirePermission('purchases.view')
  @ApiZodQuery(listBillsQuerySchema)
  list(
    @CurrentMembership() m: Membership,
    @Query(new ZodPipe(listBillsQuerySchema)) q: ListBillsQuery,
  ) {
    return this.bills.list(m, q);
  }

  @Get(':id')
  @RequirePermission('purchases.view')
  get(@CurrentMembership() m: Membership, @Param('id', ParseUUIDPipe) id: string) {
    return this.bills.get(m, id);
  }

  @Put(':id')
  @RequirePermission('purchases.manage')
  @ApiZodBody(billDraftSchema)
  update(
    @Actor() a: ActorContext,
    @CurrentMembership() m: Membership,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodPipe(billDraftSchema)) body: BillDraftInput,
  ) {
    return this.bills.updateDraft(ctxOf(a, m), id, body);
  }

  @Delete(':id')
  @HttpCode(204)
  @RequirePermission('purchases.manage')
  async remove(
    @Actor() a: ActorContext,
    @CurrentMembership() m: Membership,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    await this.bills.deleteDraft(ctxOf(a, m), id);
  }

  /** Post the bill to the ledger (accounts payable). */
  @Post(':id/approve')
  @HttpCode(200)
  @RequirePermission('purchases.manage')
  @Idempotent()
  approve(
    @Actor() a: ActorContext,
    @CurrentMembership() m: Membership,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.bills.approve(ctxOf(a, m), id);
  }

  @Post(':id/void')
  @HttpCode(200)
  @RequirePermission('purchases.void')
  @Idempotent()
  @ApiZodBody(voidDocumentSchema)
  void(
    @Actor() a: ActorContext,
    @CurrentMembership() m: Membership,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodPipe(voidDocumentSchema)) body: VoidDocumentInput,
  ) {
    return this.bills.void(ctxOf(a, m), id, body);
  }
}

@ApiTags('expenses')
@ApiBearerAuth()
@Controller('businesses/:businessId/expenses')
export class ExpensesController {
  constructor(private readonly expenses: ExpensesService) {}

  @Post()
  @RequirePermission('purchases.manage')
  @Idempotent()
  @ApiZodBody(expenseSchema)
  create(
    @Actor() a: ActorContext,
    @CurrentMembership() m: Membership,
    @Body(new ZodPipe(expenseSchema)) body: ExpenseInput,
  ) {
    return this.expenses.create(ctxOf(a, m), body);
  }

  @Get()
  @RequirePermission('purchases.view')
  @ApiZodQuery(listExpensesQuerySchema)
  list(
    @CurrentMembership() m: Membership,
    @Query(new ZodPipe(listExpensesQuerySchema)) q: ListExpensesQuery,
  ) {
    return this.expenses.list(m, q);
  }

  @Get(':id')
  @RequirePermission('purchases.view')
  get(@CurrentMembership() m: Membership, @Param('id', ParseUUIDPipe) id: string) {
    return this.expenses.get(m, id);
  }

  @Post(':id/void')
  @HttpCode(200)
  @RequirePermission('purchases.void')
  @Idempotent()
  @ApiZodBody(voidDocumentSchema)
  void(
    @Actor() a: ActorContext,
    @CurrentMembership() m: Membership,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodPipe(voidDocumentSchema)) body: VoidDocumentInput,
  ) {
    return this.expenses.void(ctxOf(a, m), id, body);
  }
}
