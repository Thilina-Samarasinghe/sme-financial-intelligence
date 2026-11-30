import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { BusinessesModule } from '../businesses/businesses.module';
import { ContactsModule } from '../contacts/contacts.module';
import { LedgerModule } from '../ledger/ledger.module';
import { PaymentsModule } from '../payments/payments.module';
import { PurchasesModule } from '../purchases/purchases.module';
import { RecurringModule } from '../recurring/recurring.module';
import { SalesModule } from '../sales/sales.module';
import { DemoController } from './demo.controller';
import { DemoService } from './demo.service';

@Module({
  imports: [
    AuthModule,
    BusinessesModule,
    ContactsModule,
    LedgerModule,
    SalesModule,
    PurchasesModule,
    PaymentsModule,
    RecurringModule,
  ],
  controllers: [DemoController],
  providers: [DemoService],
  exports: [DemoService],
})
export class DemoModule {}
