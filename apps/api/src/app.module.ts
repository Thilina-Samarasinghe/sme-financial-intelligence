import { Module } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { AccountsModule } from './accounts/accounts.module';
import { AttachmentsModule } from './attachments/attachments.module';
import { IngestionModule } from './ingestion/ingestion.module';
import { DemoModule } from './demo/demo.module';
import { EmailModule } from './email/email.module';
import { IntelligenceModule } from './intelligence/intelligence.module';
import { JobsModule } from './jobs/jobs.module';
import { RecurringModule } from './recurring/recurring.module';
import { AuditModule } from './audit/audit.module';
import { AuthModule } from './auth/auth.module';
import { JwtAuthGuard } from './auth/jwt-auth.guard';
import { BusinessAccessGuard } from './businesses/business-access.guard';
import { BusinessesModule } from './businesses/businesses.module';
import { ErrorFilter } from './common/error.filter';
import { IdempotencyInterceptor } from './common/idempotency.interceptor';
import { ConfigModule } from './config/config.module';
import { ENV, type Env } from './config/env';
import { HealthController } from './health/health.controller';
import { LedgerModule } from './ledger/ledger.module';
import { PaymentsModule } from './payments/payments.module';
import { PrismaModule } from './prisma/prisma.module';
import { PurchasesModule } from './purchases/purchases.module';
import { ReportsModule } from './reports/reports.module';
import { SalesModule } from './sales/sales.module';
import { TaxModule } from './tax/tax.module';
import { ContactsModule } from './contacts/contacts.module';

@Module({
  imports: [
    ConfigModule,
    PrismaModule,
    ThrottlerModule.forRootAsync({
      inject: [ENV],
      useFactory: (env: Env) => ({
        throttlers: [{ name: 'default', ttl: 60_000, limit: env.RATE_LIMIT_PER_MINUTE }],
        // Explicit switch, so the limiter itself can be tested (test/e2e/security.e2e.spec.ts).
        skipIf: () => !env.RATE_LIMIT_ENABLED,
      }),
    }),
    AuditModule,
    AuthModule,
    BusinessesModule,
    AccountsModule,
    LedgerModule,
    TaxModule,
    ContactsModule,
    SalesModule,
    PurchasesModule,
    PaymentsModule,
    ReportsModule,
    IngestionModule,
    RecurringModule,
    AttachmentsModule,
    JobsModule,
    IntelligenceModule,
    EmailModule,
    DemoModule,
  ],
  controllers: [HealthController],
  providers: [
    // Guards run in this order: rate limit -> authentication -> tenant membership + permission.
    { provide: APP_GUARD, useClass: ThrottlerGuard },
    { provide: APP_GUARD, useExisting: JwtAuthGuard },
    { provide: APP_GUARD, useExisting: BusinessAccessGuard },
    { provide: APP_INTERCEPTOR, useClass: IdempotencyInterceptor },
    { provide: APP_FILTER, useClass: ErrorFilter },
  ],
})
export class AppModule {}
