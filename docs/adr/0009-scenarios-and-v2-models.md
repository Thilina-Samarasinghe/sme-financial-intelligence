# ADR 0009: Scenario simulator and v2 models

- Status: Accepted
- Date: 2026-12-03

## Context

Phase 6 has two goals:

1. A **scenario simulator**: "what if sales drop 20%, I hire a barista and buy an espresso
   machine?"
2. **v2 models**, adopted only if they beat v1 in an honest comparison.

The plan named SARIMA/XGBoost for forecasting and Isolation Forest for anomalies.

## Decision

### Scenarios use the delta method

The baseline forecast is computed once. Each adjustment becomes dated cash flows (its
_effect_), and the scenario is the baseline plus the cumulative effect, added to P10, P50 and
P90 alike.

- **Nothing else changes.** A scenario differs from the baseline only by what was changed.
  Refitting a model on modified data would also change the fit and could move the line for
  reasons the owner never asked about.
- **Every rupee is explained.** The response lists each adjustment's total and how it was
  worked out (e.g. _salary 80,000 + EPF 12% + ETF 3% = 92,000 a month, 3 payrolls_).
- **It is fast.** When a forecast with exactly the same inputs (same input hash) is already
  stored today, the API sends it as the baseline and nothing is refitted (0.3 s instead of
  about 15 s).
- **Deterministic** and covered by unit tests with hand-computed answers.

| Adjustment         | Cash effect                                                                                                                                                          |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `sales_change`     | ± percent of the forecast daily cash sales (same-weekday profile of the last year), from a start date. Stock purchases are not reduced automatically; the UI says so |
| `new_hire`         | gross salary × 1.15 (employer EPF 12% + ETF 3%) on each payday from the start date                                                                                   |
| `recurring_cost`   | a monthly amount on a day of the month (clamped to month end), between two dates                                                                                     |
| `one_off`          | a signed amount on one date (stock purchase, loan received)                                                                                                          |
| `collection_delay` | every expected invoice collection moved N days (never before tomorrow)                                                                                               |

Saved scenarios (`scenarios` table) store only the adjustments, never results. They are always
re-run against the latest data.

### v2 models: adopt what wins, reject what does not

Evaluated by `services/intelligence/evaluation/run_evaluation.py` on 6 synthetic businesses,
with the same rolling-origin backtest as v1 (12 origins, 30-day horizon):

| Model                          | 30-day error vs naive | Beats best v1 | 80% range held | Backtest time | Decision                   |
| ------------------------------ | --------------------: | ------------: | -------------: | ------------: | -------------------------- |
| SARIMA (1,0,1)(1,0,1)₇         |                  −51% |           6/6 |          ≈ 81% |      ≈ 12.5 s | **Adopted**                |
| Calendar gradient boosting     |                  −46% |           6/6 |          ≈ 72% |         ≈ 4 s | **Adopted** as a candidate |
| Same-weekday average (v1 best) |                  −21% |             — |          ≈ 79% |         0.1 s | Kept                       |

- **Both v2 forecast models join the candidate pool** (`CANDIDATES` in
  `forecasting/engine.py`). Each business's backtest still picks its own best model, so v2 is
  used only where it really is better on that business's data.
- **Calendar gradient boosting** learns payday, rent-day and month-end spikes that a weekday
  profile cannot. Its range is somewhat overconfident (72%), and the forecast page shows each
  business's measured coverage.
- **XGBoost was replaced by scikit-learn's `HistGradientBoostingRegressor`.** It is the same
  algorithm family (histogram-based gradient-boosted trees) and is already installed, which
  avoids about 200 MB of extra dependencies on a nearly full disk. Its first design used a
  28-day level as a feature, which is confounded with day of month (whether the window holds a
  payday). The final model predicts the deviation from a 13-week level using calendar features
  only.
- **Isolation Forest was rejected.** Allowed exactly as many flags as the v1 rules raised, it
  found 57.5% of the planted payment anomalies at 29.9% precision. The rules found 92.5% at
  48.1%. The v1 rules stay; they also explain themselves, which a forest score does not.
  `anomaly_detection/isolation.py` stays as a documented candidate.

### Cost of adoption

A full forecast now takes about 15 s, mostly SARIMA fits in the backtest. This is acceptable
because:

- the nightly job keeps a fresh stored forecast, so pages read results instead of computing;
- scenarios reuse the stored baseline;
- the API's intelligence timeout was raised to 60 s (`INTELLIGENCE_TIMEOUT_MS`).

If it becomes a problem: fit SARIMA once per origin with warm-started parameters, or move
"Run again" onto the job queue.

## Consequences

- One new dependency: `statsmodels` (about 40 MB with pandas, on D:).
- The evaluation report is the gate. A future model joins `CANDIDATES` only after the report
  shows it beats the current pool.
