import { HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import type { ForecastResult, ScenarioAdjustment, ScenarioResult } from '@finsight/shared';
import { AppError } from '../common/app-error';
import { ENV, type Env } from '../config/env';

// Request shapes of the Python service (services/intelligence/app/schemas.py).
export interface ForecastRequest {
  asOf: string;
  horizonDays: number;
  openingCash: string;
  history: Array<{ date: string; net: string }>;
  receivables: Array<{
    id: string;
    label: string;
    customerId: string;
    dueDate: string;
    balance: string;
  }>;
  customerDelays: Record<string, number[]>;
  payables: Array<{ id: string; label: string; dueDate: string; balance: string }>;
  scheduled: Array<{ date: string; amount: string; label: string }>;
  threshold: string;
}

export interface AnomalyRequest {
  asOf: string;
  windowStart: string;
  transactions: Array<{
    id: string;
    date: string;
    category: string;
    categoryName: string;
    counterparty: string;
    amount: string;
    direction: 'IN' | 'OUT';
  }>;
  dailyRevenue: Array<{ date: string; amount: string }>;
}

export interface AnomalyFlag {
  id: string;
  kind: 'AMOUNT_OUTLIER' | 'DUPLICATE_PAYMENT' | 'LARGE_ONE_OFF' | 'REVENUE_DROP';
  date: string;
  severity: 'info' | 'warning' | 'critical';
  score: number;
  amount: string;
  reason: string;
  category: string | null;
  relatedId: string | null;
}

export interface ClassifyRequest {
  training: Array<{ text: string; label: string }>;
  items: Array<{ id: string; text: string }>;
  minExamples?: number;
}

export interface ClassifyResponse {
  trained: boolean;
  reason: string | null;
  examples: number;
  classes: number;
  predictions: Array<{
    id: string;
    label: string;
    probability: number;
    alternatives: Array<{ label: string; probability: number }>;
  }>;
}

export interface ScenarioRequest {
  base: ForecastRequest;
  salesHistory: Array<{ date: string; net: string }>;
  adjustments: ScenarioAdjustment[];
  baseline?: ForecastResult;
}

export interface HealthRequest {
  asOf: string;
  metrics: Record<
    | 'currentAssets'
    | 'currentLiabilities'
    | 'revenue12m'
    | 'netProfit12m'
    | 'revenue3m'
    | 'operatingCashFlow3m'
    | 'receivables'
    | 'revenue90d'
    | 'debt'
    | 'equity',
    string
  >;
}

export interface HealthResponse {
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
  method: string;
}

/**
 * Client for the stateless intelligence service. Tests replace this provider
 * with a stub, so the API's input building and result handling are tested
 * without a Python process; the engines have their own pytest suite.
 */
@Injectable()
export class IntelligenceClient {
  private readonly logger = new Logger(IntelligenceClient.name);

  constructor(@Inject(ENV) private readonly env: Env) {}

  forecast(req: ForecastRequest): Promise<ForecastResult> {
    return this.post('/v1/forecast', req);
  }

  anomalies(req: AnomalyRequest): Promise<{ flags: AnomalyFlag[] }> {
    return this.post('/v1/anomalies', req);
  }

  classify(req: ClassifyRequest, timeoutMs?: number): Promise<ClassifyResponse> {
    return this.post('/v1/classify', req, timeoutMs);
  }

  healthScore(req: HealthRequest): Promise<HealthResponse> {
    return this.post('/v1/health-score', req);
  }

  scenario(
    req: ScenarioRequest,
  ): Promise<Omit<ScenarioResult, 'asOf' | 'openingCash' | 'baselineReused'>> {
    return this.post('/v1/scenario', req);
  }

  private async post<T>(
    path: string,
    body: unknown,
    timeoutMs = this.env.INTELLIGENCE_TIMEOUT_MS,
  ): Promise<T> {
    let res: Response;
    try {
      res = await fetch(`${this.env.INTELLIGENCE_URL}${path}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(this.env.INTELLIGENCE_SERVICE_TOKEN
            ? { 'X-Service-Token': this.env.INTELLIGENCE_SERVICE_TOKEN }
            : {}),
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (e) {
      this.logger.warn(
        `Intelligence service unreachable at ${path}: ${e instanceof Error ? e.message : String(e)}`,
      );
      throw new AppError(
        HttpStatus.SERVICE_UNAVAILABLE,
        'INTELLIGENCE_UNAVAILABLE',
        'The intelligence service is not reachable; try again shortly',
      );
    }
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      this.logger.error(
        `Intelligence service ${path} returned ${res.status}: ${text.slice(0, 500)}`,
      );
      throw new AppError(
        HttpStatus.BAD_GATEWAY,
        'INTELLIGENCE_FAILED',
        `The intelligence service rejected the request (${res.status})`,
      );
    }
    return (await res.json()) as T;
  }
}
