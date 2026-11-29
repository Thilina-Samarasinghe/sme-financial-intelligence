import { z } from 'zod';
import { emailSchema } from './auth';
import { currencySchema } from './common';

export const ROLES = ['OWNER', 'ACCOUNTANT', 'STAFF', 'VIEWER'] as const;
export const roleSchema = z.enum(ROLES);
export type Role = z.infer<typeof roleSchema>;

export const BUSINESS_TYPES = [
  'GENERAL',
  'RETAIL',
  'SERVICES',
  'RESTAURANT',
  'DISTRIBUTION',
] as const;
export const businessTypeSchema = z.enum(BUSINESS_TYPES);
export type BusinessType = z.infer<typeof businessTypeSchema>;

export const createBusinessSchema = z.object({
  name: z.string().trim().min(2).max(120),
  type: businessTypeSchema.default('GENERAL'),
  baseCurrency: currencySchema,
  /** Month (1-12) the fiscal year starts. The Sri Lankan tax year starts in April. */
  fiscalYearStartMonth: z.number().int().min(1).max(12).default(4),
  timezone: z.string().min(1).max(64).default('Asia/Colombo'),
  registrationNo: z.string().trim().max(50).optional(),
  vatNo: z.string().trim().max(50).optional(),
});
export type CreateBusinessInput = z.infer<typeof createBusinessSchema>;

/** Base currency and type are fixed after creation (the ledger depends on them). */
export const updateBusinessSchema = createBusinessSchema
  .pick({
    name: true,
    fiscalYearStartMonth: true,
    timezone: true,
    registrationNo: true,
    vatNo: true,
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'At least one field is required');
export type UpdateBusinessInput = z.infer<typeof updateBusinessSchema>;

export const addMemberSchema = z.object({
  email: emailSchema,
  role: roleSchema,
});
export type AddMemberInput = z.infer<typeof addMemberSchema>;

export const updateMemberSchema = z.object({ role: roleSchema });
export type UpdateMemberInput = z.infer<typeof updateMemberSchema>;
