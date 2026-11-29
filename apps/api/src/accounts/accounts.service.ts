import { Injectable } from '@nestjs/common';
import type { AccountType, CreateAccountInput, UpdateAccountInput } from '@finsight/shared';
import { Prisma } from '@prisma/client';
import { AuditService } from '../audit/audit.service';
import { AppError } from '../common/app-error';
import type { ActorContext } from '../common/request-context';
import { PrismaService } from '../prisma/prisma.service';

@Injectable()
export class AccountsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  list(businessId: string, opts: { type?: AccountType; includeInactive?: boolean } = {}) {
    return this.prisma.account.findMany({
      where: {
        businessId,
        ...(opts.type ? { type: opts.type } : {}),
        ...(opts.includeInactive ? {} : { isActive: true }),
      },
      orderBy: { code: 'asc' },
    });
  }

  async get(businessId: string, accountId: string) {
    const account = await this.prisma.account.findFirst({ where: { id: accountId, businessId } });
    if (!account) throw AppError.notFound('ACCOUNT_NOT_FOUND', 'Account not found');
    return account;
  }

  async create(actor: ActorContext, input: CreateAccountInput) {
    if (input.parentId) await this.assertValidParent(actor.businessId, input.parentId, input.type);
    try {
      return await this.prisma.$transaction(async (tx) => {
        const account = await tx.account.create({
          data: { ...input, businessId: actor.businessId },
        });
        await this.audit.record(tx, {
          businessId: actor.businessId,
          actorId: actor.userId,
          action: 'account.created',
          entityType: 'account',
          entityId: account.id,
          after: input,
          ip: actor.ip,
        });
        return account;
      });
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
        throw AppError.conflict('ACCOUNT_CODE_TAKEN', `Account code ${input.code} already exists`);
      }
      throw e;
    }
  }

  async update(actor: ActorContext, accountId: string, input: UpdateAccountInput) {
    const account = await this.get(actor.businessId, accountId);

    if (input.isActive === false && account.isSystem) {
      throw AppError.unprocessable(
        'SYSTEM_ACCOUNT',
        `${account.code} ${account.name} is a system account and cannot be deactivated`,
      );
    }
    if (input.parentId) {
      await this.assertValidParent(actor.businessId, input.parentId, account.type, account.id);
    }

    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.account.update({ where: { id: account.id }, data: input });
      await this.audit.record(tx, {
        businessId: actor.businessId,
        actorId: actor.userId,
        action: 'account.updated',
        entityType: 'account',
        entityId: account.id,
        before: Object.fromEntries(
          Object.keys(input).map((k) => [k, account[k as keyof typeof account]]),
        ),
        after: input,
        ip: actor.ip,
      });
      return updated;
    });
  }

  /** Parent must be in the same business, of the same type, and not create a cycle. */
  private async assertValidParent(
    businessId: string,
    parentId: string,
    type: AccountType,
    selfId?: string,
  ) {
    const parent = await this.prisma.account.findFirst({ where: { id: parentId, businessId } });
    if (!parent) throw AppError.unprocessable('INVALID_PARENT', 'Parent account not found');
    if (parent.type !== type) {
      throw AppError.unprocessable(
        'INVALID_PARENT',
        'Parent account must have the same account type',
      );
    }
    if (!selfId) return;

    // Walk up from the proposed parent; reaching self means a cycle.
    let cursor: string | null = parent.id;
    for (let depth = 0; cursor && depth < 50; depth++) {
      if (cursor === selfId)
        throw AppError.unprocessable('INVALID_PARENT', 'Account hierarchy cannot contain a cycle');
      const next: { parentId: string | null } | null = await this.prisma.account.findUnique({
        where: { id: cursor },
        select: { parentId: true },
      });
      cursor = next?.parentId ?? null;
    }
  }
}
