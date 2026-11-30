import { Module } from '@nestjs/common';
import { AgingController } from './aging.controller';
import { AgingService } from './aging.service';
import { DashboardService } from './dashboard.service';
import { StatementsController } from './statements.controller';
import { StatementsService } from './statements.service';

@Module({
  controllers: [AgingController, StatementsController],
  providers: [AgingService, StatementsService, DashboardService],
  exports: [AgingService, StatementsService, DashboardService],
})
export class ReportsModule {}
