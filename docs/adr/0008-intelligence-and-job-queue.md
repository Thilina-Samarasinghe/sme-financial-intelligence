# ADR 0008: Intelligence v1 and a Postgres job queue

- Status: Accepted
- Date: 2026-12-02

## Context

Phase 5 adds the first intelligence features: a cash forecast with honest uncertainty, an alert
inbox for anomalies and cash shortfalls, an ML classifier for bank lines and a financial health
score. They need two things the app did not have yet:

1. **Background work.** Forecasts and scans should refresh every night without anyone pressing a
   button, and retry if the intelligence service is briefly down.
2. **A contract** between the API, which owns the data, and the Python service, which does the
   maths (ADR 0003: the Python service is stateless and never touches the database).

The plan said BullMQ on Redis. The development machine cannot run Redis: its C: drive and WSL
are nearly full, and Docker images must not be pulled there. Production would also need one more
service to run, back up and secure.

## Decision

### Jobs live in Postgres, not Redis

A `jobs` table is the queue:

- **Claiming a job:** one statement,
  `UPDATE jobs SET status='RUNNING' ... WHERE id = (SELECT id ... FOR UPDATE SKIP LOCKED LIMIT 1)`.
  Any number of workers can poll and never take the same job.
- **Retries:** exponential backoff (30 s, 60 s, ...) up to `max_attempts`. After that the job is
  `FAILED` and keeps its error message.
- **Crash recovery:** a job left `RUNNING` for 15 minutes (its worker died) is queued again.
- **No double queueing:** a unique `(type, business_id, dedupe_key)` key, cleared when the job
  finishes. A second "refresh" in the same minute returns the jobs already queued, and the
  nightly run is queued once per business per day.
- **The worker** runs inside the API process (`JOBS_ENABLED`, on by default, off in tests).
  Every 10 minutes it checks whether today's `nightly` job exists. That job queues, for every
  business with posted entries and in this order: `recurring_run`, `forecast`, `anomaly_scan`
  and `health_score`.
- **Who the job runs as:** scheduled work acts as the business's first owner, so recurring
  postings and audit entries have a real actor.

At SME scale (tens of jobs per business per day) Postgres handles this easily. It also keeps one
database to back up, and a job and the data it writes can be reasoned about in the same
transactions. If the volume ever outgrows it, the `JobsService` interface (`enqueue`,
`register`, `runPending`) can be backed by BullMQ without changing the handlers.

### The API builds inputs, Python computes, the API stores

`InputsService` turns the ledger into each engine's request, always scoped to one business:

- **Forecast:**
  - **Known flows:** open invoices with each customer's history of days late, open bills,
    upcoming recurring items, and the minimum-cash threshold.
  - **History:** a full 365-day series of daily cash movement _excluding_ invoice/bill payments
    and recurring postings. Those are already known flows, so counting them again would be
    double counting.
- **Anomalies:**
  - Every payment out of cash or bank, with its main account as the category and the merchant
    key of its memo as the counterparty.
  - Daily cash sales.
  - Reversed entries are left out, because a corrected mistake is not an anomaly.
  - History covers the scan window plus one year, because each payment is compared with the
    year before it.
- **Health score:** balance-sheet, P&L and cash-flow figures, all taken as of the same date.

Results are stored:

- **`financial_forecasts`:** the full request and result plus a SHA-256 `input_hash`, so every
  number shown can be traced to exactly what produced it.
- **`alerts`:**
  - Unique on `(business_id, dedupe_key)`. A rescan never duplicates an alert, and a
    _dismissed_ alert stays dismissed.
  - There is one cash-shortfall alert per business. Each forecast refreshes it, and it is
    resolved when a forecast no longer shows the shortfall.
- **`health_scores`:** the score with its components and the metrics they came from.

The Python service checks an `X-Service-Token` when `INTEL_SERVICE_TOKEN` is set.

### Engines (v1), chosen to be explainable and checked by `docs/evaluation/`

- **Forecast** = known flows + the unscheduled baseline.
  - The baseline comes from naive mean, same-weekday average or damped Holt-Winters, whichever
    had the lowest error in a rolling-origin backtest (12 origins, 30 days).
  - The 80% range is calibrated on that backtest's real 30-day errors. Its coverage is checked
    leave-one-out, and the result is shown to the user.
  - The first approach (daily residual spread × √days) gave bands that held 100% of the time.
    Payroll and rent are lumpy day to day but arrive every month, so that approach was replaced.
- **Collections:** due date + the customer's median past delay (≥ 2 paid invoices). The
  fallback is the median delay across all customers, then the due date.
- **Anomalies:** each flag carries a plain-language reason.
  - Robust z-score per category, duplicate payments within 3 days, large one-offs in new
    categories, and sales below 30% of the same weekday.
  - Sri Lankan fixed-date holidays (e.g. Avurudu) never count as a sales drop.
- **Classifier:** TF-IDF on character 3–5-grams + logistic regression, trained per request on
  the business's own posted lines (≥ 20), so no data crosses tenants.
  - In the importer it is candidate 5, at confidence min(0.90, p) and only when p ≥ 0.60. A
    business rule (0.95) or consistent history (0.90) still wins.
  - It is best-effort: if the service is down, the rule-based candidates still work.
- **Health score:** five ratios, banded, with fixed weights (`docs/health-score.md`). No ML,
  so an accountant can recompute it by hand.

## Consequences

- No new infrastructure; `pnpm dev` stays a single Postgres plus three processes.
- Several API processes would each run the worker. That is safe, because `SKIP LOCKED` prevents
  double execution and the nightly job is deduplicated, but it wastes polling. A
  `JOBS_ENABLED=false` web tier with one worker process is the production layout.
- API e2e tests replace the intelligence client with a recording fake. The engines have their
  own pytest suite and an offline evaluation, so neither test suite needs the other process.
