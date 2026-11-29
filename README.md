<div align="center">

# FinSight SME

**AI-powered financial intelligence for small and medium-sized businesses**

Cash flow forecasting · Invoicing · Expense analytics · Financial health scoring · Scenario simulation

_Built on a double-entry ledger where the database itself enforces accounting integrity._

</div>

> **Project status:** Phase 0 (foundation) is complete. Phase 1 (ledger core) is next.
> The [roadmap](#18-roadmap) shows what is built and what is planned. Items marked ✅ exist in the
> code today; items marked 🗓️ are planned.

---

## Table of contents

1. [Why FinSight](#1-why-finsight)
2. [Target users](#2-target-users)
3. [Features](#3-features)
4. [Architecture](#4-architecture)
5. [Technology stack](#5-technology-stack)
6. [Financial engineering](#6-financial-engineering)
7. [Data model](#7-data-model)
8. [Intelligence engines](#8-intelligence-engines)
9. [Sri Lanka localisation](#9-sri-lanka-localisation)
10. [Security, roles and multi-tenancy](#10-security-roles-and-multi-tenancy)
11. [Project structure](#11-project-structure)
12. [Getting started](#12-getting-started)
13. [Running on Windows with limited disk space](#13-running-on-windows-with-limited-disk-space)
14. [Scripts reference](#14-scripts-reference)
15. [Testing and quality](#15-testing-and-quality)
16. [Continuous integration](#16-continuous-integration)
17. [API conventions](#17-api-conventions)
18. [Roadmap](#18-roadmap)
19. [Architecture decision records](#19-architecture-decision-records)
20. [Contributing conventions](#20-contributing-conventions)
21. [License](#21-license)

---

## 1. Why FinSight

Most small-business accounting tools only **record what happened**. FinSight is designed to help
an owner **understand what happened, predict what happens next, and decide what to do**.

A small retail shop owner in Sri Lanka wants answers to questions like these:

| Question                                            | Where FinSight answers it                     |
| --------------------------------------------------- | --------------------------------------------- |
| How much did my business earn and spend this month? | Financial Overview: P&L, KPIs                 |
| Which customers haven't paid their invoices?        | Accounts Receivable: aging report             |
| Will I have enough cash for salaries and suppliers? | Cash Flow Intelligence: 30/60/90-day forecast |
| Can I afford to buy new inventory next month?       | Scenario Simulator                            |
| Which expenses are increasing?                      | AI Insights: trend and anomaly detection      |
| Is my business financially healthy?                 | Financial Health Score, with an explanation   |

**Design principle:** correctness first, intelligence second. A forecast is worthless if the
ledger underneath it is wrong. That is why ledger integrity is enforced by the database, not
just by application code.

## 2. Target users

- Retail shops and supermarkets
- Restaurants and cafés
- Online stores
- Service businesses
- Small distributors and wholesalers

The first release targets **Sri Lankan SMEs** (LKR, local tax and fiscal conventions). The data
model stores a currency on every amount, so international and multi-currency support can be
added later without a schema rewrite.

## 3. Features

### 01 · Financial Overview 🗓️

- Revenue, expenses and net profit for any period
- Cash and bank balances
- Month-over-month and year-over-year comparisons
- KPI cards: gross margin, net margin, burn rate, runway, DSO, DPO

### 02 · Invoicing and Payments 🗓️

- Create, issue and void invoices, with line items and VAT
- Status tracking: draft, issued, partially paid, paid, overdue, void
- Partial payments and overpayment handling
- PDF invoice generation
- Automated payment reminders by email
- Idempotent payment recording (safe to retry)

### 03 · Income and Expense Management 🗓️

- Categorised income and expense records
- Recurring expense templates (rent, salaries, subscriptions)
- Bank statement CSV import with column mapping and duplicate detection
- Receipt attachments
- Search and filtering by date, category, counterparty and amount

### 04 · Accounts Receivable and Payable 🗓️

- Outstanding balances per customer and supplier
- Aging buckets: current, 1–30, 31–60, 61–90 and 90+ days
- Calendar of upcoming payment obligations
- Customer and supplier transaction history

### 05 · Cash Flow Intelligence 🗓️

- Historical cash flow statement
- 30, 60 and 90-day forecasts with uncertainty bands (P10–P90)
- Predicted cash shortage alerts ("balance drops below LKR 100,000 in week 6")
- Expected collections, adjusted by each customer's actual payment behaviour
- Upcoming supplier payments and recurring outflows

### 06 · AI Financial Intelligence 🗓️

- Automatic transaction classification that learns from your corrections
- Unusual spending detection, with a plain-language reason for every flag
- Revenue and expense trend analysis
- Actionable recommendations

### 07 · Financial Health Assessment 🗓️

- Liquidity, profitability, leverage, cash flow and collection indicators
- One 0–100 health score, built from a **transparent, documented formula**
- A breakdown showing which metrics raised or lowered the score

### 08 · Financial Scenario Simulator 🗓️

- What-if analysis: salary increases, a sales decline, expense growth, new hires, large inventory purchases
- Projected cash balance compared side by side with the baseline forecast
- Saved scenarios

### Platform features

| Feature                                                     | Status                                  |
| ----------------------------------------------------------- | --------------------------------------- |
| Double-entry ledger with integrity enforced by the database | ✅ schema and rules · 🗓️ PostingService |
| Exact decimal `Money` type (no floating point)              | ✅                                      |
| Multi-tenant data model with cross-tenant protection        | ✅ schema · 🗓️ API enforcement          |
| Append-only audit log                                       | ✅ schema · 🗓️ writers                  |
| Idempotency keys for payments                               | ✅ schema · 🗓️ middleware               |
| Health and readiness endpoints                              | ✅                                      |
| OpenAPI / Swagger documentation                             | ✅                                      |
| Authentication and role-based access                        | 🗓️ Phase 1                              |

## 4. Architecture

FinSight is a **modular monolith** (NestJS) with a **separate, stateless Python intelligence
service**.

```mermaid
flowchart LR
    U([Business owner / accountant]) --> W

    subgraph Frontend
      W[Next.js web app<br/>apps/web]
    end

    subgraph Core["Core backend · apps/api"]
      A[NestJS API<br/>auth · ledger · invoicing<br/>payments · reporting]
      Q[BullMQ workers<br/>forecasts · reports · reminders]
    end

    subgraph Data
      P[(PostgreSQL 17<br/>ledger · source of truth)]
      R[(Redis 7<br/>cache · job queues)]
    end

    subgraph Intelligence["services/intelligence"]
      I[FastAPI<br/>forecasting · anomalies<br/>classification · health · scenarios]
    end

    W -- REST / JSON --> A
    A --> P
    A --> R
    Q --> R
    Q -- aggregated tenant data --> I
    I -- predictions --> Q
    Q -- stores results --> P
    A -. email .-> M[Mailpit / SMTP]
```

### How an intelligence job runs (planned)

```mermaid
sequenceDiagram
    participant S as Scheduler / user action
    participant Q as BullMQ worker (API)
    participant DB as PostgreSQL
    participant AI as Intelligence service
    S->>Q: enqueue "forecast" for business X
    Q->>DB: aggregate daily cash flows, open AR/AP, recurring items (tenant-scoped)
    Q->>AI: POST /v1/forecast (JSON payload, service token)
    AI-->>Q: forecast + intervals + metrics
    Q->>DB: insert financial_forecasts (with input hash)
    Note over AI: Stateless. No database credentials.
```

### Key architectural decisions

| Decision                                              | Reason                                                                                                                             |
| ----------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| Modular monolith instead of microservices             | Avoids distributed transactions in the financial core; one developer, one laptop                                                   |
| Separate Python service for ML                        | Better data/ML ecosystem; different resource profile                                                                               |
| Python service has **no database access**             | Only one path to tenant data, so there are no tenancy bugs in Python ([ADR 0003](docs/adr/0003-stateless-intelligence-service.md)) |
| Ledger as the single source of truth                  | Every report agrees with every other report ([ADR 0002](docs/adr/0002-double-entry-ledger.md))                                     |
| Only infrastructure runs in Docker during development | Fast hot reload and lower RAM use                                                                                                  |

## 5. Technology stack

| Layer          | Technology                                               | Version          |
| -------------- | -------------------------------------------------------- | ---------------- |
| Frontend       | Next.js (App Router), React, TypeScript                  | 15.5, 19.1, 5.9  |
| UI             | Tailwind CSS · shadcn/ui 🗓️ · Recharts 🗓️                | 4.3              |
| Core backend   | NestJS, Prisma ORM                                       | 11, 6.19         |
| Database       | PostgreSQL                                               | 17               |
| Cache and jobs | Redis · BullMQ 🗓️                                        | 7                |
| Intelligence   | Python, FastAPI, Pydantic                                | 3.12             |
| Data and ML 🗓️ | pandas, NumPy, scikit-learn, statsmodels, XGBoost        | —                |
| Shared code    | `@finsight/shared`: `Money` on decimal.js, Zod 4 schemas | —                |
| Monorepo       | pnpm workspaces, Turborepo, uv (Python)                  | pnpm 10, turbo 2 |
| Testing        | Vitest, Jest + Supertest, PGlite, Pytest · Playwright 🗓️ | —                |
| Quality        | TypeScript strict, Prettier, Ruff, mypy (strict)         | —                |
| Infrastructure | Docker Compose, GitHub Actions                           | —                |

## 6. Financial engineering

These are the rules that make FinSight trustworthy. They matter more than any AI feature.

### 6.1 Double-entry posting

Every business event becomes a **balanced journal entry**, created through a single
`PostingService` (Phase 1). Reports are queries over `journal_lines`; no other table stores balances.

| Business event                             | Debit                                                  | Credit                             |
| ------------------------------------------ | ------------------------------------------------------ | ---------------------------------- |
| Invoice issued (LKR 118,000 incl. 18% VAT) | Accounts Receivable 118,000                            | Sales 100,000 · VAT Payable 18,000 |
| Customer pays                              | Bank 118,000                                           | Accounts Receivable 118,000        |
| Supplier bill received                     | Inventory / Expense                                    | Accounts Payable                   |
| Supplier paid                              | Accounts Payable                                       | Bank                               |
| Expense paid in cash                       | Expense (category)                                     | Cash                               |
| Correction                                 | A mirror **reversal entry** that links to the original |                                    |

### 6.2 Rules enforced by the database

All of these live in
[`apps/api/prisma/migrations/20261129000100_ledger_integrity`](apps/api/prisma/migrations/20261129000100_ledger_integrity/migration.sql)
and are proven by [`apps/api/test/ledger-integrity.spec.ts`](apps/api/test/ledger-integrity.spec.ts). ✅

| #   | Rule                                                                                       | Mechanism                                        | Error code        |
| --- | ------------------------------------------------------------------------------------------ | ------------------------------------------------ | ----------------- |
| 1   | A line is either a debit or a credit, and the amount is positive                           | `CHECK` constraint                               | `23514`           |
| 2   | A posted entry balances: total debits = total credits > 0, at least 2 lines                | Deferred constraint trigger, checked at `COMMIT` | `LG002`           |
| 3   | Entries are created as `DRAFT`, then posted                                                | Trigger                                          | `LG003`           |
| 4   | Posted entries and their lines can never be updated or deleted                             | Trigger                                          | `LG001`           |
| 5   | Corrections are made only by reversal, at most once per entry, and only for posted entries | Trigger + unique `reverses_entry_id`             | `LG005` / `23505` |
| 6   | A line cannot reference another business's entry or account                                | Composite foreign keys `(id, business_id)`       | `23503`           |
| 7   | Parent accounts and reversal targets belong to the same business                           | Trigger                                          | `LG004`           |
| 8   | A row's `business_id` can never change                                                     | Trigger                                          | `LG007`           |
| 9   | The audit log is append-only                                                               | Trigger                                          | `LG006`           |

**Posting flow (one transaction):** insert the entry as `DRAFT`, insert its lines, then
`UPDATE status = 'POSTED', posted_at = now()`. If the entry doesn't balance, the whole transaction
is rolled back at commit.

### 6.3 Money handling ✅

- Postgres stores money as `NUMERIC(19,4)`. **Never** `float` or `double`.
- TypeScript uses the `Money` class from `@finsight/shared` (decimal.js, 34-digit precision):
  - Same-currency arithmetic only; mixing currencies throws an error
  - Banker's rounding (half-even) to the currency's minor units
  - `allocate(n)` splits an amount into parts that sum **exactly** to the original (for instalments)
  - Formatting: `LKR 1,250,000.00` or lakh style `LKR 12,50,000.00`
- APIs exchange amounts as **decimal strings** (`"1250.00"`), never JSON numbers.
- Every amount is stored with an explicit ISO 4217 currency code. The default is `LKR`.

### 6.4 Idempotency 🗓️ (schema ✅)

Endpoints that change money (payments, posting) accept an `Idempotency-Key` header. The first
response is stored in `idempotency_keys` under a unique `(business_id, key)`. A retry returns the
stored response. Reusing a key with a different payload returns `422`.

### 6.5 Audit trail 🗓️ (schema ✅)

Every financial change writes an `audit_logs` row (actor, action, entity, before/after JSON, IP)
**in the same transaction** as the change. The table is append-only.

## 7. Data model

### 7.1 Implemented tables ✅

```mermaid
erDiagram
    users ||--o{ sessions : has
    users ||--o{ business_members : "belongs to"
    businesses ||--o{ business_members : has
    businesses ||--o{ accounts : "chart of accounts"
    businesses ||--o{ journal_entries : records
    journal_entries ||--|{ journal_lines : contains
    accounts ||--o{ journal_lines : "posted to"
    accounts ||--o{ accounts : "parent of"
    journal_entries ||--o| journal_entries : reverses
    businesses ||--o{ audit_logs : logs
    businesses ||--o{ idempotency_keys : stores

    businesses {
      uuid id PK
      text name
      enum type
      char3 base_currency "default LKR"
      smallint fiscal_year_start_month "default 4 (April)"
      text timezone "Asia/Colombo"
    }
    accounts {
      uuid id PK
      uuid business_id FK
      text code "unique per business"
      enum type "ASSET LIABILITY EQUITY REVENUE EXPENSE"
      text subtype "CASH BANK AR AP VAT_PAYABLE"
      bool is_system
    }
    journal_entries {
      uuid id PK
      uuid business_id FK
      date date
      enum status "DRAFT POSTED"
      text source_type "INVOICE PAYMENT EXPENSE MANUAL REVERSAL"
      uuid reverses_entry_id "unique"
    }
    journal_lines {
      uuid id PK
      uuid business_id FK
      uuid entry_id FK
      uuid account_id FK
      numeric debit "19,4"
      numeric credit "19,4"
    }
```

| Table              | Purpose                                                                    |
| ------------------ | -------------------------------------------------------------------------- |
| `users`            | User accounts (email, argon2 password hash)                                |
| `sessions`         | Refresh-token sessions (hashed token, expiry, revocation)                  |
| `businesses`       | Tenant: business profile, base currency, fiscal year, timezone, VAT number |
| `business_members` | User ↔ business link with a role (OWNER, ACCOUNTANT, STAFF, VIEWER)        |
| `accounts`         | Chart of accounts (hierarchical)                                           |
| `journal_entries`  | Accounting transactions (header)                                           |
| `journal_lines`    | Debit and credit lines                                                     |
| `audit_logs`       | Append-only activity history                                               |
| `idempotency_keys` | Safe retries for mutating requests                                         |

### 7.2 Planned tables 🗓️

| Table                              | Phase | Purpose                                                |
| ---------------------------------- | ----- | ------------------------------------------------------ |
| `customers`, `suppliers`           | 2     | Counterparties                                         |
| `tax_codes`                        | 2     | VAT, SSCL and other configurable rates                 |
| `invoices`, `invoice_items`        | 2     | Sales invoices                                         |
| `bills`, `bill_items`              | 2     | Supplier invoices (accounts payable)                   |
| `payments`, `payment_allocations`  | 2     | Money received or paid, allocated to invoices or bills |
| `expenses`                         | 2     | Direct expense records                                 |
| `recurring_templates`              | 4     | Rent, salaries, subscriptions                          |
| `bank_imports`, `bank_import_rows` | 4     | CSV staging and matching                               |
| `attachments`                      | 4     | Receipts and documents                                 |
| `budgets`                          | 5     | Budget limits per category                             |
| `classification_feedback`          | 5     | User corrections used to train the classifier          |
| `financial_forecasts`              | 5     | Stored forecast results and metrics                    |
| `anomaly_events`                   | 5     | Flagged transactions and their review status           |
| `scenarios`                        | 6     | Saved what-if scenarios                                |

## 8. Intelligence engines

All engines live in `services/intelligence/app/<engine>/`. Each starts with a simple,
explainable **baseline** (v1), and an ML version (v2) is adopted **only if it measurably beats the baseline**.

### 8.1 Cash flow forecasting

|                |                                                                                                                                                            |
| -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Inputs**     | Daily historical cash flows, open AR invoices (due dates), open AP bills, recurring templates, each customer's payment-delay history                       |
| **v1: hybrid** | **Known flows:** AR due dates shifted by each customer's median delay, AP, recurring items. **Unscheduled flows:** moving average or Holt-Winters baseline |
| **v2**         | SARIMA / XGBoost on unscheduled flows with calendar and Sri Lankan holiday features                                                                        |
| **Output**     | Daily projected balance for 30/60/90 days, P10–P90 band, shortage alerts                                                                                   |
| **Evaluation** | Rolling-origin backtest; MAE, RMSE and MAPE compared with a naive forecast                                                                                 |

### 8.2 Anomaly detection

|                |                                                                                                                 |
| -------------- | --------------------------------------------------------------------------------------------------------------- |
| **v1**         | Robust z-score per category (median and MAD), deviation from the vendor's usual amount, duplicate-payment check |
| **v2**         | Isolation Forest on amount, day of week, vendor frequency and category deviation                                |
| **Output**     | Flag + **reason code**, e.g. _"3.8× your usual Electricity payment"_                                            |
| **Evaluation** | Precision and recall on anomalies planted in the synthetic dataset                                              |

An anomaly means **"please review"**. It is never presented as fraud.

### 8.3 Transaction classification

|                |                                                                                             |
| -------------- | ------------------------------------------------------------------------------------------- |
| **v1**         | Merchant and keyword rules (`Dialog` → Utilities, `Keells` → Inventory, `Uber` → Transport) |
| **v2**         | TF-IDF + logistic regression trained on each business's corrections                         |
| **Behaviour**  | Low-confidence predictions go to a review queue; each correction becomes training data      |
| **Evaluation** | Macro-F1 on a held-out labelled set                                                         |

### 8.4 Financial health score

A transparent, documented formula. **Not** an opaque ML score. Initial proposal (tuned in Phase 5):

| Metric                    | Measures              | Weight |
| ------------------------- | --------------------- | ------ |
| Current ratio             | Short-term liquidity  | 25%    |
| Net profit margin         | Profitability         | 25%    |
| Operating cash flow trend | Cash generation       | 20%    |
| Receivable days (DSO)     | Collection efficiency | 15%    |
| Debt-to-equity            | Leverage              | 15%    |

Each metric is mapped to a 0–100 sub-score with documented piecewise bands. The UI shows each
metric's contribution. Full definitions will go in `docs/health-score.md`.

### 8.5 Scenario simulator

Applies adjustments (for example _sales −20%_, _+1 employee at LKR 80,000 + EPF/ETF_,
_LKR 500,000 inventory purchase in week 3_) to the forecast engine's inputs, then compares the
projected cash with the baseline. Deterministic and fully unit-tested.

### 8.6 Synthetic data 🗓️ (Phase 1)

A Python generator in `datasets/synthetic/` produces 2–3 years of realistic history for demo
businesses (a café and a retail shop), including seasonality, Avurudu, Vesak and December peaks,
slow-paying customers, recurring bills and **deliberately planted anomalies**. It posts through the
API, so all demo data is real ledger data.

## 9. Sri Lanka localisation

| Item                 | Approach                                                                              |
| -------------------- | ------------------------------------------------------------------------------------- |
| Currency             | LKR is the default base currency; ISO 4217 code on every amount                       |
| Fiscal year          | April–March by default (`fiscal_year_start_month = 4`), configurable                  |
| Timezone             | `Asia/Colombo` default                                                                |
| Taxes                | VAT and SSCL as **configurable** `tax_codes` (rates change; they are never hardcoded) |
| Payroll              | EPF (employee/employer) and ETF as configurable expense and liability accounts        |
| Number format        | Western (`1,250,000.00`) or lakh (`12,50,000.00`) grouping                            |
| Holidays             | Avurudu, Vesak, Poson and December as forecasting features                            |
| Business identifiers | Registration number and VAT number on the business profile                            |

## 10. Security, roles and multi-tenancy

### Multi-tenancy

- Every tenant-owned row has a `business_id`. ✅
- Composite foreign keys stop cross-tenant references at the database level. ✅
- A Prisma client extension will inject `business_id` into every query. 🗓️
- Stretch goal: Postgres row-level security (RLS) as a second layer. 🗓️

### Authentication 🗓️ (Phase 1)

- Passwords hashed with argon2id
- Short-lived JWT access token, plus a rotating refresh token in an `httpOnly`, `Secure`, `SameSite` cookie
- Only token **hashes** stored (`sessions`); reuse of a rotated token revokes the session
- Rate limiting on authentication endpoints

### Role permissions (planned)

| Capability                             | Owner | Accountant | Staff |  Viewer   |
| -------------------------------------- | :---: | :--------: | :---: | :-------: |
| View dashboards and reports            |  ✅   |     ✅     |  ✅   |    ✅     |
| Create invoices and expenses           |  ✅   |     ✅     |  ✅   |     —     |
| Post / reverse journal entries         |  ✅   |     ✅     |   —   |     —     |
| Manage chart of accounts and tax codes |  ✅   |     ✅     |   —   |     —     |
| Run forecasts and scenarios            |  ✅   |     ✅     |   —   | ✅ (view) |
| Manage members and roles               |  ✅   |     —      |   —   |     —     |
| Business settings                      |  ✅   |     —      |   —   |     —     |

### Other measures

`helmet` security headers ✅ · CORS limited to the web origin ✅ · fail-fast environment validation ✅ ·
secrets only in git-ignored `.env` files ✅ · audit logging 🗓️ · tests that try to break RBAC and tenant isolation 🗓️

## 11. Project structure

```
sme-financial-intelligence/
├── apps/
│   ├── api/                              # NestJS core backend
│   │   ├── prisma/
│   │   │   ├── schema.prisma             # Data model
│   │   │   └── migrations/
│   │   │       ├── 20261129000000_init/              # Generated tables
│   │   │       └── 20261129000100_ledger_integrity/  # Hand-written DB rules
│   │   ├── src/
│   │   │   ├── main.ts                   # Bootstrap: helmet, CORS, Swagger, /api/v1 prefix
│   │   │   ├── app.module.ts
│   │   │   ├── config/env.ts             # Zod-validated environment
│   │   │   ├── health/                   # /health/live, /health/ready
│   │   │   └── prisma/                   # PrismaService (global module)
│   │   ├── test/
│   │   │   └── ledger-integrity.spec.ts  # DB rules proven on PGlite
│   │   └── .env.example
│   └── web/                              # Next.js frontend
│       ├── src/app/                      # App Router pages, layout, Tailwind theme
│       ├── src/lib/api.ts                # API client helpers
│       └── .env.example
├── packages/
│   └── shared/                           # Shared by web and API
│       └── src/
│           ├── money/money.ts            # Money value object (+ tests)
│           └── schemas/                  # Zod schemas: common, business, ledger
├── services/
│   └── intelligence/                     # Python FastAPI service (uv)
│       ├── app/
│       │   ├── main.py                   # /health, /v1/engines
│       │   ├── config.py                 # INTEL_* settings
│       │   ├── forecasting/
│       │   ├── anomaly_detection/
│       │   ├── classification/
│       │   ├── financial_health/
│       │   └── scenarios/
│       ├── models/                       # Cached model artefacts (git-ignored)
│       ├── tests/
│       ├── pyproject.toml / uv.lock
│       └── package.json                  # Lets Turborepo run uv tasks
├── infrastructure/
│   └── docker-compose.yml                # Postgres 17, Redis 7, Mailpit
├── datasets/synthetic/                   # Generated demo data (Phase 1)
├── docs/
│   ├── IMPLEMENTATION_PLAN.md
│   └── adr/                              # Architecture decision records
├── .github/workflows/ci.yml
├── package.json · pnpm-workspace.yaml · turbo.json · tsconfig.base.json
├── README.md
└── LICENSE
```

## 12. Getting started

### Prerequisites

| Tool    | Version                             | Check                                   |
| ------- | ----------------------------------- | --------------------------------------- |
| Node.js | 20.19+                              | `node -v`                               |
| pnpm    | 10.x                                | `pnpm -v` (or `corepack enable`)        |
| Python  | 3.12                                | `python --version`                      |
| uv      | latest                              | `uv --version`                          |
| Docker  | Engine in WSL **or** Docker Desktop | `wsl docker version` / `docker version` |

> **On Windows with little free space on C:**, read [section 13](#13-running-on-windows-with-limited-disk-space) first.

### Setup

```powershell
# 1. Install dependencies
pnpm install
cd services/intelligence; uv sync; cd ../..

# 2. Environment files
copy apps\api\.env.example apps\api\.env
copy apps\web\.env.example apps\web\.env.local

# 3. Start Postgres, Redis and Mailpit
pnpm infra:wsl:up        # Docker Engine inside WSL (recommended here)
# or: pnpm infra:up      # Docker Desktop

# 4. Apply database migrations
pnpm db:deploy

# 5. Run everything (web, API and intelligence service, with hot reload)
pnpm dev
```

### Local URLs

| Service                   | URL                                            |
| ------------------------- | ---------------------------------------------- |
| Web app                   | http://localhost:3000                          |
| API                       | http://localhost:4000                          |
| API docs (Swagger)        | http://localhost:4000/docs                     |
| API readiness             | http://localhost:4000/health/ready             |
| Intelligence service docs | http://localhost:8000/docs                     |
| Mailpit (test inbox)      | http://localhost:8025                          |
| PostgreSQL                | `localhost:5432` · user/password/db `finsight` |
| Redis                     | `localhost:6379`                               |

### Environment variables (`apps/api/.env`)

| Variable                                   | Purpose                    | Default (dev)                                            |
| ------------------------------------------ | -------------------------- | -------------------------------------------------------- |
| `DATABASE_URL`                             | Postgres connection        | `postgresql://finsight:finsight@localhost:5432/finsight` |
| `REDIS_URL`                                | Redis connection           | `redis://localhost:6379`                                 |
| `API_PORT`                                 | API port                   | `4000`                                                   |
| `WEB_ORIGIN`                               | Allowed CORS origin        | `http://localhost:3000`                                  |
| `INTELLIGENCE_URL`                         | Python service URL         | `http://localhost:8000`                                  |
| `JWT_ACCESS_SECRET` / `JWT_REFRESH_SECRET` | Token signing (≥ 32 chars) | dev placeholders. **Change in production**               |

Web: `NEXT_PUBLIC_API_URL` (default `http://localhost:4000`).
Intelligence: `INTEL_ENVIRONMENT`, `INTEL_MODEL_DIR`, `INTEL_SERVICE_TOKEN`.

## 13. Running on Windows with limited disk space

This project lives on **D:**, but WSL and Docker store their data on **C:** by default. With
little free space on C:, use this setup, which keeps almost everything on D:.

### Recommended: Docker Engine inside WSL (no Docker Desktop)

Docker Desktop needs several GB on C:. Docker Engine installed directly inside your Ubuntu
distro is much lighter, and its images are stored inside the distro's virtual disk, which you can
move to D:.

**Step 1: Move the Ubuntu distro to D:** (PowerShell)

```powershell
wsl --shutdown
New-Item -ItemType Directory -Force D:\WSL | Out-Null
wsl --manage Ubuntu --move D:\WSL\Ubuntu
wsl --manage Ubuntu --set-sparse true     # lets the virtual disk shrink when space is freed
```

_On older WSL versions without `--move`, use
`wsl --export Ubuntu D:\WSL\ubuntu.tar`, then `wsl --unregister Ubuntu`, then
`wsl --import Ubuntu D:\WSL\Ubuntu D:\WSL\ubuntu.tar`. **`--unregister` deletes the original, so
make sure the export finished first.**_

**Step 2: Install Docker Engine inside Ubuntu** (in the Ubuntu terminal)

```bash
# systemd is required (enabled by default on recent Ubuntu WSL images)
grep -q "systemd=true" /etc/wsl.conf || printf "[boot]\nsystemd=true\n" | sudo tee -a /etc/wsl.conf

curl -fsSL https://get.docker.com | sudo sh
sudo usermod -aG docker $USER
```

Then run `wsl --shutdown` in PowerShell and reopen Ubuntu. Check with `docker run --rm hello-world`.

**Step 3: Start the infrastructure from Windows**

```powershell
pnpm infra:wsl:up     # runs `docker compose` inside WSL against this folder
pnpm infra:wsl:ps
```

WSL2 forwards ports to Windows, so the apps reach Postgres at `localhost:5432` as usual.

### Move tool caches to D:

```powershell
setx UV_CACHE_DIR D:\.cache\uv
npm config set cache D:\.cache\npm
```

The pnpm store is already on D: (`D:\.pnpm-store`) because the project is on D:.

### Alternative: Docker Desktop

Install it to D: with `"Docker Desktop Installer.exe" install --installation-dir=D:\Docker`, then set
**Settings → Resources → Advanced → Disk image location** to a D: folder. Use `pnpm infra:up`.

### Approximate disk budget

| Item                                          | Size            |
| --------------------------------------------- | --------------- |
| `node_modules`                                | ~0.9 GB         |
| pnpm store (`D:\.pnpm-store`)                 | ~0.5–1 GB       |
| Python `.venv` (now) → with ML libraries      | ~0.1 GB → ~1 GB |
| Docker Engine + Postgres/Redis/Mailpit images | ~1–1.5 GB       |
| Database data (demo)                          | < 0.5 GB        |

### Reclaiming space

```bash
docker system prune -a          # in WSL: removes unused images and containers
pnpm store prune                # removes unreferenced packages from the pnpm store
uv cache clean
```

## 14. Scripts reference

Run from the repository root.

| Script                                                  | What it does                                           |
| ------------------------------------------------------- | ------------------------------------------------------ |
| `pnpm dev`                                              | Runs web, API and intelligence service with hot reload |
| `pnpm build`                                            | Builds all packages (Turborepo, cached)                |
| `pnpm test`                                             | Runs every test suite                                  |
| `pnpm typecheck`                                        | TypeScript and mypy checks                             |
| `pnpm lint`                                             | Lint checks (TypeScript, Ruff)                         |
| `pnpm format` / `pnpm format:check`                     | Prettier write / check                                 |
| `pnpm db:deploy`                                        | Applies Prisma migrations                              |
| `pnpm db:migrate`                                       | Creates a new migration from schema changes (dev)      |
| `pnpm infra:wsl:up` / `infra:wsl:down` / `infra:wsl:ps` | Infrastructure via Docker in WSL                       |
| `pnpm infra:up` / `infra:down` / `infra:ps`             | Infrastructure via Docker Desktop                      |
| `pnpm --filter @finsight/api prisma:studio`             | Opens Prisma Studio to browse data                     |

## 15. Testing and quality

| Layer                | Tool                                    | Covers today                                                                       |
| -------------------- | --------------------------------------- | ---------------------------------------------------------------------------------- |
| Shared               | Vitest                                  | `Money`: float safety, rounding, allocation, currency checks, formatting (8 tests) |
| API unit / HTTP      | Jest + Supertest                        | Health endpoints, including the database-down case (3 tests)                       |
| Database rules       | Jest + **PGlite** (in-process Postgres) | All 9 ledger rules against the real migrations, plus the trial balance (17 tests)  |
| Intelligence         | Pytest                                  | Health and engine registry (2 tests)                                               |
| Ledger properties 🗓️ | fast-check                              | Any posting sequence keeps the trial balance at 0                                  |
| Tenant / RBAC 🗓️     | Jest                                    | Every endpoint denies cross-tenant and wrong-role access                           |
| Models 🗓️            | Pytest + notebooks                      | Backtests and metrics compared with baselines                                      |
| End-to-end 🗓️        | Playwright                              | Sign up → invoice → payment → dashboard                                            |

The database tests need **no Docker**. PGlite runs Postgres as WebAssembly inside the test process.

## 16. Continuous integration

`.github/workflows/ci.yml` runs on every push and pull request:

| Job                             | Steps                                                                                |
| ------------------------------- | ------------------------------------------------------------------------------------ |
| **TypeScript**                  | install → `prisma validate` → Prettier check → build, typecheck and test (Turborepo) |
| **Migrations on real Postgres** | Postgres 17 service → `prisma migrate deploy` → drift check (schema vs. migrations)  |
| **Python**                      | `uv sync --locked` → Ruff lint and format check → mypy strict → Pytest               |

## 17. API conventions

| Convention  | Rule                                                                                                 |
| ----------- | ---------------------------------------------------------------------------------------------------- |
| Base path   | `/api/v1/...`; health checks at `/health/live` and `/health/ready` ✅                                |
| Docs        | OpenAPI at `/docs` ✅                                                                                |
| Money       | `{ "amount": "1250.00", "currency": "LKR" }`. Amounts are always strings                             |
| Dates       | Accounting dates as `YYYY-MM-DD`; timestamps as ISO 8601 UTC                                         |
| Tenant      | Business-scoped routes: `/api/v1/businesses/:businessId/...`; membership checked on every request 🗓️ |
| Idempotency | `Idempotency-Key` header on payment and posting endpoints 🗓️                                         |
| Errors      | `{ "error": { "code", "message", "details" } }`; database `LG00x` codes mapped to HTTP 409 or 422 🗓️ |
| Pagination  | Cursor-based: `?cursor=&limit=` 🗓️                                                                   |
| Validation  | Zod schemas from `@finsight/shared`, used by both web forms and API 🗓️                               |

## 18. Roadmap

12 weeks; each phase ends with something you can demo. Details are in
[docs/IMPLEMENTATION_PLAN.md](docs/IMPLEMENTATION_PLAN.md).

- [x] **Phase 0: Foundation** (week 1)
  - [x] Monorepo (pnpm, Turborepo, uv), CI, dev infrastructure
  - [x] API, web and intelligence skeletons with health checks
  - [x] Ledger schema and database integrity rules, proven by tests
  - [x] `Money` type and shared schemas, ADRs
- [ ] **Phase 1: Ledger core** (weeks 2–3)
  - [ ] Authentication (argon2, rotating refresh sessions)
  - [ ] Businesses, members, roles and RBAC guards
  - [ ] Chart-of-accounts templates (general, retail, services)
  - [ ] PostingService, reversals, trial balance, audit log writer
  - [ ] Synthetic data generator v1
- [ ] **Phase 2: Money in and out** (weeks 4–5): customers, suppliers, tax codes, invoices + PDF, bills, idempotent payments, AR/AP aging
- [ ] **Phase 3: Reports and dashboard** (week 6): P&L, balance sheet, cash flow statement, KPIs, charts
- [ ] **Phase 4: Data ingestion** (week 7): bank CSV import, duplicate detection, rule-based classification, receipts, recurring templates
- [ ] **Phase 5: Intelligence v1** (weeks 8–9): BullMQ jobs, hybrid forecast + backtest, anomalies, ML classifier, health score
- [ ] **Phase 6: Simulator and v2 models** (week 10): scenarios; SARIMA/XGBoost and Isolation Forest compared against v1
- [ ] **Phase 7: Hardening** (week 11): tenant/RBAC tests that try to break access, rate limiting, report emails, Playwright end-to-end
- [ ] **Phase 8: Ship** (week 12): production Docker images, deployment, demo login, screenshots, video

**Cut first if behind:** Postgres RLS, LLM summaries, v2 models, email reminders.
**Never cut:** ledger integrity, tenant isolation, tests.

## 19. Architecture decision records

| ADR                                                     | Decision                                                                          |
| ------------------------------------------------------- | --------------------------------------------------------------------------------- |
| [0001](docs/adr/0001-architecture.md)                   | Modular monolith + separate intelligence service; pnpm/Turborepo monorepo         |
| [0002](docs/adr/0002-double-entry-ledger.md)            | Double-entry ledger as the single source of truth; rules enforced by the database |
| [0003](docs/adr/0003-stateless-intelligence-service.md) | Stateless intelligence service with no database access                            |

## 20. Contributing conventions

- **Commits:** [Conventional Commits](https://www.conventionalcommits.org/) (`feat:`, `fix:`, `chore:`, `docs:`, `test:`, `refactor:`)
- **Branches:** `feat/<topic>`, `fix/<topic>`; small pull requests with green CI
- **Money:** never use `number` for amounts. Use `Money` and decimal strings
- **Ledger:** never write to `journal_*` tables outside `PostingService`
- **Migrations:** schema changes go through `pnpm db:migrate`; hand-written SQL goes in its own migration with comments
- **Decisions:** significant architectural choices get a new ADR in `docs/adr/`

## 21. License

[MIT](LICENSE) © 2026 Thilina Samarasinghe
