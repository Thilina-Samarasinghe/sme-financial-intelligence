"""Forecast models for the *unscheduled* daily cash flow (cash sales, ad-hoc spending).

Each model is fit on a history array and returns a point forecast for the next
`h` days plus its in-sample one-step residuals (used for intervals).
All models are deliberately simple and explainable (v1); SARIMA/XGBoost are
Phase 6 candidates that must beat these in the backtest to be adopted.
"""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass
from datetime import date

import numpy as np

Array = np.ndarray


@dataclass(frozen=True)
class Fit:
    forecast: Array
    residuals: Array


def naive_mean(y: Array, h: int, window: int = 28, *, start: date | None = None) -> Fit:
    """Average of the last `window` days, flat."""
    w = y[-window:] if len(y) >= 1 else np.zeros(1)
    level = float(np.mean(w)) if len(w) else 0.0
    fitted = np.array([np.mean(y[max(0, i - window) : i]) if i else 0.0 for i in range(len(y))])
    return Fit(np.full(h, level), y - fitted)


def weekday_average(y: Array, h: int, weeks: int = 8, *, start: date | None = None) -> Fit:
    """Same-weekday average of the last `weeks` observed weeks, repeated weekly.

    Every forecast day uses the latest `weeks` observations of its weekday, so the
    forecast is a stable 7-day profile (weekend trading patterns) at any horizon.
    """
    n = len(y)
    if n == 0:
        return Fit(np.zeros(h), np.zeros(0))
    profile = np.empty(7)
    for r in range(7):
        idx = [j for j in range(n - 1, -1, -1) if (j - n) % 7 == r][:weeks]
        profile[r] = float(np.mean(y[idx])) if idx else float(np.mean(y[-28:]))
    out = np.array([profile[k % 7] for k in range(h)])
    fitted = np.zeros(n)
    for i in range(n):
        same = [y[j] for j in range(i - 7, max(-1, i - 7 * weeks - 1), -7) if j >= 0]
        fitted[i] = float(np.mean(same)) if same else 0.0
    return Fit(out, y - fitted)


def _holt_winters_run(
    y: Array, alpha: float, beta: float, gamma: float, phi: float, m: int
) -> tuple[float, float, Array, Array]:
    n = len(y)
    level = float(np.mean(y[:m]))
    trend = 0.0
    season = np.array(y[:m] - level, dtype=float)
    fitted = np.zeros(n)
    for t in range(n):
        s = season[t % m]
        fitted[t] = level + phi * trend + s
        prev_level = level
        level = alpha * (y[t] - s) + (1 - alpha) * (prev_level + phi * trend)
        trend = beta * (level - prev_level) + (1 - beta) * phi * trend
        season[t % m] = gamma * (y[t] - level) + (1 - gamma) * s
    return level, trend, season, fitted


def holt_winters(y: Array, h: int, m: int = 7, *, start: date | None = None) -> Fit:
    """Additive Holt-Winters with damped trend and weekly seasonality.

    Smoothing parameters are chosen by a small grid search minimising in-sample
    one-step squared error, which keeps the model transparent and dependency-free.
    """
    if len(y) < 3 * m:
        return weekday_average(y, h)
    best: tuple[float, tuple[float, float, float]] | None = None
    phi = 0.98
    for alpha in (0.05, 0.1, 0.2, 0.35):
        for beta in (0.0, 0.01, 0.05):
            for gamma in (0.05, 0.1, 0.2, 0.35):
                _, _, _, fitted = _holt_winters_run(y, alpha, beta, gamma, phi, m)
                sse = float(np.sum((y[m:] - fitted[m:]) ** 2))
                if best is None or sse < best[0]:
                    best = (sse, (alpha, beta, gamma))
    assert best is not None
    alpha, beta, gamma = best[1]
    level, trend, season, fitted = _holt_winters_run(y, alpha, beta, gamma, phi, m)
    n = len(y)
    damp = np.cumsum([phi ** (k + 1) for k in range(h)])
    out = np.array([level + damp[k] * trend + season[(n + k) % m] for k in range(h)])
    return Fit(out, y - fitted)


#: Production candidates (v1). v2 candidates live in models_v2.py until the evaluation adopts them.
MODELS: dict[str, Callable[..., Fit]] = {
    "naive_mean": naive_mean,
    "weekday_average": weekday_average,
    "holt_winters": holt_winters,
}
