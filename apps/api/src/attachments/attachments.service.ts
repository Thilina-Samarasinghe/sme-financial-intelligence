import { Inject, Injectable } from '@nestjs/common';
import type { AttachmentEntity } from '@finsight/shared';
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { dirname, resolve, sep } from 'node:path';
import { AuditService } from '../audit/audit.service';
import { AppError } from '../common/app-error';
import type { ActorContext } from '../common/request-context';
import { ENV, type Env } from '../config/env';
import { PrismaService } from '../prisma/prisma.service';

export const MAX_ATTACHMENT_BYTES = 5 * 1024 * 1024;

/**
 * Content type from the file's first bytes, never from the client's claim or
 * the extension: only PDF, PNG, JPEG and WebP receipts are accepted.
 */
export function sniffContentType(buf: Buffer): string | null {
  if (buf.subarray(0, 5).toString('latin1') === '%PDF-') return 'application/pdf';
  if (buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])))
    return 'image/png';
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (
    buf.subarray(0, 4).toString('latin1') === 'RIFF' &&
    buf.subarray(8, 12).toString('latin1') === 'WEBP'
  )
    return 'image/webp';
  return null;
}

/** Keeps a display name safe for Content-Disposition (no path parts, quotes or control characters). */
export function safeFileName(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? 'file';
  const cleaned = base
    .replace(/[^\w.\- ()]+/g, '_')
    .replace(/^\.+/, '')
    .slice(0, 120);
  return cleaned || 'file';
}

@Injectable()
export class AttachmentsService {
  private readonly root: string;

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    @Inject(ENV) env: Env,
  ) {
    this.root = resolve(env.STORAGE_DIR);
  }

  async upload(
    actor: ActorContext,
    entityType: AttachmentEntity,
    entityId: string,
    file: { originalname: string; buffer: Buffer; size: number },
  ) {
    if (!file?.buffer?.length)
      throw AppError.unprocessable('EMPTY_FILE', 'The uploaded file is empty');
    if (file.size > MAX_ATTACHMENT_BYTES)
      throw AppError.unprocessable('FILE_TOO_LARGE', 'Attachments are limited to 5 MB');
    const contentType = sniffContentType(file.buffer);
    if (!contentType)
      throw AppError.unprocessable(
        'UNSUPPORTED_FILE_TYPE',
        'Only PDF, PNG, JPEG and WebP files are accepted',
      );
    await this.assertEntity(actor.businessId, entityType, entityId);

    const id = randomUUID();
    const storageKey = `${actor.businessId}/${id}`;
    const path = this.pathFor(storageKey);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, file.buffer, { flag: 'wx' });
    try {
      return await this.prisma.$transaction(async (tx) => {
        const a = await tx.attachment.create({
          data: {
            id,
            businessId: actor.businessId,
            entityType,
            entityId,
            fileName: safeFileName(file.originalname),
            contentType,
            size: file.size,
            sha256: createHash('sha256').update(file.buffer).digest('hex'),
            storageKey,
            uploadedById: actor.userId,
          },
        });
        await this.audit.record(tx, {
          businessId: actor.businessId,
          actorId: actor.userId,
          action: 'attachment.uploaded',
          entityType: 'attachment',
          entityId: id,
          after: { entityType, entityId, fileName: a.fileName, size: a.size, contentType },
          ip: actor.ip,
        });
        return toView(a);
      });
    } catch (e) {
      await rm(path, { force: true }); // no orphan files
      throw e;
    }
  }

  async list(businessId: string, entityType: AttachmentEntity, entityId: string) {
    const rows = await this.prisma.attachment.findMany({
      where: { businessId, entityType, entityId },
      orderBy: { createdAt: 'asc' },
    });
    return rows.map(toView);
  }

  async open(businessId: string, id: string) {
    const a = await this.prisma.attachment.findFirst({ where: { id, businessId } });
    if (!a) throw AppError.notFound('ATTACHMENT_NOT_FOUND', 'Attachment not found');
    return { meta: toView(a), stream: createReadStream(this.pathFor(a.storageKey)) };
  }

  async remove(actor: ActorContext, id: string): Promise<void> {
    const a = await this.prisma.attachment.findFirst({
      where: { id, businessId: actor.businessId },
    });
    if (!a) throw AppError.notFound('ATTACHMENT_NOT_FOUND', 'Attachment not found');
    await this.prisma.$transaction(async (tx) => {
      await tx.attachment.delete({ where: { id } });
      await this.audit.record(tx, {
        businessId: actor.businessId,
        actorId: actor.userId,
        action: 'attachment.deleted',
        entityType: 'attachment',
        entityId: id,
        before: {
          entityType: a.entityType,
          entityId: a.entityId,
          fileName: a.fileName,
          sha256: a.sha256,
        },
        ip: actor.ip,
      });
    });
    await rm(this.pathFor(a.storageKey), { force: true });
  }

  /** Storage keys are generated by us, but the resolved path is still confined to the storage root. */
  private pathFor(storageKey: string): string {
    const p = resolve(this.root, storageKey);
    if (!p.startsWith(this.root + sep)) throw new Error('storage path escapes the storage root');
    return p;
  }

  private async assertEntity(businessId: string, entityType: AttachmentEntity, entityId: string) {
    const where = { id: entityId, businessId };
    const found =
      entityType === 'expense'
        ? await this.prisma.expense.count({ where })
        : entityType === 'bill'
          ? await this.prisma.bill.count({ where })
          : entityType === 'invoice'
            ? await this.prisma.invoice.count({ where })
            : await this.prisma.journalEntry.count({ where });
    if (!found)
      throw AppError.notFound(
        'ENTITY_NOT_FOUND',
        `No ${entityType.replace('_', ' ')} with this id in the business`,
      );
  }
}

function toView(a: {
  id: string;
  entityType: string;
  entityId: string;
  fileName: string;
  contentType: string;
  size: number;
  sha256: string;
  createdAt: Date;
}) {
  return {
    id: a.id,
    entityType: a.entityType,
    entityId: a.entityId,
    fileName: a.fileName,
    contentType: a.contentType,
    size: a.size,
    sha256: a.sha256,
    createdAt: a.createdAt.toISOString(),
  };
}
