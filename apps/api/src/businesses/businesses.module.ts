import { Module } from '@nestjs/common';
import { BusinessAccessGuard } from './business-access.guard';
import { BusinessesController, MembersController } from './businesses.controller';
import { BusinessesService } from './businesses.service';
import { MembersService } from './members.service';

@Module({
  controllers: [BusinessesController, MembersController],
  providers: [BusinessesService, MembersService, BusinessAccessGuard],
  exports: [BusinessAccessGuard, BusinessesService],
})
export class BusinessesModule {}
