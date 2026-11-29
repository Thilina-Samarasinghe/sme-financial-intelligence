import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiHeader, ApiTags } from '@nestjs/swagger';
import {
  journalEntryInputSchema,
  listJournalEntriesQuerySchema,
  reverseEntrySchema,
  trialBalanceQuerySchema,
  type JournalEntryInput,
  type ListJournalEntriesQuery,
  type ReverseEntryInput,
} from '@finsight/shared';
import { z } from 'zod';
import { todayIn } from '../common/format';
import { Idempotent } from '../common/idempotency.interceptor';
import {
  Actor,
  type ActorContext,
  CurrentMembership,
  type Membership,
  RequirePermission,
} from '../common/request-context';
import { ApiZodBody, ApiZodQuery, ZodPipe } from '../common/zod';
import { LedgerQueryService } from './ledger-query.service';
import { PostingService } from './posting.service';

const IdempotencyHeader = () =>
  ApiHeader({
    name: 'Idempotency-Key',
    required: false,
    description: 'Makes the request safe to retry',
  });

@ApiTags('ledger')
@ApiBearerAuth()
@Controller('businesses/:businessId/journal-entries')
export class JournalEntriesController {
  constructor(
    private readonly posting: PostingService,
    private readonly queries: LedgerQueryService,
  ) {}

  /** Post a manual journal entry. */
  @Post()
  @RequirePermission('ledger.post')
  @Idempotent()
  @IdempotencyHeader()
  @ApiZodBody(journalEntryInputSchema)
  post(
    @Actor() actor: ActorContext,
    @Body(new ZodPipe(journalEntryInputSchema)) body: JournalEntryInput,
  ) {
    return this.posting.post(actor, { ...body, sourceType: 'MANUAL' });
  }

  @Get()
  @RequirePermission('ledger.view')
  @ApiZodQuery(listJournalEntriesQuerySchema)
  list(
    @CurrentMembership() m: Membership,
    @Query(new ZodPipe(listJournalEntriesQuerySchema)) q: ListJournalEntriesQuery,
  ) {
    return this.queries.listEntries(m.businessId, q);
  }

  @Get(':entryId')
  @RequirePermission('ledger.view')
  get(@CurrentMembership() m: Membership, @Param('entryId', ParseUUIDPipe) entryId: string) {
    return this.queries.getEntry(m.businessId, entryId);
  }

  /** Cancel a posted entry by posting its mirror image. The original is never modified. */
  @Post(':entryId/reverse')
  @RequirePermission('ledger.post')
  @Idempotent()
  @IdempotencyHeader()
  @ApiZodBody(reverseEntrySchema)
  reverse(
    @Actor() actor: ActorContext,
    @CurrentMembership() m: Membership,
    @Param('entryId', ParseUUIDPipe) entryId: string,
    @Body(new ZodPipe(reverseEntrySchema)) body: ReverseEntryInput,
  ) {
    return this.posting.reverse(actor, entryId, body, m.timezone);
  }
}

@ApiTags('reports')
@ApiBearerAuth()
@Controller('businesses/:businessId/reports')
export class ReportsController {
  constructor(private readonly queries: LedgerQueryService) {}

  @Get('trial-balance')
  @RequirePermission('reports.view')
  @ApiZodQuery(trialBalanceQuerySchema)
  trialBalance(
    @CurrentMembership() m: Membership,
    @Query(new ZodPipe(trialBalanceQuerySchema)) q: z.output<typeof trialBalanceQuerySchema>,
  ) {
    return this.queries.trialBalance(m.businessId, m.baseCurrency, q.asOf ?? todayIn(m.timezone));
  }
}
