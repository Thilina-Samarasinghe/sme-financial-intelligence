import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  StreamableFile,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiBody, ApiConsumes, ApiTags } from '@nestjs/swagger';
import { ATTACHMENT_ENTITIES, attachmentTargetSchema } from '@finsight/shared';
import type { z } from 'zod';
import { AppError } from '../common/app-error';
import {
  Actor,
  type ActorContext,
  CurrentMembership,
  type Membership,
  RequirePermission,
} from '../common/request-context';
import { ApiZodQuery, ZodPipe } from '../common/zod';
import { AttachmentsService, MAX_ATTACHMENT_BYTES } from './attachments.service';

type Target = z.output<typeof attachmentTargetSchema>;

@ApiTags('attachments')
@ApiBearerAuth()
@Controller('businesses/:businessId/attachments')
export class AttachmentsController {
  constructor(private readonly attachments: AttachmentsService) {}

  /** Attach a receipt (PDF, PNG, JPEG, WebP; max 5 MB) to an expense, bill, invoice or journal entry. */
  @Post()
  @RequirePermission('attachments.manage')
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      required: ['file', 'entityType', 'entityId'],
      properties: {
        file: { type: 'string', format: 'binary' },
        entityType: { type: 'string', enum: [...ATTACHMENT_ENTITIES] },
        entityId: { type: 'string', format: 'uuid' },
      },
    },
  })
  @UseInterceptors(
    FileInterceptor('file', { limits: { fileSize: MAX_ATTACHMENT_BYTES, files: 1 } }),
  )
  upload(
    @Actor() a: ActorContext,
    @UploadedFile() file: Express.Multer.File | undefined,
    @Body(new ZodPipe(attachmentTargetSchema)) body: Target,
  ) {
    if (!file) throw AppError.unprocessable('FILE_REQUIRED', 'Attach the file as "file"');
    return this.attachments.upload(a, body.entityType, body.entityId, file);
  }

  @Get()
  @RequirePermission('attachments.view')
  @ApiZodQuery(attachmentTargetSchema)
  list(@CurrentMembership() m: Membership, @Query(new ZodPipe(attachmentTargetSchema)) q: Target) {
    return this.attachments.list(m.businessId, q.entityType, q.entityId);
  }

  @Get(':id/download')
  @RequirePermission('attachments.view')
  async download(@CurrentMembership() m: Membership, @Param('id', ParseUUIDPipe) id: string) {
    const { meta, stream } = await this.attachments.open(m.businessId, id);
    return new StreamableFile(stream, {
      type: meta.contentType,
      length: meta.size,
      disposition: `attachment; filename="${meta.fileName}"`,
    });
  }

  @Delete(':id')
  @HttpCode(204)
  @RequirePermission('attachments.manage')
  async remove(@Actor() a: ActorContext, @Param('id', ParseUUIDPipe) id: string) {
    await this.attachments.remove(a, id);
  }
}
