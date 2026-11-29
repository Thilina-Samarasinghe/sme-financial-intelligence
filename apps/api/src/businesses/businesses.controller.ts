import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Req,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import {
  addMemberSchema,
  createBusinessSchema,
  updateBusinessSchema,
  updateMemberSchema,
  type AddMemberInput,
  type CreateBusinessInput,
  type UpdateBusinessInput,
  type UpdateMemberInput,
} from '@finsight/shared';
import {
  Actor,
  type ActorContext,
  type AppRequest,
  type AuthUser,
  CurrentMembership,
  CurrentUser,
  type Membership,
  RequirePermission,
} from '../common/request-context';
import { ApiZodBody, ZodPipe } from '../common/zod';
import { BusinessesService } from './businesses.service';
import { MembersService } from './members.service';

@ApiTags('businesses')
@ApiBearerAuth()
@Controller('businesses')
export class BusinessesController {
  constructor(private readonly businesses: BusinessesService) {}

  @Post()
  @ApiZodBody(createBusinessSchema)
  create(
    @CurrentUser() user: AuthUser,
    @Body(new ZodPipe(createBusinessSchema)) body: CreateBusinessInput,
    @Req() req: AppRequest,
  ) {
    return this.businesses.create(user.id, body, req.ip);
  }

  @Get()
  list(@CurrentUser() user: AuthUser) {
    return this.businesses.listForUser(user.id);
  }

  @Get(':businessId')
  @RequirePermission('business.view')
  async get(@CurrentMembership() m: Membership) {
    return { ...(await this.businesses.get(m.businessId)), role: m.role };
  }

  @Patch(':businessId')
  @RequirePermission('business.manage')
  @ApiZodBody(updateBusinessSchema)
  update(
    @Actor() actor: ActorContext,
    @Body(new ZodPipe(updateBusinessSchema)) body: UpdateBusinessInput,
  ) {
    return this.businesses.update(actor, body);
  }
}

@ApiTags('members')
@ApiBearerAuth()
@Controller('businesses/:businessId/members')
export class MembersController {
  constructor(private readonly members: MembersService) {}

  @Get()
  @RequirePermission('members.view')
  list(@CurrentMembership() m: Membership) {
    return this.members.list(m.businessId);
  }

  @Post()
  @RequirePermission('members.manage')
  @ApiZodBody(addMemberSchema)
  add(@Actor() actor: ActorContext, @Body(new ZodPipe(addMemberSchema)) body: AddMemberInput) {
    return this.members.add(actor, body);
  }

  @Patch(':memberId')
  @RequirePermission('members.manage')
  @ApiZodBody(updateMemberSchema)
  changeRole(
    @Actor() actor: ActorContext,
    @Param('memberId', ParseUUIDPipe) memberId: string,
    @Body(new ZodPipe(updateMemberSchema)) body: UpdateMemberInput,
  ) {
    return this.members.changeRole(actor, memberId, body.role);
  }

  @Delete(':memberId')
  @HttpCode(204)
  @RequirePermission('members.manage')
  async remove(
    @Actor() actor: ActorContext,
    @Param('memberId', ParseUUIDPipe) memberId: string,
  ): Promise<void> {
    await this.members.remove(actor, memberId);
  }
}
