import { Global, Module } from '@nestjs/common';
import { ReportsModule } from '../reports/reports.module';
import { EmailController } from './email.controller';
import { MailerService } from './mailer.service';
import { ReportEmailService } from './report-email.service';

@Global()
@Module({
  imports: [ReportsModule],
  controllers: [EmailController],
  providers: [MailerService, ReportEmailService],
  exports: [MailerService, ReportEmailService],
})
export class EmailModule {}
