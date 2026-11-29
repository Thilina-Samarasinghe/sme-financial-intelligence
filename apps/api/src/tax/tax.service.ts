import { Injectable } from '@nestjs/common';
import type { CreateTaxCodeInput, UpdateTaxCodeInput } from '@finsight/shared';
import { Prisma } from '@prisma/client';
import { AuditService } from '../audit/audit.service';
import { AppError } from '../common/app-error';
import type { ActorContext } from '../common/request-context';
import { PrismaService } from '../prisma/prisma.service';

/**
 * Default tax codes for a new business. Rates are configuration, not code:
 * owners can add codes (e.g. SSCL) or change rates when the law changes.
 * Existing documents keep the rate copied onto each line.
 */
export async function seedTaxCodes(
  tx: Prisma.TransactionClient,
  businessId: string,
): Promise<void> {
  const [vatOut, vatIn] = await Promise.all([
    tx.account.findFirst({
      where: { businessId, subtype: 'VAT_PAYABLE', isSystem: true },
      select: { id: true },
    }),
    tx.account.findFirst({
      where: { businessId, subtype: 'VAT_RECEIVABLE', isSystem: true },
      select: { id: true },
    }),
  ]);
  if (!vatOut) return;
  await tx.taxCode.createMany({
    data: [
      {
        businessId,
        code: 'VAT18',
        name: 'VAT 18%',
        rate: '0.18',
        salesAccountId: vatOut.id,
        purchaseAccountId: vatIn?.id ?? null,
      },
      {
        businessId,
        code: 'ZERO',
        name: 'Zero-rated / exempt',
        rate: '0',
        salesAccountId: vatOut.id,
        purchaseAccountId: vatIn?.id ?? null,
      },
    ],
  });
}

@Injectable()
export class TaxService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  list(businessId: string) {
    return this.prisma.taxCode.findMany({ where: { businessId }, orderBy: { code: 'asc' } });
  }

  async create(actor: ActorContext, input: CreateTaxCodeInput) {
    await this.assertAccount(actor.businessId, input.salesAccountId, 'LIABILITY', 'salesAccountId');
    if (input.purchaseAccountId) {
      await this.assertAccount(
        actor.businessId,
        input.purchaseAccountId,
        'ASSET',
        'purchaseAccountId',
      );
    }
    try {
      return await this.prisma.$transaction(async (tx) => {
        const code = await tx.taxCode.create({
          data: {
            ...input,
            purchaseAccountId: input.purchaseAccountId ?? null,
            businessId: actor.businessId,
          },
        });
        await this.audit.record(tx, {
          businessId: actor.businessId,
          actorId: actor.userId,
          action: 'tax_code.created',
          entityType: 'tax_code',
          entityId: code.id,
          after: input,
          ip: actor.ip,
        });
        return code;
      });
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
        throw AppError.conflict('TAX_CODE_EXISTS', `Tax code ${input.code} already exists`);
      }
      throw e;
    }
  }

  async update(actor: ActorContext, id: string, input: UpdateTaxCodeInput) {
    const before = await this.prisma.taxCode.findFirst({
      where: { id, businessId: actor.businessId },
    });
    if (!before) throw AppError.notFound('TAX_CODE_NOT_FOUND', 'Tax code not found');
    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.taxCode.update({ where: { id }, data: input });
      await this.audit.record(tx, {
        businessId: actor.businessId,
        actorId: actor.userId,
        action: 'tax_code.updated',
        entityType: 'tax_code',
        entityId: id,
        before: { name: before.name, rate: before.rate.toString(), isActive: before.isActive },
        after: input,
        ip: actor.ip,
      });
      return updated;
    });
  }

  private async assertAccount(
    businessId: string,
    id: string,
    type: 'ASSET' | 'LIABILITY',
    field: string,
  ) {
    const account = await this.prisma.account.findFirst({
      where: { id, businessId, isActive: true },
    });
    if (!account || account.type !== type) {
      throw AppError.unprocessable(
        'INVALID_ACCOUNT',
        `${field} must be an active ${type.toLowerCase()} account`,
      );
    }
  }
}
