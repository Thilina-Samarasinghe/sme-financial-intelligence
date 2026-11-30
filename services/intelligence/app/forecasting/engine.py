"""Hybrid cash forecast.

    projected balance(d) = opening cash
                         + sum of KNOWN flows up to d      (receivables, payables, recurring)
                         + sum of UNSCHEDULED flows to d   (time-series model, chosen by backtest)

Known receivables are expected on their due date shifted by that customer's
median historical delay (falling back to all customers, then to the due date).
The interval comes from the chosen model's one-step residual spread, scaled by
sqrt(h) for an h-day cumulative sum (P10/P90 = P50 -/+ 1.2816 sigma sqrt(h)).
The backtest reports how often real outcomes actually fell inside that band.
"""

from __future__ import annotations

import math
import statistics
from collections import defaultdict
from collections.abc import Callable
from datetime import date, timedelta

import numpy as np

from app.forecasting.models import MODELS, Fit
from app.forecasting.models_v2 import V2_MODELS
from app.schemas import (
    Backtest,
    ExpectedCollection,
    ForecastAlert,
    ForecastDay,
    ForecastRequest,
    ForecastResponse,
    HorizonSummary,
    ModelScore,
    money,
)

#: Production candidates: v1 plus the v2 models adopted in Phase 6 (ADR 0009). The backtest picks per business.
CANDIDATES: dict[str, Callable[..., Fit]] = {**MODELS, **V2_MODELS}

Z80 = 1.2815515655446004  # P10/P90 of a standard normal


def _series(req: ForecastRequest) -> np.ndarray:
    by_day = {d.date: float(d.net) for d in req.history}
    if not by_day:
        return np.zeros(0)
    start = min(by_day)
    days = (req.asOf - start).days + 1
    return np.array([by_day.get(start + timedelta(days=i), 0.0) for i in range(max(days, 0))])


STALE_DAYS = 7
#: Minimum backtest origins before the range is calibrated on real backtest errors.
MIN_CALIBRATION_ORIGINS = 6


def interval_scale(errors: list[float]) -> float:
    """RMSE of backtest errors: the spread of the real H-day forecast error."""
    return math.sqrt(sum(e * e for e in errors) / len(errors))


def loo_coverage(errors: list[float]) -> float:
    """Out-of-sample coverage: each origin is checked against a range calibrated on the others."""
    inside = [abs(e) <= Z80 * interval_scale(errors[:i] + errors[i + 1 :]) for i, e in enumerate(errors)]
    return sum(inside) / len(inside)


def backtest(
    y: np.ndarray,
    horizon: int,
    origins: int = 12,
    step: int = 14,
    *,
    models: dict[str, Callable[..., Fit]] | None = None,
    start: date | None = None,
) -> tuple[list[ModelScore], dict[str, list[tuple[float, float]]]]:
    """Rolling-origin evaluation of the cumulative `horizon`-day unscheduled flow.

    Returns per-model MAE/RMSE and, per model, (error, sigma*sqrt(h)) pairs for coverage.
    """
    results: dict[str, list[tuple[float, float]]] = defaultdict(list)
    min_train = 56
    cut_points = [len(y) - horizon - i * step for i in range(origins)]
    cut_points = [c for c in cut_points if c >= min_train]
    for cut in cut_points:
        train, actual = y[:cut], y[cut : cut + horizon]
        for name, model in (models or CANDIDATES).items():
            fit = model(train, horizon, start=start)
            err = float(np.sum(actual) - np.sum(fit.forecast))
            sigma = float(np.std(fit.residuals[-182:])) if len(fit.residuals) else 0.0
            results[name].append((err, sigma * math.sqrt(horizon)))
    scores = [
        ModelScore(
            model=name,
            mae=float(np.mean([abs(e) for e, _ in errs])),
            rmse=float(math.sqrt(np.mean([e * e for e, _ in errs]))),
        )
        for name, errs in results.items()
    ]
    scores.sort(key=lambda s: s.mae)
    return scores, results


def _expected_collections(req: ForecastRequest) -> list[ExpectedCollection]:
    all_delays = [d for ds in req.customerDelays.values() for d in ds]
    global_median = int(statistics.median(all_delays)) if all_delays else None
    tomorrow = req.asOf + timedelta(days=1)
    out: list[ExpectedCollection] = []
    for r in req.receivables:
        own = req.customerDelays.get(r.customerId, [])
        if len(own) >= 2:
            delay, basis = int(statistics.median(own)), "customer"
        elif global_median is not None:
            delay, basis = global_median, "all_customers"
        else:
            delay, basis = 0, "due_date"
        expected = max(r.dueDate + timedelta(days=delay), tomorrow)
        out.append(
            ExpectedCollection(
                id=r.id, label=r.label, expectedDate=expected, amount=r.balance, delayDays=delay, basis=basis
            )
        )
    return sorted(out, key=lambda c: c.expectedDate)


def shortfall_alerts(daily: list[ForecastDay], threshold: float) -> list[ForecastAlert]:
    """Critical when the median falls below the threshold, warning when only P10 does."""
    alerts: list[ForecastAlert] = []
    first_p50 = next((x for x in daily if float(x.p50) < threshold), None)
    first_p10 = next((x for x in daily if float(x.p10) < threshold), None)
    if first_p50:
        alerts.append(
            ForecastAlert(
                type="CASH_SHORTFALL",
                severity="critical",
                date=first_p50.date,
                message=f"Cash is expected to fall below {money(threshold)} on {first_p50.date.isoformat()} (expected balance {first_p50.p50}).",
            )
        )
    elif first_p10:
        alerts.append(
            ForecastAlert(
                type="CASH_SHORTFALL",
                severity="warning",
                date=first_p10.date,
                message=f"There is a 1-in-10 chance cash falls below {money(threshold)} by {first_p10.date.isoformat()}.",
            )
        )
    return alerts


def forecast(req: ForecastRequest) -> ForecastResponse:
    notes: list[str] = []
    y = _series(req)
    h = req.horizonDays
    if len(y) < 28:
        notes.append("Less than 4 weeks of history: the unscheduled forecast is the average so far.")
    active = np.nonzero(y)[0]
    if len(active) and len(y) - 1 - int(active[-1]) >= STALE_DAYS:
        last = req.asOf - timedelta(days=len(y) - 1 - int(active[-1]))
        notes.append(
            f"No cash movement recorded since {last.isoformat()}. If your books are behind, record or import "
            "the missing transactions: the forecast treats the quiet weeks as real."
        )

    start = req.asOf - timedelta(days=len(y) - 1)
    scores, bt = backtest(y, min(30, h), start=start) if len(y) >= 56 + 30 else ([], {})
    if scores:
        model_name = scores[0].model
    else:
        model_name = "weekday_average" if len(y) >= 14 else "naive_mean"
        notes.append("Not enough history for a backtest; using a simple average model.")
    fit = CANDIDATES[model_name](y, h, start=start) if len(y) else MODELS["naive_mean"](np.zeros(1), h)
    sigma = float(np.std(fit.residuals[-182:])) if len(fit.residuals) > 1 else 0.0
    bt_horizon = min(30, h)

    # The 80% range. Calibrated on how wrong this model really was over past bt_horizon-day periods
    # (daily residuals overstate it: payroll and rent are lumpy but arrive every month), scaled by
    # sqrt(k / H). Without enough backtest history, fall back to daily residuals x sqrt(k).
    coverage = None
    errors = [e for e, _ in bt.get(model_name, [])]
    if len(errors) >= MIN_CALIBRATION_ORIGINS:
        scale = interval_scale(errors)
        coverage = round(loo_coverage(errors), 3)

        def spread_at(k: int) -> float:
            return Z80 * scale * math.sqrt((k + 1) / bt_horizon)
    else:
        notes.append("The range is a rough estimate until there is about 6 months of history to check it against.")

        def spread_at(k: int) -> float:
            return Z80 * sigma * math.sqrt(k + 1)

    # Known flows by day.
    known: dict[date, float] = defaultdict(float)
    collections = _expected_collections(req)
    for c in collections:
        known[c.expectedDate] += float(c.amount)
    tomorrow = req.asOf + timedelta(days=1)
    for p in req.payables:
        known[max(p.dueDate, tomorrow)] -= float(p.balance)
    for s in req.scheduled:
        if s.date > req.asOf:
            known[s.date] += float(s.amount)
        else:
            known[tomorrow] += float(s.amount)  # overdue, still to be paid

    balance = float(req.openingCash)
    cum_unscheduled = 0.0
    daily: list[ForecastDay] = []
    for k in range(h):
        d = req.asOf + timedelta(days=k + 1)
        u = float(fit.forecast[k])
        cum_unscheduled += u
        balance += known.get(d, 0.0) + u
        spread = spread_at(k)
        daily.append(
            ForecastDay(
                date=d,
                p10=money(balance - spread),
                p50=money(balance),
                p90=money(balance + spread),
                known=money(known.get(d, 0.0)),
                unscheduled=money(u),
            )
        )

    horizons = [
        HorizonSummary(days=n, p10=daily[n - 1].p10, p50=daily[n - 1].p50, p90=daily[n - 1].p90)
        for n in (30, 60, 90)
        if n <= h
    ]
    lowest = min(daily, key=lambda x: float(x.p50))

    alerts = shortfall_alerts(daily, float(req.threshold))

    return ForecastResponse(
        asOf=req.asOf,
        model=model_name,
        daily=daily,
        horizons=horizons,
        lowest=lowest,
        expectedCollections=collections,
        alerts=alerts,
        backtest=Backtest(horizonDays=bt_horizon, origins=len(errors), candidates=scores, coverage80=coverage),
        notes=notes,
    )
