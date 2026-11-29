import { Injectable } from '@nestjs/common';
import type { CreateBusinessInput, UpdateBusinessInput } from '@finsight/shared';
import { chartTemplateFor } from '../accounts/chart-templates';
import { AuditService } from '../audit/audit.service';
import { AppError } from '../common/app-error';
import type { ActorContext } from '../common/request-context';
import { PrismaService } from '../prisma/prisma.service';
import { seedTaxCodes } from '../tax/tax.service';

@Injectable()
export class BusinessesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  /** Creates the business, makes the creator OWNER and seeds the chart of accounts, atomically. */
  async create(userId: string, input: CreateBusinessInput, ip?: string) {
    return this.prisma.$transaction(async (tx) => {
      const business = await tx.business.create({ data: input });
      await tx.businessMember.create({ data: { businessId: business.id, userId, role: 'OWNER' } });

      const template = chartTemplateFor(input.type);
      await tx.account.createMany({
        data: template.map((a) => ({
          businessId: business.id,
          code: a.code,
          name: a.name,
          type: a.type,
          subtype: a.subtype ?? null,
          isSystem: a.system ?? false,
          description: a.description ?? null,
        })),
      });
      await seedTaxCodes(tx, business.id);

      await this.audit.record(tx, {
        businessId: business.id,
        actorId: userId,
        action: 'business.created',
        entityType: 'business',
        entityId: business.id,
        after: { ...input, accountsSeeded: template.length },
        ip,
      });
      return { ...business, role: 'OWNER' as const };
    });
  }

  async listForUser(userId: string) {
    const memberships = await this.prisma.businessMember.findMany({
      where: { userId },
      include: { business: true },
      orderBy: { createdAt: 'asc' },
    });
    return memberships.map((m) => ({ ...m.business, role: m.role }));
  }

  async get(businessId: string) {
    const business = await this.prisma.business.findUnique({ where: { id: businessId } });
    if (!business) throw AppError.notFound('BUSINESS_NOT_FOUND', 'Business not found');
    return business;
  }

  async update(actor: ActorContext, input: UpdateBusinessInput) {
    return this.prisma.$transaction(async (tx) => {
      const before = await tx.business.findUniqueOrThrow({ where: { id: actor.businessId } });
      const after = await tx.business.update({ where: { id: actor.businessId }, data: input });
      await this.audit.record(tx, {
        businessId: actor.businessId,
        actorId: actor.userId,
        action: 'business.updated',
        entityType: 'business',
        entityId: actor.businessId,
        before: pick(before, Object.keys(input)),
        after: pick(after, Object.keys(input)),
        ip: actor.ip,
      });
      return after;
    });
  }
}

const pick = (obj: object, keys: string[]) =>
  Object.fromEntries(Object.entries(obj).filter(([k]) => keys.includes(k)));
