import { Controller, Get, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { CurrentMembership, type Membership, RequirePermission } from '../common/request-context';
import { ApiZodQuery, ZodPipe } from '../common/zod';
import { AuditService } from './audit.service';

const listQuery = z.object({
  cursor: z.uuid().optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  entityType: z.string().max(60).optional(),
});

@ApiTags('audit')
@ApiBearerAuth()
@Controller('businesses/:businessId/audit-logs')
export class AuditController {
  constructor(private readonly audit: AuditService) {}

  @Get()
  @RequirePermission('audit.view')
  @ApiZodQuery(listQuery)
  list(
    @CurrentMembership() m: Membership,
    @Query(new ZodPipe(listQuery)) q: z.output<typeof listQuery>,
  ) {
    return this.audit.list(m.businessId, q);
  }
}
