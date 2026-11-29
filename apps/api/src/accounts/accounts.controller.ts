import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import {
  accountTypeSchema,
  createAccountSchema,
  updateAccountSchema,
  type CreateAccountInput,
  type UpdateAccountInput,
} from '@finsight/shared';
import { z } from 'zod';
import {
  Actor,
  type ActorContext,
  CurrentMembership,
  type Membership,
  RequirePermission,
} from '../common/request-context';
import { ApiZodBody, ApiZodQuery, ZodPipe } from '../common/zod';
import { AccountsService } from './accounts.service';

const listQuery = z.object({
  type: accountTypeSchema.optional(),
  includeInactive: z
    .enum(['true', 'false'])
    .transform((v) => v === 'true')
    .optional(),
});

@ApiTags('accounts')
@ApiBearerAuth()
@Controller('businesses/:businessId/accounts')
export class AccountsController {
  constructor(private readonly accounts: AccountsService) {}

  @Get()
  @RequirePermission('accounts.view')
  @ApiZodQuery(listQuery)
  list(
    @CurrentMembership() m: Membership,
    @Query(new ZodPipe(listQuery)) q: z.output<typeof listQuery>,
  ) {
    return this.accounts.list(m.businessId, q);
  }

  @Get(':accountId')
  @RequirePermission('accounts.view')
  get(@CurrentMembership() m: Membership, @Param('accountId', ParseUUIDPipe) accountId: string) {
    return this.accounts.get(m.businessId, accountId);
  }

  @Post()
  @RequirePermission('accounts.manage')
  @ApiZodBody(createAccountSchema)
  create(
    @Actor() actor: ActorContext,
    @Body(new ZodPipe(createAccountSchema)) body: CreateAccountInput,
  ) {
    return this.accounts.create(actor, body);
  }

  @Patch(':accountId')
  @RequirePermission('accounts.manage')
  @ApiZodBody(updateAccountSchema)
  update(
    @Actor() actor: ActorContext,
    @Param('accountId', ParseUUIDPipe) accountId: string,
    @Body(new ZodPipe(updateAccountSchema)) body: UpdateAccountInput,
  ) {
    return this.accounts.update(actor, accountId, body);
  }
}
