from datetime import date, timedelta

import numpy as np
from fastapi.testclient import TestClient

from app.anomaly_detection.detector import detect
from app.classification.classifier import classify
from app.financial_health.score import CURRENT_RATIO, DSO_DAYS, band_score, score
from app.forecasting.engine import forecast
from app.forecasting.models import holt_winters, naive_mean, weekday_average
from app.main import app
from app.schemas import (
    AnomalyRequest,
    ClassifyItem,
    ClassifyRequest,
    DailyNet,
    DailyRevenue,
    ForecastRequest,
    HealthMetrics,
    HealthRequest,
    LabelledText,
    Payable,
    Receivable,
    Scheduled,
    Txn,
)

AS_OF = date(2026, 10, 31)


def weekly_series(days: int, seed: int = 1) -> list[DailyNet]:
    """Weekend-heavy cash sales with noise: ~30k weekdays, ~45k weekends."""
    rng = np.random.default_rng(seed)
    start = AS_OF - timedelta(days=days - 1)
    out = []
    for i in range(days):
        d = start + timedelta(days=i)
        base = 45_000 if d.weekday() >= 5 else 30_000
        out.append(DailyNet(date=d, net=f"{base * rng.lognormal(0, 0.1):.2f}"))
    return out


# --------------------------------------------------------------------------- models


def test_models_capture_level_and_weekly_pattern() -> None:
    y = np.array([45.0 if (i % 7) in (5, 6) else 30.0 for i in range(140)])
    for model in (weekday_average, holt_winters):
        f = model(y, 14).forecast
        assert np.allclose(f, [45.0 if ((140 + k) % 7) in (5, 6) else 30.0 for k in range(14)], atol=1.0)
    assert np.allclose(naive_mean(y, 7).forecast, np.mean(y[-28:]))


def test_weekday_profile_holds_at_long_horizons() -> None:
    # Regression: the profile must not decay to a flat mean beyond 8 weeks.
    y = np.array([45.0 if (i % 7) in (5, 6) else 30.0 for i in range(140)])
    f = weekday_average(y, 90).forecast
    assert np.allclose(f, [45.0 if ((140 + k) % 7) in (5, 6) else 30.0 for k in range(90)])


def test_forecast_flags_books_that_look_out_of_date() -> None:
    history = weekly_series(200)
    quiet = [DailyNet(date=d.date, net="0.00") if d.date > AS_OF - timedelta(days=20) else d for d in history]
    res = forecast(ForecastRequest(asOf=AS_OF, horizonDays=30, openingCash="0", history=quiet))
    assert any("No cash movement recorded since" in n for n in res.notes)
    assert not any(
        "No cash movement" in n
        for n in forecast(ForecastRequest(asOf=AS_OF, horizonDays=30, openingCash="0", history=history)).notes
    )


# --------------------------------------------------------------------------- forecast


def test_forecast_combines_known_flows_and_backtested_model() -> None:
    req = ForecastRequest(
        asOf=AS_OF,
        horizonDays=90,
        openingCash="1000000.00",
        history=weekly_series(365),
        receivables=[
            Receivable(
                id="inv1",
                label="INV-000001 Hill Hotel",
                customerId="c1",
                dueDate=date(2026, 11, 10),
                balance="200000.00",
            )
        ],
        customerDelays={"c1": [10, 12, 14], "c2": [40]},
        payables=[Payable(id="bill1", label="CW-77", dueDate=date(2026, 10, 20), balance="150000.00")],
        scheduled=[Scheduled(date=date(2026, 11, 25), amount="-400000.00", label="Payroll")],
    )
    res = forecast(req)

    assert res.model in {"weekday_average", "holt_winters", "naive_mean", "sarima", "calendar_gbm"}
    assert res.backtest.origins >= 6 and res.backtest.candidates[0].mae <= res.backtest.candidates[-1].mae
    assert len(res.daily) == 90 and [h.days for h in res.horizons] == [30, 60, 90]

    # The customer pays ~12 days late (own median), the overdue bill is paid tomorrow.
    col = res.expectedCollections[0]
    assert (col.expectedDate, col.delayDays, col.basis) == (date(2026, 11, 22), 12, "customer")
    assert res.daily[0].known == "-150000.00"
    nov22 = next(d for d in res.daily if d.date == date(2026, 11, 22))
    assert nov22.known == "200000.00"

    # Bands widen with the horizon and contain the median.
    widths = [float(d.p90) - float(d.p10) for d in res.daily]
    assert widths[0] < widths[29] < widths[89]
    assert all(float(d.p10) <= float(d.p50) <= float(d.p90) for d in res.daily)
    # ~33.6k/day of sales over 90 days dominates: the end balance is far above the start.
    assert float(res.horizons[-1].p50) > 3_000_000
    assert res.alerts == []


def test_forecast_raises_a_shortfall_alert() -> None:
    history = [DailyNet(date=d.date, net=f"{-float(d.net) * 0.2:.2f}") for d in weekly_series(200)]  # net outflow
    res = forecast(ForecastRequest(asOf=AS_OF, horizonDays=60, openingCash="100000.00", history=history))
    assert res.alerts and res.alerts[0].type == "CASH_SHORTFALL"
    assert res.alerts[0].severity == "critical"
    assert float(res.lowest.p50) < 0


def test_forecast_with_little_history_explains_itself() -> None:
    res = forecast(ForecastRequest(asOf=AS_OF, horizonDays=30, openingCash="5000", history=weekly_series(10)))
    assert res.backtest.origins == 0 and res.notes


# --------------------------------------------------------------------------- anomalies


def test_detects_planted_anomalies_with_reasons() -> None:
    txns: list[Txn] = []
    start = date(2025, 11, 1)
    for m in range(12):
        d = date(2025 + (10 + m) // 12, (10 + m) % 12 + 1, 10)
        amount = 40_000 + m * 500
        if m == 11:
            amount = 152_000  # 3.8x spike
        txns.append(
            Txn(
                id=f"ceb{m}",
                date=d,
                category="6200",
                categoryName="Electricity",
                counterparty="CEB",
                amount=f"{amount}",
                direction="OUT",
            )
        )
        txns.append(
            Txn(
                id=f"rent{m}",
                date=d.replace(day=1),
                category="6100",
                categoryName="Rent",
                counterparty="LANDLORD",
                amount="165000",
                direction="OUT",
            )
        )
    txns.append(
        Txn(
            id="rent-dup",
            date=date(2026, 10, 1),
            category="6100",
            categoryName="Rent",
            counterparty="LANDLORD",
            amount="165000",
            direction="OUT",
        )
    )
    for i in range(30):
        txns.append(
            Txn(
                id=f"small{i}",
                date=start + timedelta(days=i * 10),
                category="6700",
                categoryName="Office supplies",
                counterparty="SHOP",
                amount=f"{2000 + i * 10}",
                direction="OUT",
            )
        )
    txns.append(
        Txn(
            id="repair",
            date=date(2026, 10, 21),
            category="6400",
            categoryName="Repairs",
            counterparty="ENGINEERING",
            amount="190000",
            direction="OUT",
        )
    )

    revenue = [DailyRevenue(date=date(2026, 8, 1) + timedelta(days=i), amount="50000") for i in range(92)]
    revenue[80] = DailyRevenue(date=revenue[80].date, amount="4000")

    res = detect(AnomalyRequest(asOf=AS_OF, windowStart=date(2026, 9, 1), transactions=txns, dailyRevenue=revenue))
    kinds = {(f.kind, f.id) for f in res.flags}
    assert ("AMOUNT_OUTLIER", "ceb11") in kinds
    assert ("DUPLICATE_PAYMENT", "rent-dup") in kinds
    assert ("LARGE_ONE_OFF", "repair") in kinds
    assert ("REVENUE_DROP", f"revenue:{revenue[80].date.isoformat()}") in kinds
    outlier = next(f for f in res.flags if f.id == "ceb11")
    assert outlier.reason == "3.6x your usual Electricity payment (typical LKR 42,500)."  # 152,000 / 42,500
    # Normal months are not flagged.
    assert not any(f.id.startswith("ceb") and f.id != "ceb11" for f in res.flags)
    assert not any(f.id.startswith("small") for f in res.flags)


# --------------------------------------------------------------------------- classifier


def test_classifier_learns_from_labelled_lines() -> None:
    data = {
        "6200": ["CEB BILL PMT 0412345678", "CEB BILL PAYMENT KANDY", "CEYLON ELECTRICITY BOARD ONLINE"],
        "6220": ["DIALOG FIBRE 0112345678", "DIALOG AXIATA BILL", "SLT MOBITEL BROADBAND"],
        "5010": ["KEELLS SUPER NUGEGODA", "CARGILLS FOOD CITY KANDY", "KEELLS WHOLESALE PURCHASE"],
        "6300": ["PICKME TRIP 88231", "UBER TRIP HELP.UBER.COM", "PICKME RIDE 7762"],
    }
    training = [LabelledText(text=t, label=label) for label, ts in data.items() for t in ts for _ in range(2)]
    res = classify(
        ClassifyRequest(
            training=training,
            items=[
                ClassifyItem(id="a", text="CEB BILL PMT 0499999999"),
                ClassifyItem(id="b", text="KEELLS SUPER MAHARAGAMA 9911"),
                ClassifyItem(id="c", text="PICKME TRIP 1234"),
            ],
            minExamples=10,
        )
    )
    assert res.trained and res.classes == 4
    assert [p.label for p in res.predictions] == ["6200", "5010", "6300"]
    assert all(p.probability > 0.4 for p in res.predictions)


def test_classifier_refuses_to_train_on_too_little_data() -> None:
    res = classify(
        ClassifyRequest(training=[LabelledText(text="CEB", label="6200")], items=[ClassifyItem(id="x", text="CEB")])
    )
    assert not res.trained and "at least" in (res.reason or "")


# --------------------------------------------------------------------------- health score


def test_band_interpolation() -> None:
    assert band_score(1.25, CURRENT_RATIO) == 55
    assert band_score(10, CURRENT_RATIO) == 100
    assert band_score(0.1, CURRENT_RATIO) == 0
    assert band_score(37.5, DSO_DAYS) == 75


def test_health_score_is_explained() -> None:
    res = score(
        HealthRequest(
            asOf=AS_OF,
            metrics=HealthMetrics(
                currentAssets="3000000",
                currentLiabilities="1500000",
                revenue12m="24000000",
                netProfit12m="2400000",
                revenue3m="6000000",
                operatingCashFlow3m="600000",
                receivables="900000",
                revenue90d="6000000",
                debt="500000",
                equity="2000000",
            ),
        )
    )
    by = {c.key: c for c in res.components}
    assert by["liquidity"].score == 90 and by["profitability"].score == 75 and by["cash_generation"].score == 80
    assert by["collection"].score == 100 and by["leverage"].score == 100
    assert res.score == round(sum(c.contribution for c in res.components)) == 87
    assert res.grade == "Strong"
    assert "LKR 2.00" in by["liquidity"].explanation


def test_negative_equity_scores_zero_leverage() -> None:
    m = HealthMetrics(
        currentAssets="100",
        currentLiabilities="1000",
        revenue12m="0",
        netProfit12m="-50",
        revenue3m="0",
        operatingCashFlow3m="-10",
        receivables="0",
        revenue90d="0",
        debt="900",
        equity="-800",
    )
    res = score(HealthRequest(asOf=AS_OF, metrics=m))
    assert res.grade == "At risk"
    assert next(c for c in res.components if c.key == "leverage").score == 0


# --------------------------------------------------------------------------- HTTP


def test_service_token_is_enforced_when_configured(monkeypatch) -> None:  # type: ignore[no-untyped-def]
    from app import config

    config.get_settings.cache_clear()
    monkeypatch.setenv("INTEL_SERVICE_TOKEN", "s3cret")
    client = TestClient(app)
    body = {"asOf": "2026-10-31", "metrics": {k: "1" for k in HealthMetrics.model_fields}}
    assert client.post("/v1/health-score", json=body).status_code == 401
    assert client.post("/v1/health-score", json=body, headers={"X-Service-Token": "s3cret"}).status_code == 200
    config.get_settings.cache_clear()


def test_holidays_are_not_sales_drops() -> None:
    days = [date(2026, 2, 1) + timedelta(days=i) for i in range(90)]
    revenue = [
        DailyRevenue(date=d, amount="2000" if d in (date(2026, 4, 14), date(2026, 3, 3)) else "50000") for d in days
    ]
    res = detect(AnomalyRequest(asOf=days[-1], windowStart=date(2026, 3, 1), transactions=[], dailyRevenue=revenue))
    assert [f.id for f in res.flags] == ["revenue:2026-03-03"]  # New Year (14 April) is expected to be quiet
    res = detect(
        AnomalyRequest(
            asOf=days[-1],
            windowStart=date(2026, 3, 1),
            transactions=[],
            dailyRevenue=revenue,
            holidays=[date(2026, 3, 3)],
        )
    )
    assert res.flags == []  # e.g. a Poya day passed in by the API


def test_a_young_regular_category_is_compared_with_its_own_history() -> None:
    base = [
        Txn(
            id=f"s{i}",
            date=date(2026, 1, 1) + timedelta(days=3 * i),
            category="5010",
            categoryName="Stock",
            counterparty="S",
            amount=f"{30000 + 37 * i}",
            direction="OUT",
        )
        for i in range(60)
    ]
    bills = [
        Txn(
            id=f"e{m}",
            date=date(2026, 1 + m, 10),
            category="6200",
            categoryName="Electricity",
            counterparty="CEB",
            amount="46000",
            direction="OUT",
        )
        for m in range(4)
    ]
    spike = Txn(
        id="spike",
        date=date(2026, 5, 10),
        category="6200",
        categoryName="Electricity",
        counterparty="CEB",
        amount="170000",
        direction="OUT",
    )
    res = detect(
        AnomalyRequest(asOf=date(2026, 5, 31), windowStart=date(2026, 5, 1), transactions=[*base, *bills, spike])
    )
    flag = next(f for f in res.flags if f.id == "spike")
    assert flag.kind == "AMOUNT_OUTLIER"
    assert flag.reason == "3.7x your usual Electricity payment (typical LKR 46,000, from 4 earlier payments)."
