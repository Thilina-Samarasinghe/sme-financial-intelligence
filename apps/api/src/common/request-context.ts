import { createParamDecorator, ExecutionContext, SetMetadata } from '@nestjs/common';
import type { Permission, Role } from '@finsight/shared';
import type { Request } from 'express';

export interface AuthUser {
  id: string;
  email: string;
}

export interface Membership {
  businessId: string;
  role: Role;
  baseCurrency: string;
  fiscalYearStartMonth: number;
  timezone: string;
}

export interface AppRequest extends Request {
  user?: AuthUser;
  membership?: Membership;
}

/** Who is acting, used for audit logs and tenant scoping. */
export interface ActorContext {
  userId: string;
  businessId: string;
  ip?: string;
}

export const IS_PUBLIC = 'isPublic';
/** Route does not require an access token. */
export const Public = () => SetMetadata(IS_PUBLIC, true);

export const REQUIRED_PERMISSION = 'requiredPermission';
/** Required on every route under /businesses/:businessId (the guard fails closed without it). */
export const RequirePermission = (permission: Permission) =>
  SetMetadata(REQUIRED_PERMISSION, permission);

export const CurrentUser = createParamDecorator((_: unknown, ctx: ExecutionContext): AuthUser => {
  const user = ctx.switchToHttp().getRequest<AppRequest>().user;
  if (!user) throw new Error('CurrentUser used on a public route');
  return user;
});

export const CurrentMembership = createParamDecorator(
  (_: unknown, ctx: ExecutionContext): Membership => {
    const membership = ctx.switchToHttp().getRequest<AppRequest>().membership;
    if (!membership) throw new Error('CurrentMembership used on a route without :businessId');
    return membership;
  },
);

/** Convenience: the acting user + business + client IP. */
export const Actor = createParamDecorator((_: unknown, ctx: ExecutionContext): ActorContext => {
  const req = ctx.switchToHttp().getRequest<AppRequest>();
  if (!req.user || !req.membership) throw new Error('Actor used on a route without :businessId');
  return { userId: req.user.id, businessId: req.membership.businessId, ip: req.ip };
});
