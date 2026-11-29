import { z } from 'zod';
import { moneyAmountSchema } from './schemas/common';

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
