# FinSight SME: Implementation Plan

## Product decisions

| Decision       | Choice                                                                                                                                                              |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Market         | Sri Lanka first (LKR default, April–March fiscal year, VAT/SSCL tax codes, EPF/ETF accounts), with currency stored on every amount so multi-currency is cheap later |
| Business types | General-purpose core, with retail and service demo profiles                                                                                                         |
| Accounting     | Full double-entry (ADR 0002)                                                                                                                                        |
| Users          | Multiple users per business: OWNER, ACCOUNTANT, STAFF, VIEWER                                                                                                       |

## Roadmap (12 weeks, each phase ends with a demo)

| Phase                       | Weeks | Deliverables                                                                                                                                                    | Done when                                                                                            |
| --------------------------- | ----- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| 0. Skeleton ✅              | 1     | Monorepo, dev infrastructure, CI, API/web/intelligence skeletons, ledger schema + DB integrity rules, ADRs                                                      | CI is green; `pnpm dev` runs everything                                                              |
| 1. Ledger core ✅           | 2–3   | Auth (argon2, rotating refresh cookie), businesses/members/RBAC, chart-of-accounts templates, PostingService, reversals, audit log, synthetic data generator v1 | Property tests: any posting sequence keeps the trial balance at 0; cross-tenant access is impossible |
| 2. Money in and out ✅      | 4–5   | Customers, suppliers, expenses, invoices (VAT, partial payments, PDF), bills, idempotent payments, AR/AP aging                                                  | Invoice → partial → full payment is correct in the ledger and aging reports                          |
| 3. Reports and dashboard ✅ | 6     | P&L, balance sheet, cash flow statement, KPI cards, Recharts trends                                                                                             | Dashboard numbers match the trial balance                                                            |
| 4. Data ingestion ✅        | 7     | Bank CSV import + mapping, duplicate detection, rule-based classification, receipts, recurring templates                                                        | A 3-month statement imports with one review pass                                                     |
| 5. Intelligence v1 ✅       | 8–9   | Postgres job queue (ADR 0008), FastAPI contract, hybrid forecast + backtest, statistical anomalies, ML classifier with feedback, health score                   | Forecast with intervals, alert inbox, evaluation report in `docs/`                                   |
| 6. Simulator + v2 models ✅ | 10    | Scenario builder/comparison; SARIMA/XGBoost and Isolation Forest compared against v1                                                                            | Honest v1-vs-v2 metrics                                                                              |
| 7. Hardening                | 11    | RBAC/tenant tests that try to break access, rate limiting, Swagger, scheduled report emails                                                                     | Playwright golden path passes in CI                                                                  |
| 8. Ship                     | 12    | Production compose, deploy, demo login + seeded data, README, screenshots, video                                                                                | A stranger can try it in 30 seconds                                                                  |

**Cut first if behind:** Postgres RLS, LLM summaries, v2 models, email reminders.
**Never cut:** ledger integrity, tenant isolation, tests.

## Intelligence engines

| Engine             | v1                                                                                                                                       | v2                                                                                            | Evaluation                                                           |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| Cash flow forecast | Known flows (AR shifted by each customer's historical delay, AP, recurring) + Holt-Winters/moving-average baseline for unscheduled flows | SARIMA/XGBoost with Sri Lankan holiday features, P10–P90 intervals                            | Rolling-origin backtest; MAE/RMSE/MAPE compared with the naive model |
| Anomaly detection  | Robust z-score (median/MAD) per category, vendor amount deviation, duplicate check                                                       | Isolation Forest                                                                              | Precision/recall on planted synthetic anomalies                      |
| Classification     | Merchant/keyword rules + per-business TF-IDF/logistic regression candidate (Phase 5)                                                     | TF-IDF + logistic regression on user corrections; low-confidence results go to a review queue | Macro-F1 on a held-out set                                           |
| Health score       | Five ratios → banded 0–100 sub-scores → documented weights                                                                               | Industry benchmarks                                                                           | `docs/health-score.md`                                               |
| Scenarios          | Forecast engine + adjustments (sales −20%, new hire + EPF/ETF, inventory purchase)                                                       | Saved scenarios, comparisons                                                                  | Deterministic unit tests                                             |

Phase 5 results: `docs/evaluation/README.md` (regenerate with `uv run python evaluation/run_evaluation.py`).

Every alert carries a human-readable reason code. Anomalies are "please review", never "fraud".

## Schema still to add (later phases)

Added so far: `customers`, `suppliers`, `tax_codes`, invoices, bills, `payments`, `expenses`,
`recurring_templates`, `bank_imports`/`bank_import_rows`, `attachments`, and in Phase 5 `jobs`,
`financial_forecasts`, `alerts` (replaces the planned `anomaly_events`) and `health_scores`.
Phase 6 added `scenarios`. Still to add: `budgets`.
