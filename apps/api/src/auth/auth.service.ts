import { randomBytes } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import type { LoginInput, RegisterInput } from '@finsight/shared';
import { Prisma } from '@prisma/client';
import { AuditService } from '../audit/audit.service';
import { AppError } from '../common/app-error';
import { PrismaService } from '../prisma/prisma.service';
import { PasswordService } from './password.service';
import { TokenService } from './token.service';

export interface ClientMeta {
  ip?: string;
  userAgent?: string;
}

export interface AuthResult {
  user: { id: string; email: string; fullName: string };
  accessToken: string;
  expiresIn: number;
  refreshToken: string;
  refreshExpiresAt: Date;
}

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly passwords: PasswordService,
    private readonly tokens: TokenService,
    private readonly audit: AuditService,
  ) {}

  async register(input: RegisterInput, meta: ClientMeta): Promise<AuthResult> {
    const passwordHash = await this.passwords.hash(input.password);
    try {
      return await this.prisma.$transaction(async (tx) => {
        const user = await tx.user.create({
          data: { email: input.email, passwordHash, fullName: input.fullName },
        });
        await this.audit.record(tx, {
          actorId: user.id,
          action: 'user.registered',
          entityType: 'user',
          entityId: user.id,
          ip: meta.ip,
        });
        return this.issue(tx, user, meta);
      });
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
        throw AppError.conflict('EMAIL_TAKEN', 'An account with this email already exists');
      }
      throw e;
    }
  }

  /**
   * A throwaway demo visitor (Phase 8): a random email on a reserved domain and a random
   * password nobody knows, so the account is reachable only through the session issued here.
   */
  async demoVisitor(meta: ClientMeta): Promise<AuthResult> {
    const id = randomBytes(6).toString('hex');
    const passwordHash = await this.passwords.hash(randomBytes(24).toString('base64url'));
    return this.prisma.$transaction(async (tx) => {
      const user = await tx.user.create({
        data: {
          email: `visitor-${id}@demo.finsight.invalid`,
          passwordHash,
          fullName: 'Demo visitor',
        },
      });
      await this.audit.record(tx, {
        actorId: user.id,
        action: 'user.demo_started',
        entityType: 'user',
        entityId: user.id,
        ip: meta.ip,
      });
      return this.issue(tx, user, meta);
    });
  }

  async login(input: LoginInput, meta: ClientMeta): Promise<AuthResult> {
    const user = await this.prisma.user.findUnique({ where: { email: input.email } });
    const ok = await this.passwords.verify(user?.passwordHash ?? null, input.password);
    if (!user || !ok) {
      throw AppError.unauthorized('INVALID_CREDENTIALS', 'Email or password is incorrect');
    }
    return this.prisma.$transaction((tx) => this.issue(tx, user, meta));
  }

  /**
   * Rotating refresh tokens with reuse detection: every refresh revokes the
   * presented token and issues a new one. Presenting an already-revoked token
   * means it was stolen or replayed, so every session of that user is revoked.
   */
  async refresh(refreshToken: string | undefined, meta: ClientMeta): Promise<AuthResult> {
    if (!refreshToken) throw AppError.unauthorized('NO_REFRESH_TOKEN', 'Refresh token missing');
    const tokenHash = TokenService.hashRefresh(refreshToken);

    return this.prisma
      .$transaction(async (tx) => {
        const session = await tx.session.findUnique({
          where: { tokenHash },
          include: { user: true },
        });
        if (!session)
          throw AppError.unauthorized('INVALID_REFRESH_TOKEN', 'Refresh token is invalid');

        if (session.revokedAt) {
          await tx.session.updateMany({
            where: { userId: session.userId, revokedAt: null },
            data: { revokedAt: new Date() },
          });
          await this.audit.record(tx, {
            actorId: session.userId,
            action: 'session.reuse_detected',
            entityType: 'session',
            entityId: session.id,
            ip: meta.ip,
          });
          this.logger.warn(
            `Refresh token reuse detected for user ${session.userId}; all sessions revoked`,
          );
          return { reuse: true } as const;
        }

        if (session.expiresAt <= new Date()) {
          throw AppError.unauthorized(
            'REFRESH_TOKEN_EXPIRED',
            'Session expired, please log in again',
          );
        }

        // Conditional revoke: if a concurrent refresh already rotated this token, count is 0.
        const { count } = await tx.session.updateMany({
          where: { id: session.id, revokedAt: null },
          data: { revokedAt: new Date() },
        });
        if (count === 0)
          throw AppError.unauthorized('INVALID_REFRESH_TOKEN', 'Refresh token is invalid');

        return this.issue(tx, session.user, meta);
      })
      .then((r) => {
        // Throw outside the transaction so the revocations above are committed.
        if ('reuse' in r)
          throw AppError.unauthorized(
            'REFRESH_TOKEN_REUSED',
            'Session revoked, please log in again',
          );
        return r;
      });
  }

  async logout(refreshToken: string | undefined): Promise<void> {
    if (!refreshToken) return;
    await this.prisma.session.updateMany({
      where: { tokenHash: TokenService.hashRefresh(refreshToken), revokedAt: null },
      data: { revokedAt: new Date() },
    });
  }

  async me(userId: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      include: {
        memberships: {
          include: {
            business: { select: { id: true, name: true, type: true, baseCurrency: true } },
          },
          orderBy: { createdAt: 'asc' },
        },
      },
    });
    if (!user) throw AppError.unauthorized('INVALID_TOKEN', 'User no longer exists');
    return {
      id: user.id,
      email: user.email,
      fullName: user.fullName,
      businesses: user.memberships.map((m) => ({ ...m.business, role: m.role })),
    };
  }

  private async issue(
    tx: Prisma.TransactionClient,
    user: { id: string; email: string; fullName: string },
    meta: ClientMeta,
  ): Promise<AuthResult> {
    const { token, hash } = this.tokens.newRefreshToken();
    const refreshExpiresAt = new Date(Date.now() + this.tokens.refreshTtlMs);
    await tx.session.create({
      data: {
        userId: user.id,
        tokenHash: hash,
        expiresAt: refreshExpiresAt,
        ip: meta.ip ?? null,
        userAgent: meta.userAgent?.slice(0, 255) ?? null,
      },
    });
    return {
      user: { id: user.id, email: user.email, fullName: user.fullName },
      accessToken: await this.tokens.signAccess(user),
      expiresIn: this.tokens.accessTtlSeconds,
      refreshToken: token,
      refreshExpiresAt,
    };
  }
}
