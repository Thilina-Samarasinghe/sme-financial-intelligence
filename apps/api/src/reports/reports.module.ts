import { Module } from '@nestjs/common';
import { AgingController } from './aging.controller';
import { AgingService } from './aging.service';

@Module({
  controllers: [AgingController],
  providers: [AgingService],
  exports: [AgingService],
})
export class ReportsModule {}
