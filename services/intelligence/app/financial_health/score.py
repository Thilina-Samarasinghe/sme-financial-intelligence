"""Financial health score: a transparent, documented formula (docs/health-score.md).

Five ratios, each mapped to 0-100 by piecewise-linear bands, combined with
fixed weights. No machine learning: an owner (or their accountant) can
recompute every number by hand, and every component explains itself.
"""

from __future__ import annotations

from itertools import pairwise

from app.schemas import HealthComponent, HealthRequest, HealthResponse

Band = list[tuple[float, float]]  # (ratio value, score) points, ascending by value

#: Bands and weights. Changing them is a product decision: update docs/health-score.md too.
CURRENT_RATIO: Band = [(0.5, 0), (1.0, 40), (1.5, 70), (2.0, 90), (3.0, 100)]
NET_MARGIN: Band = [(-0.10, 0), (0.0, 30), (0.05, 55), (0.10, 75), (0.20, 95), (0.30, 100)]
OCF_MARGIN: Band = [(-0.10, 0), (0.0, 35), (0.05, 60), (0.10, 80), (0.20, 100)]
DSO_DAYS: Band = [(15, 100), (30, 85), (45, 65), (60, 45), (90, 20), (120, 0)]  # lower is better
DEBT_TO_EQUITY: Band = [(0.25, 100), (0.5, 90), (1.0, 70), (2.0, 40), (4.0, 0)]  # lower is better

WEIGHTS = {"liquidity": 0.25, "profitability": 0.25, "cash_generation": 0.20, "collection": 0.15, "leverage": 0.15}


def band_score(value: float, band: Band) -> float:
    """Linear interpolation between band points, clamped at both ends."""
    if value <= band[0][0]:
        return band[0][1]
    if value >= band[-1][0]:
        return band[-1][1]
    for (x0, s0), (x1, s1) in pairwise(band):
        if x0 <= value <= x1:
            return s0 + (s1 - s0) * (value - x0) / (x1 - x0)
    return band[-1][1]


def grade(score: float) -> str:
    return "Strong" if score >= 80 else "Healthy" if score >= 65 else "Watch" if score >= 45 else "At risk"


def score(req: HealthRequest) -> HealthResponse:
    m = {k: float(v) for k, v in req.metrics.model_dump().items()}
    comps: list[HealthComponent] = []

    def add(key: str, label: str, value: float | None, display: str, s: float, explanation: str) -> None:
        w = WEIGHTS[key]
        comps.append(
            HealthComponent(
                key=key,
                label=label,
                value=value,
                display=display,
                score=round(s, 1),
                weight=w,
                contribution=round(s * w, 1),
                explanation=explanation,
            )
        )

    # 1. Liquidity: current ratio.
    if m["currentLiabilities"] <= 0:
        cr = None
        s = 100.0 if m["currentAssets"] > 0 else 0.0
        add(
            "liquidity", "Liquidity (current ratio)", cr, "no short-term debts", s, "Nothing is owed in the short term."
        )
    else:
        cr = m["currentAssets"] / m["currentLiabilities"]
        add(
            "liquidity",
            "Liquidity (current ratio)",
            round(cr, 2),
            f"{cr:.2f}",
            band_score(cr, CURRENT_RATIO),
            f"LKR {cr:.2f} of cash, receivables and stock for every LKR 1 owed in the short term (1.5 or more is comfortable).",
        )

    # 2. Profitability: net margin over 12 months.
    if m["revenue12m"] <= 0:
        add(
            "profitability",
            "Profitability (net margin, 12 months)",
            None,
            "no revenue",
            0.0,
            "No revenue in the last 12 months.",
        )
    else:
        nm = m["netProfit12m"] / m["revenue12m"]
        add(
            "profitability",
            "Profitability (net margin, 12 months)",
            round(nm, 4),
            f"{nm:.1%}",
            band_score(nm, NET_MARGIN),
            f"LKR {nm * 100:.1f} profit kept from every LKR 100 of sales.",
        )

    # 3. Cash generation: operating cash flow margin over 3 months.
    if m["revenue3m"] <= 0:
        add(
            "cash_generation",
            "Cash generation (operating cash flow, 3 months)",
            None,
            "no revenue",
            0.0,
            "No revenue in the last 3 months.",
        )
    else:
        om = m["operatingCashFlow3m"] / m["revenue3m"]
        add(
            "cash_generation",
            "Cash generation (operating cash flow, 3 months)",
            round(om, 4),
            f"{om:.1%} of sales",
            band_score(om, OCF_MARGIN),
            f"Day-to-day operations turned {om:.1%} of sales into cash over the last 3 months.",
        )

    # 4. Collection: days sales outstanding.
    if m["receivables"] <= 0:
        add(
            "collection",
            "Collection (days sales outstanding)",
            0.0,
            "nothing owed",
            100.0,
            "No customer invoices are outstanding.",
        )
    elif m["revenue90d"] <= 0:
        add(
            "collection",
            "Collection (days sales outstanding)",
            None,
            "no recent sales",
            0.0,
            "Invoices are outstanding but there were no sales in 90 days.",
        )
    else:
        dso = m["receivables"] / m["revenue90d"] * 90
        add(
            "collection",
            "Collection (days sales outstanding)",
            round(dso, 1),
            f"{dso:.0f} days",
            band_score(dso, DSO_DAYS),
            f"Customers take about {dso:.0f} days of sales to pay (under 30 is good).",
        )

    # 5. Leverage: debt to equity.
    if m["equity"] <= 0:
        add(
            "leverage",
            "Leverage (debt to equity)",
            None,
            "negative equity",
            0.0,
            "Liabilities exceed assets: the business owes more than it owns.",
        )
    else:
        de = m["debt"] / m["equity"]
        add(
            "leverage",
            "Leverage (debt to equity)",
            round(de, 2),
            f"{de:.2f}",
            band_score(de, DEBT_TO_EQUITY),
            "No loans."
            if de == 0
            else f"LKR {de:.2f} of loans for every LKR 1 of owner's equity (under 1 is comfortable).",
        )

    total = round(sum(c.contribution for c in comps))
    return HealthResponse(
        asOf=req.asOf,
        score=total,
        grade=grade(total),
        components=comps,
        method="Weighted bands: liquidity 25%, profitability 25%, cash generation 20%, collection 15%, leverage 15% (docs/health-score.md).",
    )
