import { Body, Controller, Get, HttpCode, Patch, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service';
import {
  Actor,
  type ActorContext,
  CurrentMembership,
  type Membership,
  RequirePermission,
} from '../common/request-context';
import { ApiZodBody, ZodPipe } from '../common/zod';
import { PrismaService } from '../prisma/prisma.service';
import { ReportEmailService } from './report-email.service';

const preferencesSchema = z.object({ reportEmails: z.boolean() });

@ApiTags('email')
@ApiBearerAuth()
@Controller('businesses/:businessId')
export class EmailController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly reports: ReportEmailService,
    private readonly audit: AuditService,
  ) {}

  /** The signed-in member's own notification settings for this business. */
  @Get('me/preferences')
  @RequirePermission('business.view')
  async preferences(@Actor() a: ActorContext, @CurrentMembership() m: Membership) {
    const row = await this.prisma.businessMember.findUniqueOrThrow({
      where: { businessId_userId: { businessId: m.businessId, userId: a.userId } },
      select: { reportEmails: true, role: true },
    });
    return {
      reportEmails: row.reportEmails,
      receivesReports: row.reportEmails && ['OWNER', 'ACCOUNTANT'].includes(row.role),
    };
  }

  @Patch('me/preferences')
  @RequirePermission('business.view')
  @ApiZodBody(preferencesSchema)
  async update(
    @Actor() a: ActorContext,
    @CurrentMembership() m: Membership,
    @Body(new ZodPipe(preferencesSchema)) body: z.infer<typeof preferencesSchema>,
  ) {
    await this.prisma.$transaction(async (tx) => {
      await tx.businessMember.update({
        where: { businessId_userId: { businessId: m.businessId, userId: a.userId } },
        data: { reportEmails: body.reportEmails },
      });
      await this.audit.record(tx, {
        businessId: m.businessId,
        actorId: a.userId,
        action: 'preferences.updated',
        entityType: 'business_member',
        entityId: a.userId,
        after: body,
        ip: a.ip,
      });
    });
    return this.preferences(a, m);
  }

  /** Email the latest monthly report to yourself, to see what it looks like. */
  @Post('reports/email-test')
  @HttpCode(200)
  @RequirePermission('reports.view')
  sendTest(@Actor() a: ActorContext, @CurrentMembership() m: Membership) {
    return this.reports.sendTest(m.businessId, a.userId);
  }
}
