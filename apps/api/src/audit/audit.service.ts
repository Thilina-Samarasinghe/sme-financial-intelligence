import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';

export interface AuditEvent {
  businessId?: string | null;
  actorId?: string | null;
  /** e.g. "journal_entry.posted", "member.role_changed" */
  action: string;
  entityType: string;
  entityId?: string | null;
  before?: unknown;
  after?: unknown;
  ip?: string | null;
}

type Db = Prisma.TransactionClient | PrismaService;

const json = (v: unknown) =>
  v === undefined || v === null ? Prisma.DbNull : (v as Prisma.InputJsonValue);

/**
 * Append-only audit trail. Always pass the transaction client of the change
 * being recorded, so the log entry commits (or rolls back) with it.
 */
@Injectable()
export class AuditService {
  constructor(private readonly prisma: PrismaService) {}

  async record(db: Db, event: AuditEvent): Promise<void> {
    await db.auditLog.create({
      data: {
        businessId: event.businessId ?? null,
        actorId: event.actorId ?? null,
        action: event.action,
        entityType: event.entityType,
        entityId: event.entityId ?? null,
        before: json(event.before),
        after: json(event.after),
        ip: event.ip ?? null,
      },
    });
  }

  async list(businessId: string, opts: { cursor?: string; limit: number; entityType?: string }) {
    const rows = await this.prisma.auditLog.findMany({
      where: { businessId, ...(opts.entityType ? { entityType: opts.entityType } : {}) },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: opts.limit + 1,
      ...(opts.cursor ? { cursor: { id: opts.cursor }, skip: 1 } : {}),
    });
    const hasMore = rows.length > opts.limit;
    const items = hasMore ? rows.slice(0, opts.limit) : rows;
    return { items, nextCursor: hasMore ? items[items.length - 1]?.id : null };
  }
}
