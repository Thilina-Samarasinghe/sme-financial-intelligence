import { z } from 'zod';
import { isoDateSchema, moneyAmountSchema } from './schemas/common';

/** Shapes returned by the intelligence endpoints (mirrors services/intelligence/app/schemas.py). */

export interface ForecastDay {
  date: string;
  p10: string;
  p50: string;
  p90: string;
  known: string;
  unscheduled: string;
}

export interface ForecastResult {
  asOf: string;
  model: string;
  daily: ForecastDay[];
  horizons: Array<{ days: number; p10: string; p50: string; p90: string }>;
  lowest: ForecastDay;
  expectedCollections: Array<{
    id: string;
    label: string;
    expectedDate: string;
    amount: string;
    delayDays: number;
    basis: 'customer' | 'all_customers' | 'due_date';
  }>;
  alerts: Array<{
    type: 'CASH_SHORTFALL';
    severity: 'warning' | 'critical';
    date: string;
    message: string;
  }>;
  backtest: {
    horizonDays: number;
    origins: number;
    candidates: Array<{ model: string; mae: number; rmse: number }>;
    coverage80: number | null;
  };
  notes: string[];
}

export interface StoredForecast {
  id: string;
  asOf: string;
  horizonDays: number;
  model: string;
  inputHash: string;
  createdAt: string;
  openingCash: string;
  /** Actual daily closing cash for the last 60 days, shown before the forecast on the chart. */
  history: Array<{ date: string; balance: string }>;
  payables: Array<{ id: string; label: string; dueDate: string; balance: string }>;
  scheduled: Array<{ date: string; amount: string; label: string }>;
  result: ForecastResult;
}

export interface AlertView {
  id: string;
  type: 'ANOMALY' | 'CASH_SHORTFALL';
  kind: string | null;
  severity: 'info' | 'warning' | 'critical';
  title: string;
  message: string;
  date: string | null;
  entityType: string | null;
  entityId: string | null;
  amount: string | null;
  status: 'OPEN' | 'DISMISSED' | 'RESOLVED';
  note: string | null;
  reviewedAt: string | null;
  createdAt: string;
}

export interface HealthScoreView {
  id: string;
  asOf: string;
  score: number;
  grade: 'Strong' | 'Healthy' | 'Watch' | 'At risk';
  components: Array<{
    key: string;
    label: string;
    value: number | null;
    display: string;
    score: number;
    weight: number;
    contribution: number;
    explanation: string;
  }>;
  metrics: Record<string, string>;
  method: string;
  createdAt: string;
}

export const runForecastSchema = z.object({
  horizonDays: z.number().int().min(7).max(180).default(90),
  /** Warn when the forecast balance may fall below this. */
  minCash: moneyAmountSchema.default('0'),
});
export type RunForecastInput = z.infer<typeof runForecastSchema>;

export const anomalyScanSchema = z.object({
  /** Flag items from the last N days; older history is the baseline. */
  windowDays: z.number().int().min(7).max(730).default(90),
});

export const ALERT_STATUSES = ['OPEN', 'DISMISSED', 'RESOLVED'] as const;
export const listAlertsQuerySchema = z.object({
  status: z.enum(ALERT_STATUSES).optional(),
  type: z.enum(['ANOMALY', 'CASH_SHORTFALL']).optional(),
  limit: z.coerce.number().int().min(1).max(500).default(200),
});

export const updateAlertSchema = z.object({
  status: z.enum(ALERT_STATUSES),
  note: z.string().trim().max(500).optional(),
});
export type UpdateAlertInput = z.infer<typeof updateAlertSchema>;

// ---------------------------------------------------------------------------
// Scenarios (Phase 6): mirrors services/intelligence/app/schemas.py
// ---------------------------------------------------------------------------

const label = z.string().trim().min(1).max(80);

export const scenarioAdjustmentSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('sales_change'),
    label: label.default('Sales change'),
    percent: z.number().min(-100).max(500),
    startDate: isoDateSchema.optional(),
  }),
  z.object({
    type: z.literal('recurring_cost'),
    label: label.default('Monthly cost'),
    monthlyAmount: moneyAmountSchema,
    dayOfMonth: z.number().int().min(1).max(31).default(1),
    startDate: isoDateSchema,
    endDate: isoDateSchema.optional(),
  }),
  z.object({
    type: z.literal('new_hire'),
    label: label.default('New employee'),
    monthlySalary: moneyAmountSchema,
    dayOfMonth: z.number().int().min(1).max(31).default(25),
    startDate: isoDateSchema,
  }),
  z.object({
    type: z.literal('one_off'),
    label: label.default('One-off'),
    /** Negative = money out (a stock purchase), positive = money in (a loan). */
    amount: z.string().regex(/^-?\d{1,15}(\.\d{1,4})?$/, 'Amount must be a decimal string'),
    date: isoDateSchema,
  }),
  z.object({
    type: z.literal('collection_delay'),
    label: label.default('Customers pay later'),
    days: z.number().int().min(-60).max(180),
  }),
]);
export type ScenarioAdjustment = z.infer<typeof scenarioAdjustmentSchema>;

export const runScenarioSchema = z.object({
  adjustments: z.array(scenarioAdjustmentSchema).max(20),
  horizonDays: z.number().int().min(7).max(180).default(90),
  minCash: moneyAmountSchema.default('0'),
});
export type RunScenarioInput = z.infer<typeof runScenarioSchema>;

export const saveScenarioSchema = z.object({
  name: z.string().trim().min(1).max(80),
  adjustments: z.array(scenarioAdjustmentSchema).max(20),
});
export type SaveScenarioInput = z.infer<typeof saveScenarioSchema>;

export interface ScenarioView {
  id: string;
  name: string;
  adjustments: ScenarioAdjustment[];
  createdAt: string;
  updatedAt: string;
}

export interface ScenarioResult {
  asOf: string;
  openingCash: string;
  /** True when the stored forecast for identical inputs was reused as the baseline. */
  baselineReused: boolean;
  baseline: ForecastResult;
  daily: ForecastDay[];
  horizons: ForecastResult['horizons'];
  lowest: ForecastDay;
  alerts: ForecastResult['alerts'];
  impact: Array<{ days: number; baselineP50: string; scenarioP50: string; difference: string }>;
  effects: Array<{ index: number; label: string; total: string; description: string }>;
  notes: string[];
}
