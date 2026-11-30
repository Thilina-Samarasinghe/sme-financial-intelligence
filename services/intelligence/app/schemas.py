"""Request/response contracts of the intelligence service (ADR 0003).

Money arrives as decimal strings and leaves as decimal strings with two
decimals. Internally the statistics run in float64: forecasts and scores are
estimates, never ledger amounts.
"""

from __future__ import annotations

from datetime import date
from decimal import ROUND_HALF_EVEN, Decimal
from typing import Literal

from pydantic import BaseModel, Field

Money = str


def money(x: float) -> Money:
    return str(Decimal(repr(float(x))).quantize(Decimal("0.01"), rounding=ROUND_HALF_EVEN))


# ---------------------------------------------------------------------------
# Forecast
# ---------------------------------------------------------------------------


class DailyNet(BaseModel):
    date: date
    net: Money


class Receivable(BaseModel):
    id: str
    label: str
    customerId: str
    dueDate: date
    balance: Money


class Payable(BaseModel):
    id: str
    label: str
    dueDate: date
    balance: Money


class Scheduled(BaseModel):
    date: date
    amount: Money  # signed: negative = money out
    label: str


class ForecastRequest(BaseModel):
    asOf: date
    horizonDays: int = Field(default=90, ge=7, le=180)
    openingCash: Money
    #: Daily net cash movement NOT explained by invoices, bills or recurring items, up to asOf.
    history: list[DailyNet]
    receivables: list[Receivable] = []
    #: customerId -> historical days late (payment date - due date) of paid invoices.
    customerDelays: dict[str, list[int]] = {}
    payables: list[Payable] = []
    scheduled: list[Scheduled] = []
    #: Alert when the P10 balance falls below this.
    threshold: Money = "0"


class ForecastDay(BaseModel):
    date: date
    p10: Money
    p50: Money
    p90: Money
    known: Money
    unscheduled: Money


class ExpectedCollection(BaseModel):
    id: str
    label: str
    expectedDate: date
    amount: Money
    delayDays: int
    basis: Literal["customer", "all_customers", "due_date"]


class HorizonSummary(BaseModel):
    days: int
    p10: Money
    p50: Money
    p90: Money


class ForecastAlert(BaseModel):
    type: Literal["CASH_SHORTFALL"]
    severity: Literal["warning", "critical"]
    date: date
    message: str


class ModelScore(BaseModel):
    model: str
    mae: float
    rmse: float


class Backtest(BaseModel):
    horizonDays: int
    origins: int
    candidates: list[ModelScore]
    #: Share of backtest outcomes inside the P10-P90 band (target 0.80).
    coverage80: float | None


class ForecastResponse(BaseModel):
    asOf: date
    model: str
    daily: list[ForecastDay]
    horizons: list[HorizonSummary]
    lowest: ForecastDay
    expectedCollections: list[ExpectedCollection]
    alerts: list[ForecastAlert]
    backtest: Backtest
    notes: list[str]


# ---------------------------------------------------------------------------
# Anomalies
# ---------------------------------------------------------------------------


class Txn(BaseModel):
    id: str
    date: date
    category: str
    categoryName: str
    counterparty: str = ""
    amount: Money  # magnitude, always positive
    direction: Literal["IN", "OUT"]


class DailyRevenue(BaseModel):
    date: date
    amount: Money


class AnomalyRequest(BaseModel):
    asOf: date
    #: Only flag items dated on or after this (history before it is used as the baseline).
    windowStart: date
    transactions: list[Txn]
    dailyRevenue: list[DailyRevenue] = []
    #: Extra closed/quiet days (e.g. Poya days) on which a sales drop is expected, not flagged.
    holidays: list[date] = []


AnomalyKind = Literal["AMOUNT_OUTLIER", "DUPLICATE_PAYMENT", "LARGE_ONE_OFF", "REVENUE_DROP"]


class AnomalyFlag(BaseModel):
    id: str
    kind: AnomalyKind
    date: date
    severity: Literal["info", "warning", "critical"]
    score: float
    amount: Money
    reason: str
    category: str | None = None
    relatedId: str | None = None


class AnomalyResponse(BaseModel):
    flags: list[AnomalyFlag]


# ---------------------------------------------------------------------------
# Classification
# ---------------------------------------------------------------------------


class LabelledText(BaseModel):
    text: str
    label: str


class ClassifyItem(BaseModel):
    id: str
    text: str


class ClassifyRequest(BaseModel):
    training: list[LabelledText]
    items: list[ClassifyItem]
    minExamples: int = 20


class Alternative(BaseModel):
    label: str
    probability: float


class Prediction(BaseModel):
    id: str
    label: str
    probability: float
    alternatives: list[Alternative]


class ClassifyResponse(BaseModel):
    trained: bool
    reason: str | None = None
    examples: int
    classes: int
    predictions: list[Prediction]


# ---------------------------------------------------------------------------
# Financial health
# ---------------------------------------------------------------------------


class HealthMetrics(BaseModel):
    currentAssets: Money
    currentLiabilities: Money
    revenue12m: Money
    netProfit12m: Money
    revenue3m: Money
    operatingCashFlow3m: Money
    receivables: Money
    revenue90d: Money
    debt: Money
    equity: Money


class HealthRequest(BaseModel):
    asOf: date
    metrics: HealthMetrics


class HealthComponent(BaseModel):
    key: str
    label: str
    value: float | None
    display: str
    score: float
    weight: float
    contribution: float
    explanation: str


class HealthResponse(BaseModel):
    asOf: date
    score: int
    grade: Literal["Strong", "Healthy", "Watch", "At risk"]
    components: list[HealthComponent]
    method: str


# ---------------------------------------------------------------------------
# Scenarios (Phase 6)
# ---------------------------------------------------------------------------


class SalesChange(BaseModel):
    """Cash sales change by `percent` from `startDate` (e.g. -20 for a slow season)."""

    type: Literal["sales_change"]
    label: str = "Sales change"
    percent: float = Field(ge=-100, le=500)
    startDate: date | None = None


class RecurringCost(BaseModel):
    """A new or increased monthly cost (positive = money out), e.g. a rent increase."""

    type: Literal["recurring_cost"]
    label: str = "Monthly cost"
    monthlyAmount: Money
    dayOfMonth: int = Field(default=1, ge=1, le=31)
    startDate: date
    endDate: date | None = None


class NewHire(BaseModel):
    """A new employee: gross salary plus employer EPF 12% and ETF 3%, paid monthly."""

    type: Literal["new_hire"]
    label: str = "New employee"
    monthlySalary: Money
    dayOfMonth: int = Field(default=25, ge=1, le=31)
    startDate: date


class OneOff(BaseModel):
    """A single payment (negative) or receipt (positive), e.g. a stock purchase or a loan."""

    type: Literal["one_off"]
    label: str = "One-off"
    amount: Money
    date: date


class CollectionDelay(BaseModel):
    """Customers pay `days` later (or earlier, if negative) than expected."""

    type: Literal["collection_delay"]
    label: str = "Customers pay later"
    days: int = Field(ge=-60, le=180)


Adjustment = SalesChange | RecurringCost | NewHire | OneOff | CollectionDelay


class ScenarioRequest(BaseModel):
    base: ForecastRequest
    #: Daily cash sales, needed for sales_change.
    salesHistory: list[DailyNet] = []
    adjustments: list[Adjustment] = Field(default_factory=list, max_length=20)
    #: The stored baseline for exactly this `base` (same input hash), so it is not recomputed.
    baseline: ForecastResponse | None = None


class AdjustmentEffect(BaseModel):
    index: int
    label: str
    total: Money
    description: str


class ScenarioImpact(BaseModel):
    days: int
    baselineP50: Money
    scenarioP50: Money
    difference: Money


class ScenarioResponse(BaseModel):
    baseline: ForecastResponse
    daily: list[ForecastDay]
    horizons: list[HorizonSummary]
    lowest: ForecastDay
    alerts: list[ForecastAlert]
    impact: list[ScenarioImpact]
    effects: list[AdjustmentEffect]
    notes: list[str]
