import { Module } from '@nestjs/common';
import { JournalEntriesController, ReportsController } from './ledger.controller';
import { LedgerQueryService } from './ledger-query.service';
import { PostingService } from './posting.service';

@Module({
  controllers: [JournalEntriesController, ReportsController],
  providers: [PostingService, LedgerQueryService],
  exports: [PostingService, LedgerQueryService],
})
export class LedgerModule {}
