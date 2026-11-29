import { Module } from '@nestjs/common';
import { CustomersController, SuppliersController } from './contacts.controller';
import { ContactsService } from './contacts.service';

@Module({
  controllers: [CustomersController, SuppliersController],
  providers: [ContactsService],
  exports: [ContactsService],
})
export class ContactsModule {}
