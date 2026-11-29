import { Injectable } from '@nestjs/common';
import type { ContactInput, UpdateContactInput } from '@finsight/shared';
import { Prisma } from '@prisma/client';
import { AuditService } from '../audit/audit.service';
import { AppError } from '../common/app-error';
import type { ActorContext } from '../common/request-context';
import { PrismaService } from '../prisma/prisma.service';

export type ContactKind = 'customer' | 'supplier';

/** Customers and suppliers share one shape; the delegate is chosen by kind. */
@Injectable()
export class ContactsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  private delegate(db: Prisma.TransactionClient | PrismaService, kind: ContactKind) {
    // Identical models: the supplier delegate is typed as the customer one.
    return (kind === 'customer'
      ? db.customer
      : db.supplier) as unknown as PrismaService['customer'];
  }

  list(
    businessId: string,
    kind: ContactKind,
    opts: { search?: string; includeInactive?: boolean },
  ) {
    return this.delegate(this.prisma, kind).findMany({
      where: {
        businessId,
        ...(opts.includeInactive ? {} : { isActive: true }),
        ...(opts.search
          ? {
              OR: [
                { name: { contains: opts.search, mode: 'insensitive' } },
                { email: { contains: opts.search, mode: 'insensitive' } },
                { phone: { contains: opts.search } },
              ],
            }
          : {}),
      },
      orderBy: { name: 'asc' },
      take: 500,
    });
  }

  async get(businessId: string, kind: ContactKind, id: string) {
    const contact = await this.delegate(this.prisma, kind).findFirst({ where: { id, businessId } });
    if (!contact)
      throw AppError.notFound(`${kind.toUpperCase()}_NOT_FOUND`, `${cap(kind)} not found`);
    return contact;
  }

  async create(actor: ActorContext, kind: ContactKind, input: ContactInput) {
    try {
      return await this.prisma.$transaction(async (tx) => {
        const contact = await this.delegate(tx, kind).create({
          data: { ...input, businessId: actor.businessId },
        });
        await this.audit.record(tx, {
          businessId: actor.businessId,
          actorId: actor.userId,
          action: `${kind}.created`,
          entityType: kind,
          entityId: contact.id,
          after: input,
          ip: actor.ip,
        });
        return contact;
      });
    } catch (e) {
      throw duplicateName(e, kind, input.name);
    }
  }

  async update(actor: ActorContext, kind: ContactKind, id: string, input: UpdateContactInput) {
    const before = await this.get(actor.businessId, kind, id);
    try {
      return await this.prisma.$transaction(async (tx) => {
        const updated = await this.delegate(tx, kind).update({ where: { id }, data: input });
        await this.audit.record(tx, {
          businessId: actor.businessId,
          actorId: actor.userId,
          action: `${kind}.updated`,
          entityType: kind,
          entityId: id,
          before: Object.fromEntries(
            Object.keys(input).map((k) => [k, before[k as keyof typeof before]]),
          ),
          after: input,
          ip: actor.ip,
        });
        return updated;
      });
    } catch (e) {
      throw duplicateName(e, kind, input.name ?? before.name);
    }
  }
}

const cap = (s: string) => s[0]!.toUpperCase() + s.slice(1);

function duplicateName(e: unknown, kind: ContactKind, name: string): unknown {
  if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
    return AppError.conflict(
      `${kind.toUpperCase()}_EXISTS`,
      `A ${kind} named "${name}" already exists`,
    );
  }
  return e;
}
