import { Module } from '@nestjs/common';
import { LedgerModule } from '../ledger/ledger.module';
import { PaymentsModule } from '../payments/payments.module';
import { PurchasesModule } from '../purchases/purchases.module';
import { BankImportsService } from './bank-imports.service';
import { ClassifierService } from './classifier.service';
import { BankImportsController, RulesController } from './ingestion.controller';
import { RulesService } from './rules.service';

@Module({
  imports: [LedgerModule, PaymentsModule, PurchasesModule],
  controllers: [BankImportsController, RulesController],
  providers: [BankImportsService, ClassifierService, RulesService],
})
export class IngestionModule {}
