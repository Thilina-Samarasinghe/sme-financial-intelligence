import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { Response } from 'express';
import { AppError } from './app-error';

interface ErrorBody {
  error: { code: string; message: string; details?: unknown };
}

/**
 * Database rule violations (see the ledger_integrity migration) mapped to HTTP.
 * The application validates first, so these mostly fire on races or bugs,
 * but they guarantee a clean 4xx instead of a 500 either way.
 */
const SQLSTATE_MAP: Record<string, [HttpStatus, string, string]> = {
  LG001: [
    HttpStatus.CONFLICT,
    'LEDGER_IMMUTABLE',
    'Posted journal entries cannot be changed; post a reversal instead',
  ],
  LG002: [HttpStatus.UNPROCESSABLE_ENTITY, 'UNBALANCED_ENTRY', 'Journal entry does not balance'],
  LG003: [
    HttpStatus.UNPROCESSABLE_ENTITY,
    'INVALID_ENTRY_STATE',
    'Journal entries must be created as drafts',
  ],
  LG004: [
    HttpStatus.UNPROCESSABLE_ENTITY,
    'CROSS_TENANT_REFERENCE',
    'Referenced record belongs to another business',
  ],
  LG005: [
    HttpStatus.UNPROCESSABLE_ENTITY,
    'INVALID_REVERSAL',
    'Only posted entries can be reversed',
  ],
  LG006: [HttpStatus.CONFLICT, 'AUDIT_LOG_IMMUTABLE', 'Audit log is append-only'],
  LG007: [
    HttpStatus.UNPROCESSABLE_ENTITY,
    'TENANT_CHANGE_FORBIDDEN',
    'Records cannot move between businesses',
  ],
  LG008: [
    HttpStatus.CONFLICT,
    'DOCUMENT_IMMUTABLE',
    'This document has been posted and can no longer be changed; void it instead',
  ],
  LG009: [
    HttpStatus.CONFLICT,
    'PAID_AMOUNT_MISMATCH',
    'Amount paid does not match the payments applied',
  ],
  '23503': [
    HttpStatus.UNPROCESSABLE_ENTITY,
    'INVALID_REFERENCE',
    'Referenced record does not exist',
  ],
  '23505': [HttpStatus.CONFLICT, 'DUPLICATE', 'A record with these values already exists'],
  '23514': [HttpStatus.UNPROCESSABLE_ENTITY, 'CONSTRAINT_VIOLATION', 'Value violates a data rule'],
};

/** Prisma surfaces custom SQLSTATEs only inside the message text. */
export function extractSqlState(message: string): string | undefined {
  return /code: "([0-9A-Z]{5})"/.exec(message)?.[1] ?? /\b(LG00\d)\b/.exec(message)?.[1];
}

@Catch()
export class ErrorFilter implements ExceptionFilter {
  private readonly logger = new Logger('ErrorFilter');

  catch(exception: unknown, host: ArgumentsHost): void {
    const res = host.switchToHttp().getResponse<Response>();
    const [status, body] = this.toResponse(exception);
    if (status >= 500) this.logger.error(exception instanceof Error ? exception.stack : exception);
    res.status(status).json(body);
  }

  private toResponse(e: unknown): [number, ErrorBody] {
    if (e instanceof AppError) {
      return [e.status, { error: { code: e.code, message: e.message, details: e.details } }];
    }

    if (e instanceof Prisma.PrismaClientKnownRequestError) {
      if (e.code === 'P2002') {
        return [
          409,
          {
            error: {
              code: 'DUPLICATE',
              message: 'A record with these values already exists',
              details: e.meta,
            },
          },
        ];
      }
      if (e.code === 'P2003') {
        return [
          422,
          { error: { code: 'INVALID_REFERENCE', message: 'Referenced record does not exist' } },
        ];
      }
      if (e.code === 'P2025') {
        return [404, { error: { code: 'NOT_FOUND', message: 'Record not found' } }];
      }
    }

    if (
      e instanceof Prisma.PrismaClientUnknownRequestError ||
      e instanceof Prisma.PrismaClientKnownRequestError
    ) {
      const state = extractSqlState(e.message);
      const mapped = state ? SQLSTATE_MAP[state] : undefined;
      if (mapped) {
        const [status, code, message] = mapped;
        return [status, { error: { code, message, details: { sqlstate: state } } }];
      }
    }

    if (e instanceof HttpException) {
      const status = e.getStatus();
      const code =
        status === 404
          ? 'NOT_FOUND'
          : status === 429
            ? 'RATE_LIMITED'
            : (HttpStatus[status] ?? 'HTTP_ERROR');
      return [status, { error: { code, message: e.message } }];
    }

    return [500, { error: { code: 'INTERNAL_ERROR', message: 'An unexpected error occurred' } }];
  }
}
