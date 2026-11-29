import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import {
  contactSchema,
  listContactsQuerySchema,
  updateContactSchema,
  type ContactInput,
  type UpdateContactInput,
} from '@finsight/shared';
import type { z } from 'zod';
import {
  Actor,
  type ActorContext,
  CurrentMembership,
  type Membership,
  RequirePermission,
} from '../common/request-context';
import { ApiZodBody, ApiZodQuery, ZodPipe } from '../common/zod';
import { type ContactKind, ContactsService } from './contacts.service';

type ListQuery = z.output<typeof listContactsQuerySchema>;

/** Same endpoints for customers and suppliers. */
function contactController(kind: ContactKind, path: string, tag: string) {
  @ApiTags(tag)
  @ApiBearerAuth()
  @Controller(`businesses/:businessId/${path}`)
  class ContactController {
    constructor(readonly contacts: ContactsService) {}

    @Get()
    @RequirePermission('contacts.view')
    @ApiZodQuery(listContactsQuerySchema)
    list(
      @CurrentMembership() m: Membership,
      @Query(new ZodPipe(listContactsQuerySchema)) q: ListQuery,
    ) {
      return this.contacts.list(m.businessId, kind, q);
    }

    @Get(':id')
    @RequirePermission('contacts.view')
    get(@CurrentMembership() m: Membership, @Param('id', ParseUUIDPipe) id: string) {
      return this.contacts.get(m.businessId, kind, id);
    }

    @Post()
    @RequirePermission('contacts.manage')
    @ApiZodBody(contactSchema)
    create(@Actor() actor: ActorContext, @Body(new ZodPipe(contactSchema)) body: ContactInput) {
      return this.contacts.create(actor, kind, body);
    }

    @Patch(':id')
    @RequirePermission('contacts.manage')
    @ApiZodBody(updateContactSchema)
    update(
      @Actor() actor: ActorContext,
      @Param('id', ParseUUIDPipe) id: string,
      @Body(new ZodPipe(updateContactSchema)) body: UpdateContactInput,
    ) {
      return this.contacts.update(actor, kind, id, body);
    }
  }
  return ContactController;
}

export const CustomersController = contactController('customer', 'customers', 'customers');
export const SuppliersController = contactController('supplier', 'suppliers', 'suppliers');
