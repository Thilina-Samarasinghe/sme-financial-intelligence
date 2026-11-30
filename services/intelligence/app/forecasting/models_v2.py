"""Forecast model candidates v2 (Phase 6), evaluated against v1 before adoption.

- ``sarima``: seasonal ARIMA (1,0,1)(1,0,1)_7 with a constant (statsmodels).
- ``calendar_gbm``: gradient-boosted trees (scikit-learn HistGradientBoosting, the
  same algorithm family as XGBoost without a 200 MB dependency) on calendar features:
  weekday, day of month, month-start/end and Sri Lankan holidays, predicting the
  deviation from a 13-week level.
  Unlike the weekday average, it can learn payday and rent-day spikes.

Both need dates, so they take ``start`` (the date of ``y[0]``). Adoption into the
production registry is decided by ``evaluation/run_evaluation.py`` (ADR 0009).
"""

from __future__ import annotations

import warnings
from collections.abc import Callable
from datetime import date, timedelta

import numpy as np
from sklearn.ensemble import HistGradientBoostingRegressor

from app.calendar_lk import is_fixed_holiday
from app.forecasting.models import Array, Fit, weekday_average

#: The level is a 13-week mean: long enough to always contain three paydays and rent days.
LEVEL_WINDOW = 91


def _features(days: list[date]) -> Array:
    return np.column_stack(
        [
            [d.weekday() for d in days],
            [d.day for d in days],
            [d.month for d in days],
            [1.0 if d.day <= 3 else 0.0 for d in days],
            [1.0 if (d + timedelta(days=3)).month != d.month else 0.0 for d in days],
            [1.0 if is_fixed_holiday(d) else 0.0 for d in days],
        ]
    )


def calendar_gbm(y: Array, h: int, start: date | None = None) -> Fit:
    """Level (13-week mean, known at each day) + trees on the calendar for the deviation from it."""
    n = len(y)
    if start is None or n < LEVEL_WINDOW + 60:
        return weekday_average(y, h)
    days = [start + timedelta(days=i) for i in range(n)]
    csum = np.concatenate([[0.0], np.cumsum(y)])
    level = np.array([(csum[i] - csum[max(0, i - LEVEL_WINDOW)]) / max(1, min(i, LEVEL_WINDOW)) for i in range(n)])
    X = _features(days)
    model = HistGradientBoostingRegressor(
        max_iter=200, learning_rate=0.05, max_leaf_nodes=15, min_samples_leaf=5, random_state=0
    )
    model.fit(X[LEVEL_WINDOW:], (y - level)[LEVEL_WINDOW:])
    fitted = np.zeros(n)
    fitted[LEVEL_WINDOW:] = level[LEVEL_WINDOW:] + model.predict(X[LEVEL_WINDOW:])
    future = [start + timedelta(days=n + k) for k in range(h)]
    last_level = float(np.mean(y[-LEVEL_WINDOW:]))
    out = last_level + model.predict(_features(future))
    return Fit(np.asarray(out, dtype=float), y - fitted)


def sarima(y: Array, h: int, start: date | None = None) -> Fit:
    if len(y) < 56:
        return weekday_average(y, h)
    from statsmodels.tsa.statespace.sarimax import SARIMAX

    with warnings.catch_warnings():
        warnings.simplefilter("ignore")
        model = SARIMAX(y, order=(1, 0, 1), seasonal_order=(1, 0, 1, 7), trend="c")
        res = model.fit(disp=False, maxiter=60)
        out = np.asarray(res.forecast(h), dtype=float)
        fitted = np.asarray(res.fittedvalues, dtype=float)
    if not np.all(np.isfinite(out)):
        return weekday_average(y, h)
    return Fit(out, y - fitted)


V2_MODELS: dict[str, Callable[..., Fit]] = {
    "sarima": sarima,
    "calendar_gbm": calendar_gbm,
}
