import { CanActivate, ExecutionContext, Injectable, Logger } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { can, type Permission } from '@finsight/shared';
import { AppError } from '../common/app-error';
import { type AppRequest, IS_PUBLIC, REQUIRED_PERMISSION } from '../common/request-context';
import { PrismaService } from '../prisma/prisma.service';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Global guard (runs after JwtAuthGuard) for every route with a :businessId param.
 *
 * - Non-members get 404, not 403, so business IDs cannot be probed.
 * - Members without the route's permission get 403.
 * - A route under :businessId without @RequirePermission is a programming error
 *   and is refused (fail closed) rather than left open.
 */
@Injectable()
export class BusinessAccessGuard implements CanActivate {
  private readonly logger = new Logger(BusinessAccessGuard.name);

  constructor(
    private readonly reflector: Reflector,
    private readonly prisma: PrismaService,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const req = ctx.switchToHttp().getRequest<AppRequest>();
    const raw: unknown = req.params?.businessId;
    if (raw === undefined) return true;
    const businessId = typeof raw === 'string' ? raw : '';

    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, [
      ctx.getHandler(),
      ctx.getClass(),
    ]);
    if (isPublic || !req.user) {
      this.logger.error(`Public route under :businessId: ${req.method} ${req.route?.path}`);
      throw AppError.forbidden();
    }

    const permission = this.reflector.getAllAndOverride<Permission | undefined>(
      REQUIRED_PERMISSION,
      [ctx.getHandler(), ctx.getClass()],
    );
    if (!permission) {
      this.logger.error(`Missing @RequirePermission on ${req.method} ${req.route?.path}`);
      throw AppError.forbidden();
    }

    const notFound = AppError.notFound('BUSINESS_NOT_FOUND', 'Business not found');
    if (!UUID.test(businessId)) throw notFound;

    const membership = await this.prisma.businessMember.findUnique({
      where: { businessId_userId: { businessId, userId: req.user.id } },
      include: {
        business: { select: { baseCurrency: true, timezone: true, fiscalYearStartMonth: true } },
      },
    });
    if (!membership) throw notFound;
    if (!can(membership.role, permission)) throw AppError.forbidden();

    req.membership = {
      businessId,
      role: membership.role,
      baseCurrency: membership.business.baseCurrency,
      fiscalYearStartMonth: membership.business.fiscalYearStartMonth,
      timezone: membership.business.timezone,
    };
    return true;
  }
}
