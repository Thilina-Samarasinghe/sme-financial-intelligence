import { Injectable } from '@nestjs/common';
import type { AddMemberInput, Role } from '@finsight/shared';
import { Prisma } from '@prisma/client';
import { AuditService } from '../audit/audit.service';
import { AppError } from '../common/app-error';
import type { ActorContext } from '../common/request-context';
import { PrismaService } from '../prisma/prisma.service';

const memberView = {
  id: true,
  role: true,
  createdAt: true,
  user: { select: { id: true, email: true, fullName: true } },
} satisfies Prisma.BusinessMemberSelect;

@Injectable()
export class MembersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  list(businessId: string) {
    return this.prisma.businessMember.findMany({
      where: { businessId },
      select: memberView,
      orderBy: { createdAt: 'asc' },
    });
  }

  /** Adds an existing user by email. (Email invitations for new users arrive with Phase 7 emails.) */
  async add(actor: ActorContext, input: AddMemberInput) {
    const user = await this.prisma.user.findUnique({ where: { email: input.email } });
    if (!user)
      throw AppError.notFound(
        'USER_NOT_FOUND',
        'No user with this email; ask them to register first',
      );

    try {
      return await this.prisma.$transaction(async (tx) => {
        const member = await tx.businessMember.create({
          data: { businessId: actor.businessId, userId: user.id, role: input.role },
          select: memberView,
        });
        await this.audit.record(tx, {
          businessId: actor.businessId,
          actorId: actor.userId,
          action: 'member.added',
          entityType: 'business_member',
          entityId: member.id,
          after: { userId: user.id, role: input.role },
          ip: actor.ip,
        });
        return member;
      });
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
        throw AppError.conflict('ALREADY_MEMBER', 'This user is already a member of the business');
      }
      throw e;
    }
  }

  async changeRole(actor: ActorContext, memberId: string, role: Role) {
    return this.prisma.$transaction(async (tx) => {
      const member = await this.lockAndLoad(tx, actor.businessId, memberId);
      if (member.role === role)
        return tx.businessMember.findUniqueOrThrow({ where: { id: memberId }, select: memberView });
      if (member.role === 'OWNER') await this.assertNotLastOwner(tx, actor.businessId);

      const updated = await tx.businessMember.update({
        where: { id: memberId },
        data: { role },
        select: memberView,
      });
      await this.audit.record(tx, {
        businessId: actor.businessId,
        actorId: actor.userId,
        action: 'member.role_changed',
        entityType: 'business_member',
        entityId: memberId,
        before: { role: member.role },
        after: { role },
        ip: actor.ip,
      });
      return updated;
    });
  }

  async remove(actor: ActorContext, memberId: string): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const member = await this.lockAndLoad(tx, actor.businessId, memberId);
      if (member.role === 'OWNER') await this.assertNotLastOwner(tx, actor.businessId);

      await tx.businessMember.delete({ where: { id: memberId } });
      await this.audit.record(tx, {
        businessId: actor.businessId,
        actorId: actor.userId,
        action: 'member.removed',
        entityType: 'business_member',
        entityId: memberId,
        before: { userId: member.userId, role: member.role },
        ip: actor.ip,
      });
    });
  }

  /**
   * Locks the business's membership rows so two concurrent demotions cannot
   * both pass the last-owner check.
   */
  private async lockAndLoad(tx: Prisma.TransactionClient, businessId: string, memberId: string) {
    await tx.$queryRaw`SELECT id FROM business_members WHERE business_id = ${businessId}::uuid FOR UPDATE`;
    const member = await tx.businessMember.findFirst({ where: { id: memberId, businessId } });
    if (!member) throw AppError.notFound('MEMBER_NOT_FOUND', 'Member not found');
    return member;
  }

  private async assertNotLastOwner(
    tx: Prisma.TransactionClient,
    businessId: string,
  ): Promise<void> {
    const owners = await tx.businessMember.count({ where: { businessId, role: 'OWNER' } });
    if (owners <= 1) {
      throw AppError.unprocessable('LAST_OWNER', 'A business must keep at least one owner');
    }
  }
}
