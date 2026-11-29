import { Injectable } from '@nestjs/common';
import type { ClassificationRuleInput, UpdateClassificationRuleInput } from '@finsight/shared';
import { Prisma } from '@prisma/client';
import { AuditService } from '../audit/audit.service';
import { AppError } from '../common/app-error';
import type { ActorContext } from '../common/request-context';
import { PrismaService } from '../prisma/prisma.service';
import { normalizeDescription } from './statement';

@Injectable()
export class RulesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  list(businessId: string) {
    return this.prisma.classificationRule.findMany({
      where: { businessId },
      include: { account: { select: { code: true, name: true } } },
      orderBy: [{ priority: 'asc' }, { createdAt: 'asc' }],
    });
  }

  async create(actor: ActorContext, input: ClassificationRuleInput) {
    await this.assertAccount(actor.businessId, input.accountId);
    try {
      return await this.prisma.$transaction(async (tx) => {
        const rule = await tx.classificationRule.create({
          data: {
            ...input,
            pattern: normalizeDescription(input.pattern),
            taxCodeId: input.taxCodeId ?? null,
            businessId: actor.businessId,
            createdById: actor.userId,
          },
        });
        await this.audit.record(tx, {
          businessId: actor.businessId,
          actorId: actor.userId,
          action: 'classification_rule.created',
          entityType: 'classification_rule',
          entityId: rule.id,
          after: input,
          ip: actor.ip,
        });
        return rule;
      });
    } catch (e) {
      throw duplicate(e);
    }
  }

  async update(actor: ActorContext, id: string, input: UpdateClassificationRuleInput) {
    const rule = await this.prisma.classificationRule.findFirst({
      where: { id, businessId: actor.businessId },
    });
    if (!rule) throw AppError.notFound('RULE_NOT_FOUND', 'Rule not found');
    if (input.accountId) await this.assertAccount(actor.businessId, input.accountId);
    try {
      return await this.prisma.$transaction(async (tx) => {
        const updated = await tx.classificationRule.update({
          where: { id },
          data: {
            ...input,
            ...(input.pattern ? { pattern: normalizeDescription(input.pattern) } : {}),
          },
        });
        await this.audit.record(tx, {
          businessId: actor.businessId,
          actorId: actor.userId,
          action: 'classification_rule.updated',
          entityType: 'classification_rule',
          entityId: id,
          before: { pattern: rule.pattern, accountId: rule.accountId, isActive: rule.isActive },
          after: input,
          ip: actor.ip,
        });
        return updated;
      });
    } catch (e) {
      throw duplicate(e);
    }
  }

  async remove(actor: ActorContext, id: string): Promise<void> {
    const rule = await this.prisma.classificationRule.findFirst({
      where: { id, businessId: actor.businessId },
    });
    if (!rule) throw AppError.notFound('RULE_NOT_FOUND', 'Rule not found');
    await this.prisma.$transaction(async (tx) => {
      await tx.classificationRule.delete({ where: { id } });
      await this.audit.record(tx, {
        businessId: actor.businessId,
        actorId: actor.userId,
        action: 'classification_rule.deleted',
        entityType: 'classification_rule',
        entityId: id,
        before: { pattern: rule.pattern, accountId: rule.accountId },
        ip: actor.ip,
      });
    });
  }

  private async assertAccount(businessId: string, accountId: string) {
    const a = await this.prisma.account.findFirst({
      where: { id: accountId, businessId, isActive: true },
    });
    if (!a) throw AppError.unprocessable('INVALID_ACCOUNT', 'Account not found or inactive');
  }
}

function duplicate(e: unknown): unknown {
  if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
    return AppError.conflict(
      'RULE_EXISTS',
      'A rule with this pattern, match type and direction already exists',
    );
  }
  return e;
}
