import { Global, Module } from '@nestjs/common';
import { RecurringModule } from '../recurring/recurring.module';
import { ReportsModule } from '../reports/reports.module';
import { InputsService } from './inputs.service';
import { IntelligenceClient } from './intelligence.client';
import { AlertsController, IntelligenceController } from './intelligence.controller';
import { IntelligenceJobs } from './intelligence.jobs';
import { IntelligenceService } from './intelligence.service';
import { ScenariosController } from './scenarios.controller';
import { ScenariosService } from './scenarios.service';

/** Global so other modules (bank import classification) can reach the intelligence client. */
@Global()
@Module({
  imports: [ReportsModule, RecurringModule],
  controllers: [IntelligenceController, AlertsController, ScenariosController],
  providers: [
    IntelligenceClient,
    InputsService,
    IntelligenceService,
    IntelligenceJobs,
    ScenariosService,
  ],
  exports: [IntelligenceClient, IntelligenceService, IntelligenceJobs],
})
export class IntelligenceModule {}
