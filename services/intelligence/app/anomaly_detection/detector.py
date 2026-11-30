"""Statistical anomaly detection v1 (Isolation Forest is a Phase 6 candidate).

Every flag carries a plain-language reason. A flag means "please review",
never "fraud". Detectors:

AMOUNT_OUTLIER     payment far above this category's usual amount
                   (robust z = (x - median) / (1.4826 * MAD) > 4 and x > 1.5 x median, >= 6 prior payments)
DUPLICATE_PAYMENT  same category, counterparty and amount within 3 days
LARGE_ONE_OFF      new or rarely-used category (<= 1 prior payment, or > 3 x its few earlier ones),
                   amount >= 3 x the median of all payments (needs >= 20 payments)
REVENUE_DROP       a day's sales below 30 % of the median of the same weekday over the previous 8 weeks
                   (not on Sri Lankan fixed-date holidays or the holidays passed in the request)
"""

from __future__ import annotations

import statistics
from collections import defaultdict
from datetime import timedelta

import numpy as np

from app.calendar_lk import FIXED_HOLIDAYS
from app.schemas import AnomalyFlag, AnomalyRequest, AnomalyResponse, Txn, money

MIN_HISTORY = 6
Z_THRESHOLD = 4.0
DUPLICATE_DAYS = 3
DROP_RATIO = 0.30
ONE_OFF_MULTIPLE = 3.0


def _fmt(x: float) -> str:
    return f"LKR {x:,.0f}"


def _severity(score: float) -> str:
    return "critical" if score >= 10 else "warning" if score >= 5 else "info"


def detect(req: AnomalyRequest) -> AnomalyResponse:
    flags: list[AnomalyFlag] = []
    # Stable sort on date: within a day, the input (posting) order decides which of two is "the second".
    out = sorted((t for t in req.transactions if t.direction == "OUT"), key=lambda t: t.date)
    by_cat: dict[str, list[Txn]] = defaultdict(list)
    for t in out:
        by_cat[t.category].append(t)

    all_amounts = np.array([float(t.amount) for t in out]) if out else np.zeros(0)
    enough_payments = len(all_amounts) >= 20
    overall_median = float(np.median(all_amounts)) if len(all_amounts) else 0.0

    for cat, txns in by_cat.items():
        for i, t in enumerate(txns):
            if t.date < req.windowStart:
                continue
            x = float(t.amount)
            prior = [float(p.amount) for p in txns[:i] if p.date >= t.date - timedelta(days=365)]

            if len(prior) >= MIN_HISTORY:
                med = statistics.median(prior)
                mad = statistics.median([abs(v - med) for v in prior])
                scale = 1.4826 * mad if mad > 0 else max(med * 0.05, 1.0)
                z = (x - med) / scale
                if z > Z_THRESHOLD and x > 1.5 * med:
                    ratio = x / med if med else float("inf")
                    flags.append(
                        AnomalyFlag(
                            id=t.id,
                            kind="AMOUNT_OUTLIER",
                            date=t.date,
                            severity=_severity(ratio * 2),
                            score=round(z, 2),
                            amount=t.amount,
                            category=cat,
                            reason=f"{ratio:.1f}x your usual {t.categoryName} payment (typical {_fmt(med)}).",
                        )
                    )
            elif (
                enough_payments
                and overall_median > 0
                and x >= ONE_OFF_MULTIPLE * overall_median
                # Not an established payment: a new monthly bill (rent, payroll) repeats a similar amount.
                and (len(prior) <= 1 or x > 3 * statistics.median(prior))
            ):
                if len(prior) >= 2:
                    # A young but regular category (e.g. a monthly bill with a few months of history):
                    # compare with its own earlier payments, not with "a rarely used category".
                    med = statistics.median(prior)
                    flags.append(
                        AnomalyFlag(
                            id=t.id,
                            kind="AMOUNT_OUTLIER",
                            date=t.date,
                            severity="warning",
                            score=round(x / med, 2),
                            amount=t.amount,
                            category=cat,
                            reason=f"{x / med:.1f}x your usual {t.categoryName} payment (typical {_fmt(med)}, from {len(prior)} earlier payments).",
                        )
                    )
                else:
                    flags.append(
                        AnomalyFlag(
                            id=t.id,
                            kind="LARGE_ONE_OFF",
                            date=t.date,
                            severity="warning",
                            score=round(x / overall_median, 2),
                            amount=t.amount,
                            category=cat,
                            reason=f"{x / overall_median:.0f}x your typical payment ({_fmt(x)} vs {_fmt(overall_median)}), in a rarely used category ({t.categoryName}).",
                        )
                    )

    # Duplicates: an identical payment shortly after another one.
    for txns in by_cat.values():
        for i, t in enumerate(txns):
            if t.date < req.windowStart:
                continue
            for p in reversed(txns[:i]):
                if (t.date - p.date).days > DUPLICATE_DAYS:
                    break
                if p.amount == t.amount and p.counterparty == t.counterparty:
                    flags.append(
                        AnomalyFlag(
                            id=t.id,
                            kind="DUPLICATE_PAYMENT",
                            date=t.date,
                            severity="warning",
                            score=1.0,
                            amount=t.amount,
                            category=t.category,
                            relatedId=p.id,
                            reason=f"Same amount ({_fmt(float(t.amount))}) and payee as a payment on {p.date.isoformat()}: possibly paid twice.",
                        )
                    )
                    break

    # Sales drops vs the same weekday.
    rev = {r.date: float(r.amount) for r in req.dailyRevenue}
    extra_holidays = set(req.holidays)
    for d in sorted(rev):
        if d < req.windowStart or d in extra_holidays or (d.month, d.day) in FIXED_HOLIDAYS:
            continue
        same = [rev[d - timedelta(days=7 * k)] for k in range(1, 9) if (d - timedelta(days=7 * k)) in rev]
        if len(same) < 4:
            continue
        med = statistics.median(same)
        if med > 0 and rev[d] < DROP_RATIO * med:
            share = rev[d] / med
            flags.append(
                AnomalyFlag(
                    id=f"revenue:{d.isoformat()}",
                    kind="REVENUE_DROP",
                    date=d,
                    severity="warning" if share > 0.1 else "critical",
                    score=round(1 - share, 3),
                    amount=money(rev[d]),
                    reason=f"Sales were {share:.0%} of a typical {d.strftime('%A')} ({_fmt(rev[d])} vs {_fmt(med)}).",
                )
            )

    flags.sort(key=lambda f: (f.date, f.kind, f.id))
    return AnomalyResponse(flags=flags)
