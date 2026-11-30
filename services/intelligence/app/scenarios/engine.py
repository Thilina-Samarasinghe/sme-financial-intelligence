"""Scenario simulator: what-if adjustments applied to the baseline forecast.

Delta method: the baseline forecast is computed once; each adjustment is turned
into dated cash flows (its *effect*), and the scenario is the baseline plus the
cumulative effect, applied to P10, P50 and P90 alike. So a scenario differs from
the baseline only by what was changed, never by a model re-fit, and every rupee
of difference is listed per adjustment. Deterministic and unit-tested.
"""

from __future__ import annotations

import calendar
from collections import defaultdict
from datetime import date, timedelta

import numpy as np

from app.forecasting.engine import _expected_collections, forecast, shortfall_alerts
from app.forecasting.models import weekday_average
from app.schemas import (
    AdjustmentEffect,
    CollectionDelay,
    ForecastDay,
    HorizonSummary,
    NewHire,
    OneOff,
    RecurringCost,
    SalesChange,
    ScenarioImpact,
    ScenarioRequest,
    ScenarioResponse,
    money,
)

#: Employer contributions on top of gross salary: EPF 12% + ETF 3%.
EMPLOYER_ON_COSTS = 0.15


def _monthly_dates(first: date, last: date, day: int, start: date) -> list[date]:
    """Every month's `day` (clamped to month end) between first and last, not before start."""
    out = []
    y, m = first.year, first.month
    while date(y, m, 1) <= last:
        d = date(y, m, min(day, calendar.monthrange(y, m)[1]))
        if first <= d <= last and d >= start:
            out.append(d)
        y, m = (y + 1, 1) if m == 12 else (y, m + 1)
    return out


def _sales_forecast(req: ScenarioRequest, days: list[date]) -> np.ndarray:
    by_day = {d.date: float(d.net) for d in req.salesHistory}
    if not by_day:
        return np.zeros(len(days))
    start = min(by_day)
    n = (req.base.asOf - start).days + 1
    y = np.array([by_day.get(start + timedelta(days=i), 0.0) for i in range(max(n, 0))])
    return weekday_average(y, len(days)).forecast


def simulate(req: ScenarioRequest) -> ScenarioResponse:
    base = req.baseline or forecast(req.base)
    days = [d.date for d in base.daily]
    first, last = days[0], days[-1]
    index = {d: i for i, d in enumerate(days)}
    delta = np.zeros(len(days))
    effects: list[AdjustmentEffect] = []
    notes: list[str] = []

    def add(flows: dict[date, float]) -> float:
        total = 0.0
        for d, v in flows.items():
            if d in index:
                delta[index[d]] += v
                total += v
        return total

    sales: np.ndarray | None = None
    for i, adj in enumerate(req.adjustments):
        flows: dict[date, float] = defaultdict(float)
        if isinstance(adj, SalesChange):
            if sales is None:
                sales = _sales_forecast(req, days)
            if not req.salesHistory:
                notes.append("No sales history was available, so the sales change has no effect.")
            begin = adj.startDate or first
            for k, d in enumerate(days):
                if d >= begin:
                    flows[d] += float(sales[k]) * adj.percent / 100
            desc = f"Cash sales {adj.percent:+.0f}% from {begin.isoformat()} (stock purchases are not reduced automatically)."
        elif isinstance(adj, RecurringCost):
            end = min(adj.endDate or last, last)
            dates = _monthly_dates(first, end, adj.dayOfMonth, adj.startDate)
            for d in dates:
                flows[d] -= float(adj.monthlyAmount)
            desc = f"{money(float(adj.monthlyAmount))} a month on day {adj.dayOfMonth}, {len(dates)} payment(s) in the forecast."
        elif isinstance(adj, NewHire):
            monthly = float(adj.monthlySalary) * (1 + EMPLOYER_ON_COSTS)
            dates = _monthly_dates(first, last, adj.dayOfMonth, adj.startDate)
            for d in dates:
                flows[d] -= monthly
            desc = (
                f"Salary {money(float(adj.monthlySalary))} + EPF 12% + ETF 3% = {money(monthly)} a month, "
                f"{len(dates)} payroll(s) in the forecast."
            )
        elif isinstance(adj, OneOff):
            flows[max(adj.date, first)] += float(adj.amount)
            desc = f"{money(float(adj.amount))} on {max(adj.date, first).isoformat()}."
        elif isinstance(adj, CollectionDelay):
            tomorrow = first
            for c in _expected_collections(req.base):
                moved = max(c.expectedDate + timedelta(days=adj.days), tomorrow)
                flows[c.expectedDate] -= float(c.amount)
                flows[moved] += float(c.amount)
            desc = f"Every open invoice paid {adj.days} days {'later' if adj.days >= 0 else 'earlier'} than expected."
        total = add(flows)
        effects.append(AdjustmentEffect(index=i, label=adj.label, total=money(total), description=desc))

    cum = np.cumsum(delta)
    daily = [
        ForecastDay(
            date=d.date,
            p10=money(float(d.p10) + cum[k]),
            p50=money(float(d.p50) + cum[k]),
            p90=money(float(d.p90) + cum[k]),
            known=money(float(d.known) + delta[k]),
            unscheduled=d.unscheduled,
        )
        for k, d in enumerate(base.daily)
    ]
    horizons = [
        HorizonSummary(days=n, p10=daily[n - 1].p10, p50=daily[n - 1].p50, p90=daily[n - 1].p90)
        for n in (30, 60, 90)
        if n <= len(daily)
    ]
    impact = [
        ScenarioImpact(
            days=h.days,
            baselineP50=b.p50,
            scenarioP50=h.p50,
            difference=money(float(h.p50) - float(b.p50)),
        )
        for h, b in zip(horizons, base.horizons, strict=True)
    ]
    return ScenarioResponse(
        baseline=base,
        daily=daily,
        horizons=horizons,
        lowest=min(daily, key=lambda x: float(x.p50)),
        alerts=shortfall_alerts(daily, float(req.base.threshold)),
        impact=impact,
        effects=effects,
        notes=notes,
    )
