import { Controller, HttpCode, Inject, Post, Req, Res } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { Response } from 'express';
import { clientMeta, sendSession } from '../auth/auth.controller';
import { AuthService } from '../auth/auth.service';
import { AppError } from '../common/app-error';
import { type AppRequest, Public } from '../common/request-context';
import { ENV, type Env } from '../config/env';
import { IntelligenceJobs } from '../intelligence/intelligence.jobs';
import { DemoService } from './demo.service';

@ApiTags('auth')
@Controller('auth')
export class DemoController {
  constructor(
    private readonly auth: AuthService,
    private readonly demo: DemoService,
    private readonly intelligence: IntelligenceJobs,
    @Inject(ENV) private readonly env: Env,
  ) {}

  /**
   * "Try the demo": signs in a new visitor with a private, freshly seeded cafe
   * (six months of trading). Off unless DEMO_ENABLED=true; 5 per IP per hour.
   */
  @Public()
  @Throttle({ default: { limit: 5, ttl: 3_600_000 } })
  @Post('demo')
  @HttpCode(201)
  async start(@Req() req: AppRequest, @Res({ passthrough: true }) res: Response) {
    if (!this.env.DEMO_ENABLED)
      throw AppError.notFound('DEMO_DISABLED', 'The demo is not enabled on this server');
    const meta = clientMeta(req);
    const session = await this.auth.demoVisitor(meta);
    const seeded = await this.demo.seed(session.user.id, meta.ip);
    // Forecast, anomaly scan and health score run in the background (the worker picks them up).
    await this.intelligence.enqueueAll(seeded.businessId, 'demo');
    return { ...sendSession(res, session, this.env), businessId: seeded.businessId };
  }
}
