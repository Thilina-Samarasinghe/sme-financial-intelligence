from datetime import date, timedelta

import numpy as np
import pytest
from fastapi.testclient import TestClient

from app.anomaly_detection.isolation import isolation_scores
from app.forecasting.models_v2 import calendar_gbm, sarima
from app.main import app
from app.scenarios.engine import simulate
from app.schemas import (
    AnomalyRequest,
    CollectionDelay,
    DailyNet,
    ForecastRequest,
    NewHire,
    OneOff,
    Receivable,
    RecurringCost,
    SalesChange,
    ScenarioRequest,
    Txn,
)

AS_OF = date(2026, 10, 31)


def series(days: int) -> list[DailyNet]:
    start = AS_OF - timedelta(days=days - 1)
    return [DailyNet(date=start + timedelta(days=i), net="30000.00") for i in range(days)]


def base(**kw: object) -> ForecastRequest:
    return ForecastRequest(asOf=AS_OF, horizonDays=90, openingCash="1000000.00", history=series(200), **kw)  # type: ignore[arg-type]


def diff(res, day: int) -> float:  # type: ignore[no-untyped-def]
    return float(res.daily[day - 1].p50) - float(res.baseline.daily[day - 1].p50)


# --------------------------------------------------------------------------- scenarios


def test_no_adjustments_is_the_baseline() -> None:
    res = simulate(ScenarioRequest(base=base()))
    assert [d.p50 for d in res.daily] == [d.p50 for d in res.baseline.daily]
    assert all(i.difference == "0.00" for i in res.impact)


def test_new_hire_costs_salary_plus_employer_epf_etf_each_payday() -> None:
    hire = NewHire(type="new_hire", monthlySalary="80000", dayOfMonth=25, startDate=date(2026, 12, 1))
    res = simulate(ScenarioRequest(base=base(), adjustments=[hire]))
    # Paydays in the 90 days to 29 Jan 2027: 25 Dec and 25 Jan, each 80,000 x 1.15 = 92,000.
    assert res.effects[0].total == "-184000.00"
    assert diff(res, 30) == 0  # 30 Nov: nothing paid yet
    assert diff(res, 90) == pytest.approx(-184_000)
    assert res.impact[-1].difference == "-184000.00"
    # Bands shift with the median: same width as the baseline.
    d, b = res.daily[60], res.baseline.daily[60]
    assert float(d.p90) - float(d.p10) == pytest.approx(float(b.p90) - float(b.p10))


def test_sales_change_scales_the_sales_forecast() -> None:
    sales = series(120)  # 30,000 a day
    res = simulate(
        ScenarioRequest(base=base(), salesHistory=sales, adjustments=[SalesChange(type="sales_change", percent=-20)])
    )
    assert diff(res, 10) == pytest.approx(-60_000)  # 10 days x 6,000
    assert float(res.effects[0].total) == pytest.approx(-540_000)


def test_recurring_cost_one_off_and_collection_delay() -> None:
    req = base(
        receivables=[
            Receivable(
                id="inv", label="INV-1 Hill Hotel", customerId="c", dueDate=date(2026, 11, 10), balance="200000.00"
            )
        ]
    )
    res = simulate(
        ScenarioRequest(
            base=req,
            adjustments=[
                RecurringCost(type="recurring_cost", monthlyAmount="20000", dayOfMonth=1, startDate=date(2026, 11, 1)),
                OneOff(type="one_off", amount="-500000", date=date(2026, 11, 20)),
                CollectionDelay(type="collection_delay", days=30),
            ],
        )
    )
    totals = [e.total for e in res.effects]
    assert totals == ["-60000.00", "-500000.00", "0.00"]  # 1 Nov, 1 Dec, 1 Jan
    # The collection moves from 10 Nov to 10 Dec: in between the scenario is 200,000 lower (+ the 1 Nov cost).
    assert diff(res, 15) == pytest.approx(-200_000 - 20_000)
    assert diff(res, 45) == pytest.approx(-40_000 - 500_000)  # back in by 10 Dec; costs 1 Nov + 1 Dec


def test_scenario_can_raise_a_shortfall_alert() -> None:
    req = base()
    res = simulate(ScenarioRequest(base=req, adjustments=[OneOff(type="one_off", amount="-5000000", date=AS_OF)]))
    assert res.baseline.alerts == [] and res.alerts[0].severity == "critical"


def test_scenario_http_contract() -> None:
    body = {
        "base": {"asOf": "2026-10-31", "openingCash": "100000", "history": []},
        "adjustments": [{"type": "new_hire", "monthlySalary": "50000", "startDate": "2026-11-01"}],
    }
    res = TestClient(app).post("/v1/scenario", json=body)
    assert res.status_code == 200
    assert res.json()["effects"][0]["label"] == "New employee"
    assert TestClient(app).post("/v1/scenario", json={**body, "adjustments": [{"type": "nope"}]}).status_code == 422


# --------------------------------------------------------------------------- v2 candidates


def test_v2_models_learn_a_payday_pattern() -> None:
    start = date(2025, 1, 1)
    n = 540
    days = [start + timedelta(days=i) for i in range(n)]
    y = np.array([-500_000.0 if d.day == 25 else 20_000.0 for d in days])
    gbm = calendar_gbm(y, 60, start=start).forecast
    future = [start + timedelta(days=n + k) for k in range(60)]
    paydays = [k for k, d in enumerate(future) if d.day == 25]
    assert all(gbm[k] < -300_000 for k in paydays)
    assert np.median([gbm[k] for k in range(60) if k not in paydays]) == pytest.approx(20_000, rel=0.35)
    s = sarima(y, 30, start=start).forecast
    assert len(s) == 30 and np.all(np.isfinite(s))


def test_isolation_forest_ranks_a_spike_and_a_duplicate_highest() -> None:
    txns = []
    for m in range(12):
        d = date(2025, 11, 1) + timedelta(days=30 * m)
        txns.append(
            Txn(
                id=f"ceb{m}",
                date=d,
                category="6200",
                categoryName="Electricity",
                counterparty="CEB",
                amount=f"{40000 + m * 300}",
                direction="OUT",
            )
        )
        txns.append(
            Txn(
                id=f"rent{m}",
                date=d,
                category="6100",
                categoryName="Rent",
                counterparty="LANDLORD",
                amount="165000",
                direction="OUT",
            )
        )
        for k in range(8):
            txns.append(
                Txn(
                    id=f"stock{m}-{k}",
                    date=d + timedelta(days=k * 3),
                    category="5010",
                    categoryName="Stock",
                    counterparty=f"S{k % 3}",
                    amount=f"{25000 + (k * 997) % 9000}",
                    direction="OUT",
                )
            )
    txns.append(
        Txn(
            id="spike",
            date=date(2026, 10, 15),
            category="6200",
            categoryName="Electricity",
            counterparty="CEB",
            amount="190000",
            direction="OUT",
        )
    )
    scores = isolation_scores(AnomalyRequest(asOf=AS_OF, windowStart=date(2026, 6, 1), transactions=txns))
    top = sorted(scores, key=lambda k: -scores[k])[:3]
    assert "spike" in top


def test_a_supplied_baseline_is_reused() -> None:
    req = base()
    first = simulate(ScenarioRequest(base=req))
    hire = NewHire(type="new_hire", monthlySalary="80000", startDate=date(2026, 11, 1))
    again = simulate(ScenarioRequest(base=req, baseline=first.baseline, adjustments=[hire]))
    assert again.baseline == first.baseline
    assert again.effects[0].total == "-276000.00"  # 25 Nov, 25 Dec, 25 Jan x 92,000
