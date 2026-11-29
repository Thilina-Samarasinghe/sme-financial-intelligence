import {
  CallHandler,
  ExecutionContext,
  HttpStatus,
  Injectable,
  NestInterceptor,
  SetMetadata,
} from '@nestjs/common';
import { HTTP_CODE_METADATA } from '@nestjs/common/constants';
import { Reflector } from '@nestjs/core';
import { Prisma } from '@prisma/client';
import type { Response } from 'express';
import { createHash } from 'node:crypto';
import { catchError, from, mergeMap, type Observable, of, throwError } from 'rxjs';
import { PrismaService } from '../prisma/prisma.service';
import { AppError } from './app-error';
import type { AppRequest } from './request-context';

const IDEMPOTENT = 'idempotent';
/** Opt a business-scoped mutating route into Idempotency-Key handling. */
export const Idempotent = () => SetMetadata(IDEMPOTENT, true);

const KEY_PATTERN = /^[\x21-\x7e]{8,255}$/;

/** JSON with sorted keys, so semantically equal bodies hash equally. */
export function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${stableStringify((value as Record<string, unknown>)[k])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

type Claim = { kind: 'new'; id: string } | { kind: 'replay'; status: number; body: unknown };

/**
 * Idempotency-Key support (Stripe-style):
 * - first request claims the key, runs, and stores its response;
 * - a retry with the same key and body gets the stored response (header Idempotent-Replayed: true);
 * - the same key with a different body is rejected (422);
 * - a retry while the first is still running gets 409.
 * A failed request releases its claim so it can be retried.
 */
@Injectable()
export class IdempotencyInterceptor implements NestInterceptor {
  constructor(
    private readonly reflector: Reflector,
    private readonly prisma: PrismaService,
  ) {}

  intercept(ctx: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (!this.reflector.get<boolean>(IDEMPOTENT, ctx.getHandler())) return next.handle();

    const req = ctx.switchToHttp().getRequest<AppRequest>();
    const res = ctx.switchToHttp().getResponse<Response>();
    const key = req.get('idempotency-key');
    const businessId = req.membership?.businessId;
    if (!key || !businessId) return next.handle();
    if (!KEY_PATTERN.test(key)) {
      throw new AppError(
        HttpStatus.BAD_REQUEST,
        'INVALID_IDEMPOTENCY_KEY',
        'Idempotency-Key must be 8-255 printable ASCII characters',
      );
    }

    const requestHash = createHash('sha256')
      .update(`${req.method} ${req.originalUrl.split('?')[0]}\n${stableStringify(req.body)}`)
      .digest('hex');
    const status: number =
      this.reflector.get<number>(HTTP_CODE_METADATA, ctx.getHandler()) ??
      (req.method === 'POST' ? HttpStatus.CREATED : HttpStatus.OK);

    return from(this.claim(businessId, key, requestHash)).pipe(
      mergeMap((claim) => {
        if (claim.kind === 'replay') {
          res.status(claim.status);
          res.setHeader('Idempotent-Replayed', 'true');
          return of(claim.body);
        }
        return next.handle().pipe(
          mergeMap(async (body: unknown) => {
            const stored = JSON.parse(JSON.stringify(body ?? null)) as Prisma.InputJsonValue;
            await this.prisma.idempotencyKey.update({
              where: { id: claim.id },
              data: { responseStatus: status, responseBody: stored ?? Prisma.JsonNull },
            });
            return body;
          }),
          catchError((err: unknown) =>
            from(
              this.prisma.idempotencyKey.delete({ where: { id: claim.id } }).catch(() => undefined),
            ).pipe(mergeMap(() => throwError(() => err))),
          ),
        );
      }),
    );
  }

  private async claim(businessId: string, key: string, requestHash: string): Promise<Claim> {
    try {
      const row = await this.prisma.idempotencyKey.create({
        data: { businessId, key, requestHash },
      });
      return { kind: 'new', id: row.id };
    } catch (e) {
      if (!(e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002')) throw e;
    }

    const existing = await this.prisma.idempotencyKey.findUnique({
      where: { businessId_key: { businessId, key } },
    });
    if (!existing) return this.claim(businessId, key, requestHash); // released meanwhile; try again
    if (existing.requestHash !== requestHash) {
      throw AppError.unprocessable(
        'IDEMPOTENCY_KEY_REUSED',
        'This Idempotency-Key was already used with a different request',
      );
    }
    if (existing.responseStatus === null) {
      throw AppError.conflict(
        'IDEMPOTENCY_IN_PROGRESS',
        'A request with this Idempotency-Key is still being processed',
      );
    }
    return { kind: 'replay', status: existing.responseStatus, body: existing.responseBody };
  }
}
