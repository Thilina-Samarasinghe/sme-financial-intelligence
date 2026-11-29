import { Module } from '@nestjs/common';
import { LedgerModule } from '../ledger/ledger.module';
import { BillsService } from './bills.service';
import { ExpensesService } from './expenses.service';
import { BillsController, ExpensesController } from './purchases.controller';

@Module({
  imports: [LedgerModule],
  controllers: [BillsController, ExpensesController],
  providers: [BillsService, ExpensesService],
  exports: [BillsService, ExpensesService],
})
export class PurchasesModule {}
