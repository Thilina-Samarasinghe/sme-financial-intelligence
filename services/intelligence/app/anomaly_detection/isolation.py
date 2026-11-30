"""Anomaly candidate v2 (Phase 6): Isolation Forest over payments.

Unsupervised: it learns what a normal payment looks like for this business and
scores how easy each one is to isolate. Features per payment:

- log amount;
- log ratio to the category's median over the previous year (overall median if the
  category has fewer than 3 earlier payments);
- how often the category was used in the previous year;
- days since the previous payment to the same counterparty, and whether that one
  had the same amount (duplicates are "too soon, same amount");
- weekday and day of month (rent and payroll have fixed days).

Evaluated against the v1 rules in ``evaluation/run_evaluation.py`` at the same
number of flags; see ADR 0009 for the adoption decision.
"""

from __future__ import annotations

import math
import statistics
from collections import defaultdict
from datetime import timedelta

import numpy as np
from sklearn.ensemble import IsolationForest

from app.schemas import AnomalyRequest, Txn


def _features(out: list[Txn]) -> np.ndarray:
    by_cat: dict[str, list[tuple[object, float]]] = defaultdict(list)
    last_by_party: dict[str, tuple[object, float]] = {}
    all_amounts: list[float] = []
    rows = []
    for t in out:
        x = float(t.amount)
        year_ago = t.date - timedelta(days=365)
        prior = [a for d, a in by_cat[t.category] if d >= year_ago]  # type: ignore[operator]
        base = statistics.median(prior) if len(prior) >= 3 else (statistics.median(all_amounts) if all_amounts else x)
        last = last_by_party.get(t.counterparty)
        gap = min(400, (t.date - last[0]).days) if last else 400  # type: ignore[operator]
        same_amount = 1.0 if last and abs(last[1] - x) < 0.005 else 0.0
        rows.append(
            [
                math.log1p(x),
                math.log((x + 1) / (base + 1)),
                math.log1p(len(prior)),
                math.log1p(gap),
                same_amount,
                t.date.weekday(),
                t.date.day,
            ]
        )
        by_cat[t.category].append((t.date, x))
        last_by_party[t.counterparty] = (t.date, x)
        all_amounts.append(x)
    return np.array(rows, dtype=float)


def isolation_scores(req: AnomalyRequest) -> dict[str, float]:
    """Anomaly score (higher = more unusual) for every payment dated in the window."""
    out = sorted((t for t in req.transactions if t.direction == "OUT"), key=lambda t: t.date)
    if len(out) < 30:
        return {}
    X = _features(out)
    forest = IsolationForest(n_estimators=300, contamination="auto", random_state=0)
    forest.fit(X)
    scores = -forest.score_samples(X)
    return {t.id: float(s) for t, s in zip(out, scores, strict=True) if t.date >= req.windowStart}
