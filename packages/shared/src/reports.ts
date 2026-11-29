import { z } from 'zod';
import { isoDateSchema } from './schemas/common';

/**
 * Response shapes of the financial statements and dashboard, shared by the
 * API (which builds them) and the web app (which renders them).
 * All amounts are decimal strings in the business base currency.
 */

export interface StatementLine {
  accountId: string | null;
  code: string | null;
  name: string;
  subtype: string | null;
  amount: string;
}

export interface StatementSection {
  key: string;
  label: string;
  lines: StatementLine[];
  total: string;
}

export interface ProfitAndLoss {
  from: string;
  to: string;
  currency: string;
  revenue: StatementSection;
  costOfSales: StatementSection;
  grossProfit: string;
  operatingExpenses: StatementSection;
  operatingProfit: string;
  otherIncome: StatementSection;
  netProfit: string;
  /** Percent of revenue with one decimal (e.g. "41.3"), null when revenue is zero. */
  grossMarginPct: string | null;
  netMarginPct: string | null;
  comparison: {
    from: string;
    to: string;
    revenue: string;
    grossProfit: string;
    netProfit: string;
  } | null;
}

export interface BalanceSheet {
  asOf: string;
  currency: string;
  fiscalYearStart: string;
  currentAssets: StatementSection;
  nonCurrentAssets: StatementSection;
  totalAssets: string;
  currentLiabilities: StatementSection;
  nonCurrentLiabilities: StatementSection;
  totalLiabilities: string;
  equity: StatementSection;
  totalEquity: string;
  totalLiabilitiesAndEquity: string;
  /** Assets = Liabilities + Equity. */
  balanced: boolean;
}

export interface CashFlowStatement {
  from: string;
  to: string;
  currency: string;
  method: 'direct';
  operating: StatementSection;
  investing: StatementSection;
  financing: StatementSection;
  netChange: string;
  openingCash: string;
  closingCash: string;
  /** opening + net change = closing cash per the ledger. */
  reconciled: boolean;
}

export interface Kpi {
  value: string | null;
  previous: string | null;
  /** Percent change vs the previous period, one decimal; null when not meaningful. */
  changePct: string | null;
}

export interface DashboardMonth {
  month: string; // YYYY-MM
  revenue: string;
  expenses: string;
  netProfit: string;
  cashEnd: string;
}

export interface DashboardSummary {
  month: string;
  from: string;
  to: string;
  currency: string;
  latestActivityMonth: string | null;
  kpis: {
    revenue: Kpi;
    expenses: Kpi;
    netProfit: Kpi;
    grossMarginPct: Kpi;
    netMarginPct: Kpi;
  };
  position: {
    asOf: string;
    cash: string;
    receivables: string;
    receivablesOverdue: string;
    payables: string;
    payablesDueNext30Days: string;
    /** Days sales outstanding over the last 90 days. */
    dso: string | null;
    /** Months of cash left at the average net outflow of the last 3 months; null when cash-generative. */
    runwayMonths: string | null;
  };
  monthly: DashboardMonth[];
  topExpenses: StatementLine[];
  overdueInvoices: Array<{
    id: string;
    number: string | null;
    customer: string;
    dueDate: string;
    daysOverdue: number;
    balance: string;
  }>;
  upcomingBills: Array<{
    id: string;
    reference: string | null;
    supplier: string;
    dueDate: string;
    balance: string;
  }>;
}

export const periodQuerySchema = z
  .object({
    from: isoDateSchema,
    to: isoDateSchema,
    /** Compare with the previous period of equal length. */
    compare: z
      .enum(['true', 'false'])
      .transform((v) => v === 'true')
      .optional(),
  })
  .refine((q) => q.from <= q.to, { message: '"from" must be on or before "to"', path: ['from'] });

export const asOfQuerySchema = z.object({ asOf: isoDateSchema.optional() });

export const dashboardQuerySchema = z.object({
  /** YYYY-MM; defaults to the latest month with posted activity. */
  month: z
    .string()
    .regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Month must be YYYY-MM')
    .optional(),
});
