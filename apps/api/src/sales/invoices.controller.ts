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
  StreamableFile,
} from '@nestjs/common';
import { ApiBearerAuth, ApiProduces, ApiTags } from '@nestjs/swagger';
import {
  invoiceDraftSchema,
  listInvoicesQuerySchema,
  voidDocumentSchema,
  type InvoiceDraftInput,
  type ListInvoicesQuery,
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
import { renderInvoicePdf } from './invoice-pdf';
import { InvoicesService } from './invoices.service';

const ctxOf = (a: ActorContext, m: Membership) => ({
  ...a,
  currency: m.baseCurrency,
  timezone: m.timezone,
});

@ApiTags('invoices')
@ApiBearerAuth()
@Controller('businesses/:businessId/invoices')
export class InvoicesController {
  constructor(private readonly invoices: InvoicesService) {}

  @Post()
  @RequirePermission('sales.manage')
  @Idempotent()
  @ApiZodBody(invoiceDraftSchema)
  create(
    @Actor() a: ActorContext,
    @CurrentMembership() m: Membership,
    @Body(new ZodPipe(invoiceDraftSchema)) body: InvoiceDraftInput,
  ) {
    return this.invoices.createDraft(ctxOf(a, m), body);
  }

  @Get()
  @RequirePermission('sales.view')
  @ApiZodQuery(listInvoicesQuerySchema)
  list(
    @CurrentMembership() m: Membership,
    @Query(new ZodPipe(listInvoicesQuerySchema)) q: ListInvoicesQuery,
  ) {
    return this.invoices.list(m, q);
  }

  @Get(':id')
  @RequirePermission('sales.view')
  get(@CurrentMembership() m: Membership, @Param('id', ParseUUIDPipe) id: string) {
    return this.invoices.get(m, id);
  }

  @Get(':id/pdf')
  @RequirePermission('sales.view')
  @ApiProduces('application/pdf')
  async pdf(@CurrentMembership() m: Membership, @Param('id', ParseUUIDPipe) id: string) {
    const { invoice, business } = await this.invoices.forPdf(m, id);
    const file = await renderInvoicePdf(invoice, business);
    const name = invoice.number ?? `draft-${invoice.id.slice(0, 8)}`;
    return new StreamableFile(file, {
      type: 'application/pdf',
      disposition: `inline; filename="${name}.pdf"`,
    });
  }

  /** Replace a draft (header and all lines). */
  @Put(':id')
  @RequirePermission('sales.manage')
  @ApiZodBody(invoiceDraftSchema)
  update(
    @Actor() a: ActorContext,
    @CurrentMembership() m: Membership,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodPipe(invoiceDraftSchema)) body: InvoiceDraftInput,
  ) {
    return this.invoices.updateDraft(ctxOf(a, m), id, body);
  }

  @Delete(':id')
  @HttpCode(204)
  @RequirePermission('sales.manage')
  async remove(
    @Actor() a: ActorContext,
    @CurrentMembership() m: Membership,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    await this.invoices.deleteDraft(ctxOf(a, m), id);
  }

  @Post(':id/issue')
  @HttpCode(200)
  @RequirePermission('sales.manage')
  @Idempotent()
  issue(
    @Actor() a: ActorContext,
    @CurrentMembership() m: Membership,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.invoices.issue(ctxOf(a, m), id);
  }

  @Post(':id/void')
  @HttpCode(200)
  @RequirePermission('sales.void')
  @Idempotent()
  @ApiZodBody(voidDocumentSchema)
  void(
    @Actor() a: ActorContext,
    @CurrentMembership() m: Membership,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodPipe(voidDocumentSchema)) body: VoidDocumentInput,
  ) {
    return this.invoices.void(ctxOf(a, m), id, body);
  }
}
