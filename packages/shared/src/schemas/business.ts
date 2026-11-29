import { z } from 'zod';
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

export const createBusinessSchema = z.object({
  name: z.string().trim().min(2).max(120),
  type: businessTypeSchema.default('GENERAL'),
  baseCurrency: currencySchema,
  /** Month (1-12) the fiscal year starts. The Sri Lankan tax year starts in April. */
  fiscalYearStartMonth: z.number().int().min(1).max(12).default(4),
  timezone: z.string().default('Asia/Colombo'),
  registrationNo: z.string().max(50).optional(),
  vatNo: z.string().max(50).optional(),
});
export type CreateBusinessInput = z.infer<typeof createBusinessSchema>;
