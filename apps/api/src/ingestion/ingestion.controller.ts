import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiBody, ApiConsumes, ApiTags } from '@nestjs/swagger';
import {
  bulkDecisionSchema,
  classificationRuleSchema,
  listRowsQuerySchema,
  updateClassificationRuleSchema,
  updateRowSchema,
  uuidSchema,
  type BulkDecisionInput,
  type ClassificationRuleInput,
  type UpdateClassificationRuleInput,
  type UpdateRowInput,
} from '@finsight/shared';
import { z } from 'zod';
import { AppError } from '../common/app-error';
import { Idempotent } from '../common/idempotency.interceptor';
import {
  Actor,
  type ActorContext,
  CurrentMembership,
  type Membership,
  RequirePermission,
} from '../common/request-context';
import { ApiZodBody, ZodPipe } from '../common/zod';
import { BankImportsService } from './bank-imports.service';
import { RulesService } from './rules.service';

const ctxOf = (a: ActorContext, m: Membership) => ({
  ...a,
  currency: m.baseCurrency,
  timezone: m.timezone,
});
const uploadBody = z.object({ bankAccountId: uuidSchema });

@ApiTags('bank-imports')
@ApiBearerAuth()
@Controller('businesses/:businessId/bank-imports')
export class BankImportsController {
  constructor(private readonly imports: BankImportsService) {}

  /** Upload a CSV statement (multipart: `file`, `bankAccountId`). Columns are detected automatically. */
  @Post()
  @RequirePermission('imports.manage')
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      required: ['file', 'bankAccountId'],
      properties: {
        file: { type: 'string', format: 'binary' },
        bankAccountId: { type: 'string', format: 'uuid' },
      },
    },
  })
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 2 * 1024 * 1024, files: 1 } }))
  upload(
    @Actor() a: ActorContext,
    @CurrentMembership() m: Membership,
    @UploadedFile() file: Express.Multer.File | undefined,
    @Body(new ZodPipe(uploadBody)) body: z.output<typeof uploadBody>,
  ) {
    if (!file) throw AppError.unprocessable('FILE_REQUIRED', 'Attach the CSV statement as "file"');
    return this.imports.upload(ctxOf(a, m), body.bankAccountId, file);
  }

  @Get()
  @RequirePermission('imports.view')
  list(@CurrentMembership() m: Membership) {
    return this.imports.list(m.businessId);
  }

  @Get(':id')
  @RequirePermission('imports.view')
  get(@CurrentMembership() m: Membership, @Param('id', ParseUUIDPipe) id: string) {
    return this.imports.get(m.businessId, id);
  }

  /** Re-read the file with a different column mapping (before anything is posted). */
  @Put(':id/mapping')
  @RequirePermission('imports.manage')
  remap(
    @Actor() a: ActorContext,
    @CurrentMembership() m: Membership,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    return this.imports.remap(ctxOf(a, m), id, body);
  }

  @Get(':id/rows')
  @RequirePermission('imports.view')
  rows(
    @CurrentMembership() m: Membership,
    @Param('id', ParseUUIDPipe) id: string,
    @Query(new ZodPipe(listRowsQuerySchema)) q: z.output<typeof listRowsQuerySchema>,
  ) {
    return this.imports.rows(m.businessId, id, q.status);
  }

  @Patch(':id/rows/:rowId')
  @RequirePermission('imports.manage')
  @ApiZodBody(updateRowSchema)
  decide(
    @Actor() a: ActorContext,
    @CurrentMembership() m: Membership,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('rowId', ParseUUIDPipe) rowId: string,
    @Body(new ZodPipe(updateRowSchema)) body: UpdateRowInput,
  ) {
    return this.imports.decide(ctxOf(a, m), id, rowId, body);
  }

  @Post(':id/rows/bulk')
  @HttpCode(200)
  @RequirePermission('imports.manage')
  @ApiZodBody(bulkDecisionSchema)
  bulk(
    @Actor() a: ActorContext,
    @CurrentMembership() m: Membership,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodPipe(bulkDecisionSchema)) body: BulkDecisionInput,
  ) {
    return this.imports.bulk(ctxOf(a, m), id, body);
  }

  /** Post every READY row. Safe to retry: posted rows are never posted again. */
  @Post(':id/commit')
  @HttpCode(200)
  @RequirePermission('imports.manage')
  @Idempotent()
  commit(
    @Actor() a: ActorContext,
    @CurrentMembership() m: Membership,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.imports.commit(ctxOf(a, m), id);
  }

  @Delete(':id')
  @HttpCode(204)
  @RequirePermission('imports.manage')
  async discard(
    @Actor() a: ActorContext,
    @CurrentMembership() m: Membership,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    await this.imports.discard(ctxOf(a, m), id);
  }
}

@ApiTags('classification-rules')
@ApiBearerAuth()
@Controller('businesses/:businessId/classification-rules')
export class RulesController {
  constructor(private readonly rules: RulesService) {}

  @Get()
  @RequirePermission('imports.view')
  list(@CurrentMembership() m: Membership) {
    return this.rules.list(m.businessId);
  }

  @Post()
  @RequirePermission('imports.manage')
  @ApiZodBody(classificationRuleSchema)
  create(
    @Actor() a: ActorContext,
    @Body(new ZodPipe(classificationRuleSchema)) body: ClassificationRuleInput,
  ) {
    return this.rules.create(a, body);
  }

  @Patch(':id')
  @RequirePermission('imports.manage')
  @ApiZodBody(updateClassificationRuleSchema)
  update(
    @Actor() a: ActorContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodPipe(updateClassificationRuleSchema)) body: UpdateClassificationRuleInput,
  ) {
    return this.rules.update(a, id, body);
  }

  @Delete(':id')
  @HttpCode(204)
  @RequirePermission('imports.manage')
  async remove(@Actor() a: ActorContext, @Param('id', ParseUUIDPipe) id: string) {
    await this.rules.remove(a, id);
  }
}
