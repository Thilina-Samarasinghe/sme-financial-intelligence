<div align="center">

# FinSight SME

**AI-powered financial intelligence for small and medium-sized businesses**

Cash flow forecasting · Invoicing · Expense analytics · Financial health scoring · Scenario simulation

_Built on a double-entry ledger where the database itself enforces accounting integrity._

</div>

> **Project status:** Phase 4 (data ingestion) is complete. Bank statement CSV import works with
> automatic column detection, three kinds of duplicate detection, rule/history/keyword
> classification, invoice and bill matching, and one-pass review in the web app. Recurring
> templates and receipt attachments are in too. Phase 5 (intelligence v1: forecasting,
> anomalies, ML classification, health score) is next.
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

### 01 · Financial Overview ✅

- ✅ Dashboard for any month: revenue, expenses, net profit, gross and net margin, each compared with the previous month
- ✅ Position as of month end: cash and bank, receivables (and overdue), payables (and due in 30 days), DSO, cash runway
- ✅ 12-month charts (revenue vs expenses, month-end cash), largest expenses, overdue invoices, bills due
- ✅ Profit and loss for any period, with comparison to the previous period of equal length
- ✅ Balance sheet as of any date (current and non-current; prior-year and current-year earnings)
- ✅ Direct-method cash flow statement (operating / investing / financing), reconciled to cash and bank
- 🗓️ Year-over-year views, DPO, PDF/Excel export of statements

### 02 · Invoicing and Payments ✅

- ✅ Create, edit, issue and void invoices, with line items and per-line VAT
- ✅ Gap-free invoice numbers (`INV-000001`), assigned on issue
- ✅ Status tracking: draft, issued, partially paid, paid, overdue (derived), void
- ✅ Partial payments; one payment can settle several invoices
- ✅ PDF invoices, titled "TAX INVOICE" with the VAT number when the business is VAT-registered
- ✅ Idempotent invoice creation, issuing and payment recording (safe to retry)
- ✅ Web pages for invoices: list with status filters, new invoice (inline customer, VAT preview with the API's maths), issue, record payment, PDF, void
- ✅ Monthly report email to owners and accountants (opt-out per member, sample on demand)
- 🗓️ Payment reminders to customers · overpayments and credit notes (later)

### 03 · Income and Expense Management ✅

- ✅ Expenses from tax-inclusive receipts (VAT backed out automatically), paid from cash or bank
- ✅ Supplier bills with approval, duplicate-reference detection and partial payments
- ✅ **Bank statement CSV import:**
  - Detects the layout of typical Sri Lankan bank exports: title lines, Withdrawals/Deposits, DR/CR, DD/MM dates.
  - Detects duplicates against the same file, earlier imports and the ledger.
  - Suggests categories from your rules, your history, Sri Lankan keywords and open invoices or bills.
  - One review pass, then commit.
- ✅ **Rules that learn:** "Remember" turns a correction into a rule and applies it to the rest of the file
- ✅ **Recurring templates** (rent, subscriptions, payroll with EPF/ETF): idempotent posting, plus upcoming cash impact
- ✅ **Receipt attachments** (PDF, PNG, JPEG, WebP; type checked from file content) on expenses, bills, invoices and journal entries
- ✅ Filtering by date, account, supplier and status

### 04 · Accounts Receivable and Payable ✅

- ✅ AR and AP aging as of any date: current, 1–30, 31–60, 61–90 and 90+ days, per customer or supplier and per document
- ✅ Every aging report is **reconciled against the AR/AP ledger accounts**
- ✅ Customer and supplier payment history on every invoice and bill
- 🗓️ Calendar of upcoming payment obligations (Phase 3 dashboard)

### 05 · Cash Flow Intelligence ✅

- ✅ Historical cash flow statement
- ✅ 30, 60 and 90-day forecasts with an 80% range (P10–P90), calibrated on the model's own backtest errors
- ✅ Cash shortage alerts against a minimum-cash threshold you choose
- ✅ Expected collections, shifted by each customer's actual payment delay
- ✅ Open bills and recurring outflows in the forecast; "How this forecast was made" explains the model and its past accuracy
- ✅ A note when the books look out of date (no cash movement for a week or more)

### 06 · AI Financial Intelligence ✅

- ✅ Bank-line classification that learns from your posted lines (TF-IDF + logistic regression, per business)
- ✅ Alert inbox: unusual payments, duplicates, large one-offs, sales drops (Sri Lankan holidays excluded), each with a plain-language reason
- ✅ Nightly refresh of forecast, anomaly scan and health score (Postgres job queue)
- Revenue and expense trend analysis
- Actionable recommendations

### 07 · Financial Health Assessment ✅

- ✅ Liquidity, profitability, leverage, cash generation and collection indicators
- ✅ One 0–100 health score from a **transparent, documented formula** ([docs/health-score.md](docs/health-score.md))
- ✅ Each component's value, sub-score, weight and explanation

### 08 · Financial Scenario Simulator ✅

- ✅ What-if analysis: sales change, new hires (with EPF 12% + ETF 3%), monthly costs, one-off purchases or loans, customers paying later
- ✅ Scenario cash balance compared with the baseline forecast, with its 80% range and shortfall alerts
- ✅ Every rupee of difference itemised per change
- ✅ Saved scenarios, re-run against the latest data

### Platform features

| Feature                                                                                 | Status |
| --------------------------------------------------------------------------------------- | ------ |
| Double-entry ledger with integrity enforced by the database                             | ✅     |
| `PostingService`: validated, atomic posting; reversals; trial balance                   | ✅     |
| Exact decimal `Money` type (no floating point)                                          | ✅     |
| Authentication: argon2id, short-lived JWT, rotating refresh cookie with reuse detection | ✅     |
| Multi-tenant RBAC: OWNER / ACCOUNTANT / STAFF / VIEWER, guard that fails closed         | ✅     |
| Business onboarding with a Sri Lankan chart of accounts per business type               | ✅     |
| Member management (add, change role, remove, last-owner protection)                     | ✅     |
| Append-only audit log, written in the same transaction as each change                   | ✅     |
| `Idempotency-Key` support on posting endpoints                                          | ✅     |
| Rate limiting (global and stricter on auth)                                             | ✅     |
| Synthetic demo data generator (café and retail profiles, labelled anomalies)            | ✅     |
| Health and readiness endpoints · OpenAPI / Swagger (request bodies generated from Zod)  | ✅     |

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
      Q[Job worker · Postgres queue<br/>forecasts · scans · health · recurring]
    end

    subgraph Data
      P[(PostgreSQL 17<br/>ledger · source of truth)]
    end

    subgraph Intelligence["services/intelligence"]
      I[FastAPI<br/>forecasting · anomalies<br/>classification · health · scenarios]
    end

    W -- REST / JSON --> A
    A --> P
    Q --> P
    Q -- aggregated tenant data --> I
    I -- predictions --> Q
    Q -- stores results --> P
    A -. email .-> M[Mailpit / SMTP]
```

### How an intelligence job runs ✅

```mermaid
sequenceDiagram
    participant S as Scheduler / user action
    participant Q as Job worker (API, Postgres queue)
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

| Layer          | Technology                                                           | Version          |
| -------------- | -------------------------------------------------------------------- | ---------------- |
| Frontend       | Next.js (App Router), React, TypeScript                              | 15.5, 19.1, 5.9  |
| UI             | Tailwind CSS · shadcn/ui 🗓️ · Recharts 🗓️                            | 4.3              |
| Core backend   | NestJS, Prisma ORM                                                   | 11, 6.19         |
| Database       | PostgreSQL (PGlite in tests and as a no-Docker fallback)             | 17 / 18          |
| Auth           | `@nestjs/jwt`, `@node-rs/argon2`, `@nestjs/throttler`                | —                |
| Jobs           | Postgres job queue (`FOR UPDATE SKIP LOCKED`, ADR 0008)              | —                |
| Intelligence   | Python, FastAPI, Pydantic                                            | 3.12             |
| Data and ML    | NumPy, scikit-learn, statsmodels                                     | —                |
| Shared code    | `@finsight/shared`: `Money` on decimal.js, Zod 4 schemas             | —                |
| Monorepo       | pnpm workspaces, Turborepo, uv (Python)                              | pnpm 10, turbo 2 |
| Testing        | Vitest, Jest + Supertest, PGlite, fast-check, Pytest · Playwright 🗓️ | —                |
| Quality        | TypeScript strict, Prettier, Ruff, mypy (strict)                     | —                |
| Infrastructure | Docker Compose, GitHub Actions                                       | —                |

## 6. Financial engineering

These are the rules that make FinSight trustworthy. They matter more than any AI feature.

### 6.1 Double-entry posting

Every business event becomes a **balanced journal entry**, created through a single
`PostingService` ✅ (`apps/api/src/ledger/posting.service.ts`). Reports are queries over
`journal_lines`; no other table stores balances.

Before writing anything, `PostingService` validates the entry and returns a clear `422` if any
check fails:

| Check                                                   | Error code                                               |
| ------------------------------------------------------- | -------------------------------------------------------- |
| Total debits = total credits > 0                        | `UNBALANCED_ENTRY`                                       |
| Amounts at most at the currency's minor units           | `INVALID_PRECISION`                                      |
| Entry currency = business base currency                 | `CURRENCY_MISMATCH`                                      |
| Every account exists **in this business**               | `INVALID_ACCOUNT`                                        |
| Every account is active                                 | `INACTIVE_ACCOUNT`                                       |
| Reversal: posted, not already reversed, date ≥ original | `ENTRY_NOT_POSTED` / `ALREADY_REVERSED` / `INVALID_DATE` |

It then writes the entry, its lines, the post and an audit record in **one transaction**. The
database re-checks every rule (6.2). A bug in the service can therefore cause an error, but never
a corrupt ledger. Other modules (invoices, payments) will call `post(actor, input, tx)` inside
their own transactions.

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

### 6.4 Idempotency ✅

Posting and reversal endpoints accept an `Idempotency-Key` header (8–255 printable characters).
Payments will use it too in Phase 2.

| Situation                              | Result                                                             |
| -------------------------------------- | ------------------------------------------------------------------ |
| First request                          | Claims the key, runs, stores status and body in `idempotency_keys` |
| Retry with the same key and body       | Stored response replayed, header `Idempotent-Replayed: true`       |
| Same key, different body               | `422 IDEMPOTENCY_KEY_REUSED`                                       |
| Retry while the first is still running | `409 IDEMPOTENCY_IN_PROGRESS`                                      |
| First request failed                   | Claim released, so a corrected retry can succeed                   |

Bodies are compared by a SHA-256 of method, path and key-sorted JSON.

### 6.5 Audit trail ✅

Every change writes an `audit_logs` row (actor, action, entity, before/after JSON, IP) **in the
same transaction** as the change, so the log can never disagree with the data. The table is
append-only (trigger `LG006`).

Actions recorded so far: `user.registered`, `session.reuse_detected`, `business.created`,
`business.updated`, `member.added`, `member.role_changed`, `member.removed`, `account.created`,
`account.updated`, `journal_entry.posted`, `journal_entry.reversed`.

### 6.6 Chart of accounts ✅

New businesses get a Sri Lankan chart of accounts (`apps/api/src/accounts/chart-templates.ts`),
numbered by type: `1xxx` assets, `2xxx` liabilities, `3xxx` equity, `4xxx` revenue, `5xxx` cost
of sales, `6xxx` operating expenses.

- **Base (all businesses, 44 accounts; 47–49 with type extras):** Cash, Bank, Accounts Receivable/Payable, Inventory,
  Input VAT, VAT Payable, SSCL Payable, EPF/ETF Payable, APIT Payable, Owner's Capital, Retained
  Earnings, Opening Balance Equity, Sales, Cost of Goods Sold, salaries, EPF employer 12%, ETF 3%,
  rent, CEB electricity, water, telephone, transport, and more.
- **Extras by type:**

  | Type         | Extra accounts                                                                            |
  | ------------ | ----------------------------------------------------------------------------------------- |
  | RETAIL       | Packaging, card fees, shrinkage                                                           |
  | RESTAURANT   | Food and beverage cost, cooking gas, kitchen supplies, card fees, delivery-app commission |
  | SERVICES     | Unbilled WIP, customer advances, software subscriptions, subcontractors                   |
  | DISTRIBUTION | Goods in transit, freight, vehicle maintenance, warehouse                                 |

- **System accounts** (Cash, Bank, AR, AP, VAT, Sales, COGS, equity) are used by posting rules
  and cannot be deactivated (`SYSTEM_ACCOUNT`).
- An account's code and type cannot be changed after creation. Parent accounts must be the same
  type, and the hierarchy cannot contain a cycle.
- Tax **rates** are deliberately not stored here. They become configurable `tax_codes` in Phase 2.

### 6.7 Invoices, bills, payments and expenses ✅

Documents are a validated way to write to the ledger. They are never a second set of balances
([ADR 0005](docs/adr/0005-documents-on-the-ledger.md)).

```mermaid
stateDiagram-v2
    [*] --> DRAFT: create (editable, deletable)
    DRAFT --> ISSUED: issue → number + Dr AR / Cr Sales, Cr VAT
    ISSUED --> PARTIALLY_PAID: payment
    PARTIALLY_PAID --> PAID: payment
    PARTIALLY_PAID --> ISSUED: payment voided
    PAID --> PARTIALLY_PAID: payment voided
    ISSUED --> VOID: void → reversal entry
    VOID --> [*]
```

Bills follow the same flow, with `APPROVED` in place of `ISSUED`.

| Rule                                                                               | Where it is enforced                                    |
| ---------------------------------------------------------------------------------- | ------------------------------------------------------- |
| Line amounts: subtotal = round(qty × price), tax = round(subtotal × rate) per line | `@finsight/shared` (same maths in the API and the UI)   |
| Tax rate copied onto each line, so later rate changes never alter old documents    | Schema (`tax_rate` on every line)                       |
| Issued and approved documents and their lines cannot change; `VOID` is terminal    | Trigger `LG008`                                         |
| Payments, expenses and allocations are append-only (voiding is the only change)    | Trigger `LG008`                                         |
| `amount_paid` = sum of allocations from non-void payments                          | Deferred trigger `LG009`, checked at commit             |
| Status matches amounts (`PAID` ⇔ paid = total, …) and drafts have no number        | `CHECK` constraints                                     |
| A payment is fully allocated and never exceeds a document's balance                | API, with the documents locked `FOR UPDATE`             |
| One supplier reference per supplier (duplicate bills)                              | Unique index → `409 DUPLICATE_BILL`                     |
| Invoice numbers are gap-free                                                       | Sequence row incremented inside the issuing transaction |

**Out of scope for now:** overpayments and unapplied credit, credit notes, partial voids and
multi-currency documents.

### 6.8 Bank statement import ✅

```mermaid
flowchart LR
    U[CSV upload] --> D{Layout detected?}
    D -- no --> M[Mapping editor] --> S
    D -- yes --> S[Staged rows]
    S --> F[Duplicate checks:<br/>same file · earlier import · ledger ±3 days]
    F --> C[Suggestions:<br/>rule · invoice/bill · history · keyword]
    C --> R[Review: confident rows pre-filled,<br/>'Remember' fixes a payee once]
    R --> P[Commit: each row posts as an expense,<br/>a payment or a journal entry, atomically]
```

| Duplicate kind                                                        | Detection                                                      | Result                                               |
| --------------------------------------------------------------------- | -------------------------------------------------------------- | ---------------------------------------------------- |
| Same file uploaded again                                              | SHA-256 per bank account                                       | `409 DUPLICATE_IMPORT`                               |
| Row already in an earlier statement                                   | Fingerprint (date, amount, normalised description)             | `DUPLICATE`                                          |
| Row already recorded in the ledger (for example rent entered by hand) | Same amount on this account within ±3 days, not from an import | `DUPLICATE`, linked to the entry                     |
| Same row twice in one file                                            | Repeated fingerprint                                           | Held as `PENDING` with a warning (it may be genuine) |

Rows are never posted straight to AR or AP. Customer receipts and supplier payments are matched
to an invoice or bill, so the aging reports stay reconciled. Full design:
[ADR 0007](docs/adr/0007-bank-import-and-classification.md).

**Try it:**

1. Run `uv run datasets/synthetic/generate.py --profile cafe --bank-statement 3`.
2. Create a business.
3. Go to **Bank imports** and upload `datasets/synthetic/out/cafe-bank-statement.csv`.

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

| Table                                          | Purpose                                                                                                        |
| ---------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| `users`                                        | User accounts (email, argon2 password hash)                                                                    |
| `sessions`                                     | Refresh-token sessions (hashed token, expiry, revocation)                                                      |
| `businesses`                                   | Tenant: business profile, base currency, fiscal year, timezone, VAT number                                     |
| `business_members`                             | User ↔ business link with a role (OWNER, ACCOUNTANT, STAFF, VIEWER)                                            |
| `accounts`                                     | Chart of accounts (hierarchical)                                                                               |
| `journal_entries`                              | Accounting transactions (header)                                                                               |
| `journal_lines`                                | Debit and credit lines                                                                                         |
| `audit_logs`                                   | Append-only activity history                                                                                   |
| `idempotency_keys`                             | Safe retries for mutating requests                                                                             |
| `customers`, `suppliers`                       | Counterparties with payment terms; names unique per business                                                   |
| `tax_codes`                                    | Configurable rates (VAT 18%, zero-rated, …) with output and input tax accounts                                 |
| `document_sequences`                           | Gap-free document numbering per business                                                                       |
| `invoices`, `invoice_lines`                    | Sales invoices; lines copy the tax rate they were written with                                                 |
| `bills`, `bill_lines`                          | Supplier bills (accounts payable)                                                                              |
| `payments`, `payment_allocations`              | Money received or paid, allocated across invoices or bills                                                     |
| `expenses`                                     | Costs paid on the spot (cash or bank)                                                                          |
| `bank_imports`, `bank_import_rows`             | Staged statements: original CSV, mapping, rows with suggestion, decision, duplicate flags and what they posted |
| `classification_rules`                         | Business rules: pattern, match type, direction → account (and tax code)                                        |
| `recurring_templates`, `recurring_occurrences` | Repeating expenses/journals; one occurrence row per posted due date (unique)                                   |
| `attachments`                                  | Receipt metadata (sniffed type, SHA-256, random storage key)                                                   |

### 7.2 Planned tables 🗓️

| Table                     | Phase | Purpose                                       |
| ------------------------- | ----- | --------------------------------------------- |
| `budgets`                 | 5     | Budget limits per category                    |
| `classification_feedback` | 5     | User corrections used to train the classifier |
| `financial_forecasts`     | 5     | Stored forecast results and metrics           |
| `anomaly_events`          | 5     | Flagged transactions and their review status  |
| `scenarios`               | 6     | Saved what-if scenarios                       |

## 8. Intelligence engines

All engines live in `services/intelligence/app/<engine>/`. Each starts with a simple,
explainable **baseline** (v1), and an ML version (v2) is adopted **only if it measurably beats the baseline**.

### 8.1 Cash flow forecasting

|                   |                                                                                                                                                                                                                                                                                     |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Inputs**        | Daily historical cash flows, open AR invoices (due dates), open AP bills, recurring templates, each customer's payment-delay history                                                                                                                                                |
| **v1: hybrid** ✅ | **Known flows:** AR due dates shifted by each customer's median delay, AP, recurring items. **Unscheduled flows:** naive mean, same-weekday average or damped Holt-Winters, picked by backtest; 80% range calibrated on backtest errors                                             |
| **v2** ✅         | SARIMA (1,0,1)(1,0,1)₇ and calendar gradient boosting (paydays, month ends, Sri Lankan holidays) join the candidate pool: −51% / −46% error vs naive, against −21% for the best v1 model. XGBoost replaced by scikit-learn HistGradientBoosting (same family, no 200 MB dependency) |
| **Output**        | Daily projected balance for 30/60/90 days, P10–P90 band, shortage alerts                                                                                                                                                                                                            |
| **Evaluation**    | Rolling-origin backtest; MAE, RMSE and MAPE compared with a naive forecast                                                                                                                                                                                                          |

### 8.2 Anomaly detection

|                |                                                                                                                                         |
| -------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| **v1** ✅      | Robust z-score per category (median and MAD), duplicate payments, large one-offs, sales drops (holidays excluded)                       |
| **v2** ❌      | Isolation Forest evaluated and **not adopted**: 57.5% recall / 29.9% precision vs 92.5% / 48.1% for the v1 rules at the same flag count |
| **Output**     | Flag + **reason code**, e.g. _"3.8× your usual Electricity payment"_                                                                    |
| **Evaluation** | Precision and recall on anomalies planted in the synthetic dataset                                                                      |

An anomaly means **"please review"**. It is never presented as fraud.

### 8.3 Transaction classification

|                |                                                                                                      |
| -------------- | ---------------------------------------------------------------------------------------------------- |
| **v1** ✅      | Merchant and keyword rules (`Dialog` → Utilities, `Keells` → Inventory, `Uber` → Transport)          |
| **ML** ✅      | TF-IDF char 3–5-grams + logistic regression on each business's posted lines (≥ 20); used at p ≥ 0.60 |
| **Behaviour**  | Low-confidence predictions go to a review queue; each correction becomes training data               |
| **Evaluation** | Macro-F1 on a held-out labelled set                                                                  |

### 8.4 Financial health score

A transparent, documented formula. **Not** an opaque ML score. ✅

| Metric                    | Measures              | Weight |
| ------------------------- | --------------------- | ------ |
| Current ratio             | Short-term liquidity  | 25%    |
| Net profit margin         | Profitability         | 25%    |
| Operating cash flow trend | Cash generation       | 20%    |
| Receivable days (DSO)     | Collection efficiency | 15%    |
| Debt-to-equity            | Leverage              | 15%    |

Each metric is mapped to a 0–100 sub-score with documented piecewise bands. The UI shows each
metric's contribution. Bands and edge cases: [docs/health-score.md](docs/health-score.md).

### 8.7 Evaluation ✅

`services/intelligence/evaluation/run_evaluation.py` replays the generator offline (2 profiles × 3 seeds) and writes [docs/evaluation/README.md](docs/evaluation/README.md):

| Engine           | Result (synthetic data)                                                                          |
| ---------------- | ------------------------------------------------------------------------------------------------ |
| Forecast         | Chosen model has 20.7% lower error than naive; the 80% range holds 79% of the time out-of-sample |
| Collection dates | 6.6 days average error vs 22.0 days using the due date                                           |
| Anomalies        | Recall 93.8%, precision 59.4% on 64 planted anomalies                                            |
| Classifier       | 100% accuracy on held-out noisy narrations (templated data); 85% after only 20 labelled lines    |

### 8.5 Scenario simulator

✅ **Delta method** ([ADR 0009](docs/adr/0009-scenarios-and-v2-models.md)): the baseline forecast is computed once; each
adjustment (_sales −20%_, _+1 employee at LKR 80,000 + EPF/ETF_, _LKR 500,000 stock purchase_, _customers pay
30 days later_) becomes dated cash flows added to P10/P50/P90. The difference comes only from what was changed,
and each adjustment's total is listed. A stored forecast with the same input hash is reused as the baseline
(0.3 s instead of ~15 s). Deterministic and unit-tested with hand-computed answers.

### 8.6 Synthetic data ✅

[`datasets/synthetic/generate.py`](datasets/synthetic/generate.py) is a self-contained uv script.
It generates realistic history for demo businesses and **posts it through the API**, so every demo
number is real, balanced ledger data.

| Profile  | Business               | Character                                                          |
| -------- | ---------------------- | ------------------------------------------------------------------ |
| `cafe`   | Lanka Brew Cafe (Demo) | Restaurant; ~LKR 48k weekday sales, strong weekends, 33% food cost |
| `retail` | Kandy Mini Mart (Demo) | Retail; ~LKR 95k daily sales, 72% cost of goods                    |

**What it models:**

- Daily cash and card sales with noise and growth.
- Avurudu (busy before, near-closed on 13–15 April), Vesak week and the December season.
- Stock purchases, weekly cash deposits, rent, CEB electricity (higher in hot months), water and
  broadband.
- Payroll with **EPF 8% + 12% and ETF 3%**, remitted the following month, plus card fees,
  transport and ads.
- **B2B invoices** (generator v2) to four customers with different payment habits: `prompt`
  (around the due date), `late` (about +25 days), `very_late` (about +65 days) and `partial` (half
  early, the rest about 40 days late). Invoices that would be paid after the generated period
  stay open, so the aging reports always have something to show.
- **Credit purchases**: a monthly bill from the main supplier (30 or 45-day terms) replaces part
  of the on-the-spot stock buying.
- **VAT** for the VAT-registered retail profile: VAT is split out of shelf prices, charged on
  invoices and bills, and settled by a monthly VAT return entry on the 20th.

| Profile (24 months) | Entries | Invoices | Bills | Open AR   | Open AP   |
| ------------------- | ------- | -------- | ----- | --------- | --------- |
| `cafe`              | ~1,330  | ~160     | ~23   | ~LKR 0.8M | ~0        |
| `retail`            | ~1,370  | ~210     | ~23   | ~LKR 1.3M | ~LKR 1.1M |

**Planted anomalies**, labelled for evaluating the engines: `utility_spike` (3.8× the usual
electricity bill), `duplicate_payment` (rent paid twice), `large_one_off` (equipment repair) and
`sales_drop` (a power-cut day).

```powershell
uv run datasets/synthetic/generate.py --profile cafe          # 24 months, about 1,330 entries
uv run datasets/synthetic/generate.py --profile retail --months 18 --seed 7
uv run datasets/synthetic/generate.py --profile cafe --dry-run  # files only, no API calls
```

Outputs go to `datasets/synthetic/out/` (git-ignored):

- `<profile>-transactions.csv`: every posted line
- `<profile>-anomalies.csv`: ground-truth anomaly labels
- `<profile>-documents.csv`: every invoice and bill with its actual payment dates (ground truth
  for collection forecasting in Phase 5)

The script is **idempotent**: every entry, document and payment has a deterministic
`Idempotency-Key`, so a re-run never duplicates data. It refreshes expired tokens and honours
`429 Retry-After`.

Keys include a `GENERATOR_VERSION`. If a business was seeded by an older version or with other
options, the generator stops safely: it reverses its one probe entry, so balances don't change.
Seed a new business with `--business-name "..."` or reset the dev database.

Demo login: `demo@finsight.lk` / `demo-password-123`. Seeding goes faster if you raise
`RATE_LIMIT_PER_MINUTE` temporarily.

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
- `BusinessAccessGuard` handles every `/businesses/:businessId/...` route ✅
  ([ADR 0004](docs/adr/0004-authentication-and-tenancy.md)):
  - **Non-members get 404**, not 403, so business IDs cannot be probed.
  - It checks the route's `@RequirePermission(...)` against the role.
  - It **fails closed**: a business route without a declared permission is refused.
- Services take `businessId` only from the guard, never from the request body. ✅
- Stretch goal: Postgres row-level security (RLS) as a third layer. 🗓️

### Authentication ✅

| Aspect          | Implementation                                                                                                            |
| --------------- | ------------------------------------------------------------------------------------------------------------------------- |
| Passwords       | argon2id (OWASP parameters: 19 MiB, t=2, p=1); min 10 characters                                                          |
| Login           | Same error for wrong password and unknown email; dummy hash verify equalises timing                                       |
| Access token    | HS256 JWT, 15 min (`ACCESS_TOKEN_TTL_SECONDS`), `Authorization: Bearer`                                                   |
| Refresh token   | 256-bit random, `httpOnly` + `SameSite=Strict` cookie on `/api/v1/auth` (`Secure` in production); only its SHA-256 stored |
| Rotation        | Every refresh revokes the old token and issues a new one                                                                  |
| Reuse detection | Replaying a revoked token **revokes all of the user's sessions** and is audit-logged                                      |
| Rate limits     | 10/min on register and login, 30/min on refresh, `RATE_LIMIT_PER_MINUTE` globally                                         |

### Role permissions ✅

Defined once in [`packages/shared/src/permissions.ts`](packages/shared/src/permissions.ts) and used
by the API guard. The web UI will use the same map.

| Capability                               | Owner | Accountant | Staff |  Viewer   |
| ---------------------------------------- | :---: | :--------: | :---: | :-------: |
| View dashboards and reports              |  ✅   |     ✅     |  ✅   |    ✅     |
| Create invoices and expenses             |  ✅   |     ✅     |  ✅   |     —     |
| Post / reverse journal entries           |  ✅   |     ✅     |   —   |     —     |
| Manage chart of accounts and tax codes   |  ✅   |     ✅     |   —   |     —     |
| Record customer and supplier payments    |  ✅   |     ✅     |  ✅   |     —     |
| Void invoices, bills, payments, expenses |  ✅   |     ✅     |   —   |     —     |
| Run forecasts and scenarios              |  ✅   |     ✅     |   —   | ✅ (view) |
| Manage members and roles                 |  ✅   |     —      |   —   |     —     |
| Business settings                        |  ✅   |     —      |   —   |     —     |

### Other measures

`helmet` security headers ✅ · CORS limited to the web origin ✅ · fail-fast environment validation ✅ ·
secrets only in git-ignored `.env` files ✅ · audit logging ✅ · rate limiting ✅ ·
tests that try to break tenant isolation and RBAC ✅ · last-owner protection with row locking ✅

**Route-discovering security suite** ✅ ([ADR 0010](docs/adr/0010-hardening-email-and-e2e.md)):
`test/e2e/security.e2e.spec.ts` reads every route from the application itself, so a route added
later is covered without anyone writing a test for it:

- no business route lacks a permission, and only health and auth routes are public;
- every non-public route answers 401 without a token;
- an outsider gets 404 on every business route;
- every role gets 403 exactly where the permission table says so (over 200 checks).

It also covers forged and expired tokens (`alg=none`, wrong secret, swapped payload), IDs from
another business, mass assignment, self-promotion, security headers, CORS, error hygiene, and
OpenAPI coverage of every route. Rate limits are proven by tests: 10 logins a minute with
`Retry-After`, plus the global per-IP limit.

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
│   │   │   ├── main.ts                   # Bootstrap + Swagger
│   │   │   ├── bootstrap.ts              # helmet, cookies, CORS, /api/v1 prefix (shared with tests)
│   │   │   ├── app.module.ts             # Global guards: throttle → JWT → business access
│   │   │   ├── config/                   # Zod-validated environment (ENV provider)
│   │   │   ├── common/                   # AppError, error filter (SQLSTATE → HTTP), Zod pipe,
│   │   │   │                             # request context decorators, idempotency interceptor
│   │   │   ├── auth/                     # register/login/refresh/logout/me, argon2, JWT, sessions
│   │   │   ├── businesses/               # businesses, members, BusinessAccessGuard
│   │   │   ├── accounts/                 # chart of accounts + Sri Lankan templates
│   │   │   ├── ledger/                   # PostingService, reversals, queries, trial balance
│   │   │   ├── audit/                    # AuditService (transactional) + audit log API
│   │   │   ├── health/                   # /health/live, /health/ready
│   │   │   └── prisma/                   # PrismaService (global module)
│   │   ├── test/
│   │   │   ├── setup/                    # Starts PGlite over TCP + runs migrations
│   │   │   ├── helpers/                  # Test app factory, register/business helpers
│   │   │   ├── e2e/                      # auth, tenancy-rbac, ledger, ledger.property
│   │   │   └── ledger-integrity.spec.ts  # DB rules proven directly in SQL
│   │   └── .env.example
│   └── web/                              # Next.js frontend
│       ├── src/app/                      # App Router pages, layout, Tailwind theme
│       ├── src/lib/api.ts                # API client helpers
│       └── .env.example
├── packages/
│   └── shared/                           # Shared by web and API
│       └── src/
│           ├── money/money.ts            # Money value object (+ tests)
│           ├── permissions.ts            # Role → permission map (API guard + UI)
│           └── schemas/                  # Zod schemas: common, auth, business, ledger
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
│   ├── docker-compose.yml                # Postgres 17, Redis 7, Mailpit
│   └── postgres/create-dev-db.sql        # Role + database for a native Postgres install
├── datasets/synthetic/
│   ├── generate.py                       # Demo data generator (uv script)
│   └── out/                              # Generated CSVs (git-ignored)
├── docs/
│   ├── IMPLEMENTATION_PLAN.md
│   └── adr/                              # Architecture decision records
├── .github/workflows/ci.yml
├── package.json · pnpm-workspace.yaml · turbo.json · tsconfig.base.json
├── README.md
└── LICENSE
```

### Web app ✅

Next.js App Router (client-rendered pages behind sign-in) at http://localhost:3100.

| Page                                        | What it shows                                                                                                                                                                                                                                |
| ------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/login`                                    | Sign in or create an account; the session is restored silently from the refresh cookie on reload                                                                                                                                             |
| `/app`                                      | Your businesses; create a new one (type sets the chart of accounts)                                                                                                                                                                          |
| `/app/:id`                                  | Dashboard: month picker, KPI tiles with deltas, position tiles, revenue vs expenses, month-end cash, largest expenses, overdue invoices, bills due                                                                                           |
| `/app/:id/reports/profit-and-loss`          | Period presets (this or last month, last 3 or 12 months, this or last fiscal year) or a custom range, with an optional comparison                                                                                                            |
| `/app/:id/reports/balance-sheet`            | As-of date, with a "balanced" check                                                                                                                                                                                                          |
| `/app/:id/reports/cash-flow`                | Direct method, with a "reconciled" check                                                                                                                                                                                                     |
| `/app/:id/reports/receivables`, `/payables` | Aging by party with expandable documents and a ledger-reconciliation badge                                                                                                                                                                   |
| `/app/:id/imports`                          | Upload a CSV statement into a bank or cash account; list of past imports                                                                                                                                                                     |
| `/app/:id/imports/:importId`                | Review: tabs by status, suggestion and its source and confidence on each row, inline account picker with "Remember", bulk apply or skip, duplicate overrides, "Post N ready rows"; a column-mapping editor when the layout is not recognised |
| `/app/:id/recurring`                        | Templates (pause or resume), "Post everything due", next 90 days with cash impact and overdue flags, add a recurring expense                                                                                                                 |

**How the frontend is built:**

- **Auth:** the access token is held only in memory. Every request goes through `api()`, which
  refreshes once on a 401 and shares one refresh call across concurrent requests.
- **Charts (Recharts):** they follow the dataviz method.
  - The categorical colours are slots 1–2 of a validated palette, checked with the validator for
    colour-vision deficiency and contrast in light and dark mode.
  - Marks are thin: columns are at most 24px with rounded 4px tops, and lines are 2px.
  - The grid is a solid hairline, and each chart has one y-axis.
  - There's a legend whenever a chart has two or more series, a hover tooltip on every chart, and
    a **"View as table"** toggle on every chart.
- **Money in the UI** uses `Money` from `@finsight/shared` for any sum. Compact figures such as
  "LKR 3.9M" are for display only.
- **Data loading:** refetching keeps the previous render at reduced opacity, with no skeleton flash.

## 12. Getting started

### Prerequisites

| Tool       | Version                                                     | Check                            |
| ---------- | ----------------------------------------------------------- | -------------------------------- |
| Node.js    | 20.19+                                                      | `node -v`                        |
| pnpm       | 10.x                                                        | `pnpm -v` (or `corepack enable`) |
| Python     | 3.12                                                        | `python --version`               |
| uv         | latest                                                      | `uv --version`                   |
| PostgreSQL | 16+ — native install, Docker, **or** none (PGlite fallback) | see below                        |

> **On Windows with little free space on C:**, read [section 13](#13-running-on-windows-with-limited-disk-space) first.

### Choose a database

| Option                                              | When                                                                                 | Setup                                                                                                                                                                                                                                                      |
| --------------------------------------------------- | ------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **A. Native PostgreSQL** (recommended if installed) | PostgreSQL already runs on Windows (e.g. the `postgresql-x64-18` service, port 5432) | `"C:\Program Files\PostgreSQL\18\bin\psql.exe" -U postgres -h localhost -f infrastructure/postgres/create-dev-db.sql` (asks for your `postgres` password). Creates a separate `finsight` role and database, so it can share the server with other projects |
| **B. Docker**                                       | Docker Engine in WSL or Docker Desktop, enough disk space                            | `pnpm infra:wsl:up` or `pnpm infra:up`. Postgres is published on **5442** (and Redis on 6380), so it runs alongside a native Postgres. Use the Docker `DATABASE_URL` from `.env.example`                                                                   |
| **C. PGlite**                                       | No Postgres and no Docker                                                            | `pnpm --filter @finsight/api db:pglite` in its own terminal (port **5444**), then use the PGlite `DATABASE_URL` from `.env.example`                                                                                                                        |

Option A is the default `DATABASE_URL` in `apps/api/.env.example`.

### Ports

FinSight's ports were chosen to run **alongside other local projects**, avoiding the common
defaults 3000, 5433, 6379 and 8080. Check them any time with `pnpm ports:check`.

| Port               | Service                                        | Notes                                                             |
| ------------------ | ---------------------------------------------- | ----------------------------------------------------------------- |
| 3100               | Web (Next.js)                                  | `apps/web/package.json`                                           |
| 4000               | API (NestJS)                                   | `API_PORT`                                                        |
| 8000               | Intelligence (FastAPI)                         | `INTELLIGENCE_URL`                                                |
| 5432               | PostgreSQL, native                             | Shared server; FinSight uses its own `finsight` database and role |
| 5442               | PostgreSQL, Docker                             | Host port in `infrastructure/docker-compose.yml`                  |
| 5444               | PostgreSQL, PGlite fallback                    | `db:pglite` script                                                |
| 3200 / 4100 / 5446 | Playwright run only (web / API / in-memory DB) | `apps/e2e/playwright.config.ts`                                   |
| 6380               | Redis, Docker (optional)                       | Not used since ADR 0008                                           |
| 1025 / 8025        | Mailpit SMTP / UI                              | Docker                                                            |

To change a port, update it in the file listed and in `apps/api/.env` (`WEB_ORIGIN` must match
the web port, or the browser's CORS check fails).

### Setup

```powershell
# 1. Install dependencies
pnpm install
cd services/intelligence; uv sync; cd ../..

# 2. Environment files
copy apps\api\.env.example apps\api\.env
copy apps\web\.env.example apps\web\.env.local

# 3. Prepare the database (option A, B or C above), then apply migrations
pnpm db:deploy

# 4. Run everything (web, API and intelligence service, with hot reload)
pnpm dev

# 5. (Optional) Load two years of demo data
uv run datasets/synthetic/generate.py --profile cafe
uv run datasets/synthetic/generate.py --profile retail
```

Then sign in to Swagger at http://localhost:4000/docs: call `POST /api/v1/auth/login` with
`demo@finsight.lk` / `demo-password-123`, click **Authorize**, and paste the `accessToken`.

### Local URLs

| Service                   | URL                                                                                 |
| ------------------------- | ----------------------------------------------------------------------------------- |
| Web app                   | http://localhost:3100                                                               |
| API                       | http://localhost:4000                                                               |
| API docs (Swagger)        | http://localhost:4000/docs                                                          |
| API readiness             | http://localhost:4000/health/ready                                                  |
| Intelligence service docs | http://localhost:8000/docs                                                          |
| Mailpit (test inbox)      | http://localhost:8025                                                               |
| PostgreSQL                | `localhost:5432` native (or 5442 Docker, 5444 PGlite) · user/password/db `finsight` |
| Redis                     | `localhost:6380`                                                                    |

### Environment variables (`apps/api/.env`)

| Variable                     | Purpose                                                                | Default (dev)                                            |
| ---------------------------- | ---------------------------------------------------------------------- | -------------------------------------------------------- |
| `DATABASE_URL`               | Postgres connection                                                    | `postgresql://finsight:finsight@localhost:5432/finsight` |
| `API_PORT`                   | API port                                                               | `4000`                                                   |
| `WEB_ORIGIN`                 | Allowed CORS origin                                                    | `http://localhost:3100`                                  |
| `INTELLIGENCE_URL`           | Python service URL                                                     | `http://localhost:8000`                                  |
| `JWT_ACCESS_SECRET`          | Access token signing (≥ 32 chars)                                      | dev placeholder. **Change in production**                |
| `ACCESS_TOKEN_TTL_SECONDS`   | Access token lifetime                                                  | `900` (15 min)                                           |
| `REFRESH_TOKEN_TTL_DAYS`     | Refresh session lifetime                                               | `30`                                                     |
| `RATE_LIMIT_PER_MINUTE`      | Global per-IP request limit                                            | `300` (raise temporarily for bulk seeding)               |
| `STORAGE_DIR`                | Where uploaded receipts are stored                                     | `storage` (relative to `apps/api`, git-ignored)          |
| `SMTP_URL`                   | SMTP for outgoing email; unset = `.eml` files in `STORAGE_DIR/outbox`  | unset                                                    |
| `EMAIL_FROM`                 | Sender of report emails                                                | `FinSight SME <reports@finsight.local>`                  |
| `RATE_LIMIT_ENABLED`         | Per-IP rate limiting                                                   | `true`                                                   |
| `DOCS_ENABLED`               | Swagger UI at `/docs`, OpenAPI JSON at `/docs-json`                    | `true` (default `false` when `NODE_ENV=production`)      |
| `INTELLIGENCE_SERVICE_TOKEN` | Sent as `X-Service-Token`; set the same value as `INTEL_SERVICE_TOKEN` | unset in dev                                             |
| `JOBS_ENABLED`               | Run the job worker and nightly scheduler                               | `true` (off in tests)                                    |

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

WSL2 forwards ports to Windows, so the apps reach Docker Postgres at `localhost:5442` and Redis at
`localhost:6380`.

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

| Script                                                                    | What it does                                                |
| ------------------------------------------------------------------------- | ----------------------------------------------------------- |
| `pnpm dev`                                                                | Runs web, API and intelligence service with hot reload      |
| `pnpm build`                                                              | Builds all packages (Turborepo, cached)                     |
| `pnpm test`                                                               | Runs every test suite                                       |
| `pnpm typecheck`                                                          | TypeScript and mypy checks                                  |
| `pnpm lint`                                                               | Lint checks (TypeScript, Ruff)                              |
| `pnpm format` / `pnpm format:check`                                       | Prettier write / check                                      |
| `pnpm db:deploy`                                                          | Applies Prisma migrations                                   |
| `pnpm db:migrate`                                                         | Creates a new migration from schema changes (dev)           |
| `pnpm infra:wsl:up` / `infra:wsl:down` / `infra:wsl:ps`                   | Infrastructure via Docker in WSL                            |
| `pnpm infra:up` / `infra:down` / `infra:ps`                               | Infrastructure via Docker Desktop                           |
| `pnpm --filter @finsight/api prisma:studio`                               | Opens Prisma Studio to browse data                          |
| `pnpm --filter @finsight/api db:pglite`                                   | Runs a PGlite dev database on port 5444 (no Docker)         |
| `pnpm ports:check`                                                        | Shows whether FinSight's ports are free                     |
| `pnpm e2e`                                                                | Playwright golden path on a fresh in-memory stack           |
| `SHOTS=1 pnpm e2e`                                                        | Also captures screenshots of the invoice and settings pages |
| `uv run datasets/synthetic/generate.py --profile cafe`                    | Loads demo data through the API                             |
| `uv run datasets/synthetic/generate.py --profile cafe --bank-statement 3` | Writes a realistic 3-month bank CSV to try the importer     |

## 15. Testing and quality

**289 automated tests** today: 239 API, 23 shared, 25 intelligence and 2 Playwright browser tests, plus the offline evaluation report. The web app was also checked
visually with headless Chrome: every page in light and dark mode, plus phone width with no
horizontal overflow. The bank import was also run end to end through the UI: 162 generated rows,
91% classified automatically, and two "remember" decisions handled the rest.

| Layer                         | Tool               | Covers today                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| ----------------------------- | ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Shared                        | Vitest             | `Money`: float safety, rounding, allocation, currency checks, formatting; permission map; document maths, inclusive-tax split, aging buckets (18 tests)                                                                                                                                                                                                                                                                                                                                         |
| Import parsing (unit)         | Jest               | CSV quoting/BOM/delimiters, amount notations (DR/CR, brackets, LKR), date formats and DD/MM-vs-MM/DD inference, header detection below bank title lines, merchant keys, keyword word boundaries (21 tests)                                                                                                                                                                                                                                                                                      |
| Bank import e2e               | Jest + Supertest   | The done criterion on a 3-month Commercial Bank-style statement: layout detected, same file refused, hand-entered rent flagged, same-day repeat held for review, 10 keyword categories, invoice/bill matches, ≥85% auto-classified, one "remember" fixes a payee, commit posts 43 rows, **ledger bank balance = statement closing balance**, invoices/bill settled, posted rows immutable, the next statement learns (rule + history) and skips overlap, manual mapping, permissions (25 tests) |
| Recurring and attachments e2e | Jest + Supertest   | Idempotent monthly runs, 31st → 28 Feb, payroll journal cash impact, overdue upcoming, pause, append-only occurrences; receipt stored and served unchanged, type sniffing, path-traversal names, tenant isolation, viewer rights (9 tests)                                                                                                                                                                                                                                                      |
| Schedules (unit)              | Jest               | Monthly/quarterly/yearly/weekly/interval schedules, month-end clamping incl. leap years, end dates (5 tests)                                                                                                                                                                                                                                                                                                                                                                                    |
| Statements e2e                | Jest + Supertest   | A hand-computed business: P&L and comparison, balance sheet across the April fiscal-year boundary, account-by-account match with the trial balance, cash flow classification and reconciliation, transfers excluded, dashboard KPIs = statements = aging, 12-month trend totals = P&L (13 tests)                                                                                                                                                                                                |
| Documents e2e                 | Jest + Supertest   | Invoice draft → issue → partial and full payment → void; ledger lines for every document type; frozen documents (API and DB); concurrent payments never over-settle; idempotent payments; bills with input VAT and duplicate detection; expenses; AR/AP aging reconciled on many dates; STAFF/VIEWER permissions; one-page PDF (26 tests)                                                                                                                                                       |
| Database rules                | Jest + PGlite      | All 9 ledger rules in raw SQL against the real migrations, plus trial balance (17 tests)                                                                                                                                                                                                                                                                                                                                                                                                        |
| Auth e2e                      | Jest + Supertest   | Registration, cookie flags, argon2id storage, identical login errors, rotation, **reuse detection**, logout (10 tests)                                                                                                                                                                                                                                                                                                                                                                          |
| Tenancy and RBAC e2e          | Jest + Supertest   | Outsiders get 404 on all 18 business route groups; cross-tenant postings, invoices and payment allocations rejected; the role permissions table; last-owner protection (32 tests)                                                                                                                                                                                                                                                                                                               |
| Ledger e2e                    | Jest + Supertest   | VAT posting, 0.1 + 0.2, every validation error, trial balance and as-of date, reversals, DB blocks tampering, idempotency replay/reuse/release, pagination, audit completeness (19 tests)                                                                                                                                                                                                                                                                                                       |
| Ledger properties             | **fast-check**     | 20 random sequences of postings and reversals per run: trial balance always balances and matches an independent model to the cent                                                                                                                                                                                                                                                                                                                                                               |
| Templates and health          | Jest               | Chart-of-accounts invariants for every business type; health endpoints (18 tests)                                                                                                                                                                                                                                                                                                                                                                                                               |
| Intelligence e2e              | Jest + Supertest   | Forecast inputs built from the ledger without double counting, shortfall alert lifecycle, anomaly alerts deduplicated and dismissable, health metrics from statements, tenant isolation, job queue dedupe/retry/crash recovery (7 tests)                                                                                                                                                                                                                                                        |
| Security e2e                  | Jest + Supertest   | Routes **discovered from the app**: none open, 401 without a token everywhere, 404 for outsiders on every business route, 403 for every role lacking a permission (> 200 checks); forged/expired/`alg=none` tokens; cross-business IDs; mass assignment; self-promotion; headers, CORS, error hygiene; OpenAPI covers every route; login and global rate limits (18 tests)                                                                                                                      |
| Report emails e2e             | Jest + Supertest   | Numbers from the ledger, HTML escaping, owners/accountants only, opt-out, never twice per month, job-queue path, sample send (5 tests)                                                                                                                                                                                                                                                                                                                                                          |
| Scenarios e2e                 | Jest + Supertest   | Simulator input (baseline, a year of cash sales, validated adjustments), stored-baseline reuse by input hash, invalid adjustments, saved scenarios with audit trail, tenant isolation (5 tests)                                                                                                                                                                                                                                                                                                 |
| Intelligence                  | Pytest             | Models (v1 and v2), forecast bands and alerts, planted anomalies, holidays, classifier, health score maths, scenarios with hand-computed effects, Isolation Forest, service token (25 tests)                                                                                                                                                                                                                                                                                                    |
| Models 🗓️                     | Pytest + notebooks | Backtests and metrics compared with baselines                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| Browser end-to-end ✅         | Playwright         | Sign up → business → customer → VAT invoice → payment → dashboard and invoice list agree → reload keeps the session → sign out locks the app; outsider sees "Business not found" (2 tests, fresh in-memory stack)                                                                                                                                                                                                                                                                               |

**No Docker needed for tests.** Jest's global setup starts PGlite (Postgres compiled to
WebAssembly) behind a TCP socket and applies the real Prisma migrations. Every e2e test then
exercises HTTP → NestJS → Prisma → Postgres, triggers included.

## 16. Continuous integration

`.github/workflows/ci.yml` runs on every push and pull request:

| Job                             | Steps                                                                                                       |
| ------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| **TypeScript**                  | install → `prisma validate` → Prettier check → build, typecheck and test (Turborepo)                        |
| **Migrations on real Postgres** | Postgres 17 service → `prisma migrate deploy` → drift check (schema vs. migrations)                         |
| **Python**                      | `uv sync --locked` → Ruff lint and format check → mypy strict → Pytest                                      |
| **Browser golden path**         | build API + web → install Chromium → Playwright on a fresh in-memory stack; HTML report uploaded on failure |

## 17. API conventions

### 17.1 Conventions ✅

| Convention  | Rule                                                                                                                             |
| ----------- | -------------------------------------------------------------------------------------------------------------------------------- |
| Base path   | `/api/v1/...`; health checks at `/health/live` and `/health/ready` (public)                                                      |
| Docs        | OpenAPI at `/docs`; request bodies generated from the Zod schemas                                                                |
| Auth        | `Authorization: Bearer <accessToken>` on everything except register, login, refresh, logout and health                           |
| Money       | Decimal **strings** with the currency's minor units, e.g. `"debit": "118000.00"`. Never JSON numbers                             |
| Dates       | Accounting dates as `YYYY-MM-DD`; timestamps as ISO 8601 UTC                                                                     |
| Tenant      | Business-scoped routes: `/api/v1/businesses/:businessId/...`; membership and permission checked on every request                 |
| Idempotency | Optional `Idempotency-Key` header on journal posting/reversal, invoice and bill create/issue/approve/void, payments and expenses |
| Errors      | `{ "error": { "code": "UNBALANCED_ENTRY", "message": "...", "details": {...} } }`. Database `LG00x` codes are mapped to 409/422  |
| Pagination  | Cursor-based: `?limit=50&cursor=<id>` → `{ "items": [...], "nextCursor": "..." \| null }`                                        |
| Validation  | Zod schemas from `@finsight/shared`; failures return `400 VALIDATION_FAILED` with per-field `details`                            |

### 17.2 Endpoints ✅

| Method                      | Path (under `/api/v1`)                                               | Permission                                                               | Notes                                                                        |
| --------------------------- | -------------------------------------------------------------------- | ------------------------------------------------------------------------ | ---------------------------------------------------------------------------- |
| POST                        | `/auth/register`                                                     | public                                                                   | Sets refresh cookie; 10/min                                                  |
| POST                        | `/auth/login`                                                        | public                                                                   | Sets refresh cookie; 10/min                                                  |
| POST                        | `/auth/refresh`                                                      | public (cookie)                                                          | Rotates the refresh token                                                    |
| POST                        | `/auth/logout`                                                       | public (cookie)                                                          | Revokes the session                                                          |
| GET                         | `/auth/me`                                                           | signed in                                                                | User + businesses and roles                                                  |
| POST                        | `/businesses`                                                        | signed in                                                                | Creator becomes OWNER; chart of accounts seeded                              |
| GET                         | `/businesses`                                                        | signed in                                                                | Businesses you belong to                                                     |
| GET / PATCH                 | `/businesses/:businessId`                                            | `business.view` / `business.manage`                                      | Base currency and type are fixed                                             |
| GET / POST                  | `/businesses/:businessId/members`                                    | `members.view` / `members.manage`                                        | Add an existing user by email                                                |
| PATCH / DELETE              | `/businesses/:businessId/members/:memberId`                          | `members.manage`                                                         | The last owner is protected                                                  |
| GET / POST                  | `/businesses/:businessId/accounts`                                   | `accounts.view` / `accounts.manage`                                      | `?type=&includeInactive=`                                                    |
| GET / PATCH                 | `/businesses/:businessId/accounts/:accountId`                        | `accounts.view` / `accounts.manage`                                      | System accounts cannot be deactivated                                        |
| POST                        | `/businesses/:businessId/journal-entries`                            | `ledger.post`                                                            | Idempotent                                                                   |
| GET                         | `/businesses/:businessId/journal-entries`                            | `ledger.view`                                                            | `?from=&to=&accountId=&sourceType=&cursor=&limit=`                           |
| GET                         | `/businesses/:businessId/journal-entries/:entryId`                   | `ledger.view`                                                            |                                                                              |
| POST                        | `/businesses/:businessId/journal-entries/:entryId/reverse`           | `ledger.post`                                                            | Idempotent; `{ date?, memo? }`                                               |
| GET                         | `/businesses/:businessId/reports/trial-balance`                      | `reports.view`                                                           | `?asOf=YYYY-MM-DD`                                                           |
| GET                         | `/businesses/:businessId/audit-logs`                                 | `audit.view`                                                             | `?entityType=&cursor=&limit=`                                                |
| GET / POST                  | `/businesses/:businessId/customers` (and `/suppliers`)               | `contacts.view` / `contacts.manage`                                      | `?search=&includeInactive=`                                                  |
| GET / PATCH                 | `/businesses/:businessId/customers/:id` (and `/suppliers/:id`)       | `contacts.view` / `contacts.manage`                                      | Deactivate with `{ "isActive": false }`                                      |
| GET / POST / PATCH          | `/businesses/:businessId/tax-codes`                                  | `accounts.view` / `tax.manage`                                           | Rates are fractions, e.g. `"0.18"`                                           |
| GET / POST                  | `/businesses/:businessId/invoices`                                   | `sales.view` / `sales.manage`                                            | Create a draft; list `?status=&customerId=&overdue=true&from=&to=`           |
| GET / PUT / DELETE          | `/businesses/:businessId/invoices/:id`                               | `sales.view` / `sales.manage`                                            | PUT and DELETE are for drafts only                                           |
| POST                        | `/businesses/:businessId/invoices/:id/issue`                         | `sales.manage`                                                           | Numbers and posts it; idempotent                                             |
| POST                        | `/businesses/:businessId/invoices/:id/void`                          | `sales.void`                                                             | `{ reason, date? }`; unpaid invoices only                                    |
| GET                         | `/businesses/:businessId/invoices/:id/pdf`                           | `sales.view`                                                             | `application/pdf`                                                            |
| GET / POST                  | `/businesses/:businessId/bills`                                      | `purchases.view` / `purchases.manage`                                    | Draft; `reference` = the supplier's invoice number                           |
| GET / PUT / DELETE          | `/businesses/:businessId/bills/:id`                                  | `purchases.view` / `purchases.manage`                                    | Drafts only for PUT and DELETE                                               |
| POST                        | `/businesses/:businessId/bills/:id/approve` and `/void`              | `purchases.manage` / `purchases.void`                                    | Approve posts it to AP                                                       |
| GET / POST                  | `/businesses/:businessId/payments`                                   | `payments.view` + `sales.manage` (received) or `purchases.manage` (made) | Fully allocated to invoices or bills; idempotent                             |
| GET / POST                  | `/businesses/:businessId/payments/:id` and `/void`                   | `payments.view` / `sales.void` or `purchases.void`                       | Voiding reopens the documents                                                |
| GET / POST                  | `/businesses/:businessId/expenses` (`/:id`, `/:id/void`)             | `purchases.view` / `purchases.manage` / `purchases.void`                 | `total` is tax-inclusive                                                     |
| GET                         | `/businesses/:businessId/reports/ar-aging` and `/ap-aging`           | `reports.view`                                                           | `?asOf=`; includes `ledger.reconciled`                                       |
| GET                         | `/businesses/:businessId/reports/profit-and-loss`                    | `reports.view`                                                           | `?from=&to=&compare=true`                                                    |
| GET                         | `/businesses/:businessId/reports/balance-sheet`                      | `reports.view`                                                           | `?asOf=`; includes `balanced`                                                |
| GET                         | `/businesses/:businessId/reports/cash-flow`                          | `reports.view`                                                           | `?from=&to=`; direct method; includes `reconciled`                           |
| GET                         | `/businesses/:businessId/dashboard`                                  | `reports.view`                                                           | `?month=YYYY-MM` (default: latest month with trading activity)               |
| POST                        | `/businesses/:businessId/bank-imports`                               | `imports.manage`                                                         | multipart `file` + `bankAccountId`; same file twice → `409 DUPLICATE_IMPORT` |
| GET                         | `/businesses/:businessId/bank-imports` (`/:id`)                      | `imports.view`                                                           | Summary: counts by status, totals, period; `preview` when mapping is needed  |
| PUT                         | `/businesses/:businessId/bank-imports/:id/mapping`                   | `imports.manage`                                                         | Re-read the file with a column mapping (before anything is posted)           |
| GET                         | `/businesses/:businessId/bank-imports/:id/rows`                      | `imports.view`                                                           | `?status=PENDING\|READY\|DUPLICATE\|SKIPPED\|POSTED`                         |
| PATCH                       | `/businesses/:businessId/bank-imports/:id/rows/:rowId`               | `imports.manage`                                                         | `{ decision: ACCOUNT\|INVOICE\|BILL\|SKIP\|CLEAR, remember? }`               |
| POST                        | `/businesses/:businessId/bank-imports/:id/rows/bulk` and `/commit`   | `imports.manage`                                                         | Commit posts every READY row; safe to retry                                  |
| DELETE                      | `/businesses/:businessId/bank-imports/:id`                           | `imports.manage`                                                         | Only if nothing was posted                                                   |
| POST / GET                  | `/businesses/:businessId/intelligence/forecast` (`/latest`)          | `intelligence.run` / `intelligence.view`                                 | `{ horizonDays, minCash }`; stored with an input hash                        |
| POST                        | `/businesses/:businessId/intelligence/anomalies/scan`                | `intelligence.run`                                                       | `{ windowDays }`; new findings go to the alert inbox                         |
| POST / GET                  | `/businesses/:businessId/intelligence/health-score` (`/latest`)      | `intelligence.run` / `intelligence.view`                                 | Stored with the metrics it used                                              |
| POST / GET                  | `/businesses/:businessId/intelligence/refresh` · `/jobs`             | `intelligence.run` / `intelligence.view`                                 | Queues recurring, forecast, scan and health score (202)                      |
| GET / PATCH                 | `/businesses/:businessId/me/preferences`                             | `business.view`                                                          | `{ reportEmails }`: your own monthly report email setting                    |
| POST                        | `/businesses/:businessId/reports/email-test`                         | `reports.view`                                                           | Emails the latest monthly report to yourself                                 |
| POST                        | `/businesses/:businessId/scenarios/run`                              | `intelligence.run`                                                       | `{ adjustments[], horizonDays, minCash }` → baseline vs scenario             |
| GET / POST / PUT / DELETE   | `/businesses/:businessId/scenarios` (`/:id`)                         | `intelligence.view` / `intelligence.run`                                 | Saved scenarios `{ name, adjustments[] }`; names unique per business         |
| GET / PATCH                 | `/businesses/:businessId/alerts` (`/summary`, `/:id`)                | `intelligence.view` / `intelligence.run`                                 | `{ status: OPEN\|DISMISSED\|RESOLVED, note? }`                               |
| GET / POST / PATCH / DELETE | `/businesses/:businessId/classification-rules`                       | `imports.view` / `imports.manage`                                        | Pattern, match type, direction, account, priority                            |
| GET / POST / PATCH          | `/businesses/:businessId/recurring-templates` (`/:id`)               | `ledger.view` / `recurring.manage`                                       | `EXPENSE` or `JOURNAL` payload                                               |
| POST                        | `/businesses/:businessId/recurring-templates/:id/run` and `/run-due` | `recurring.manage`                                                       | `?asOf=`; idempotent                                                         |
| GET                         | `/businesses/:businessId/recurring-templates/upcoming`               | `ledger.view`                                                            | `?days=90`; includes overdue occurrences and `cashImpact`                    |
| POST / GET                  | `/businesses/:businessId/attachments`                                | `attachments.manage` / `attachments.view`                                | multipart `file`, `entityType`, `entityId`; list `?entityType=&entityId=`    |
| GET / DELETE                | `/businesses/:businessId/attachments/:id/download` and `/:id`        | `attachments.view` / `attachments.manage`                                |                                                                              |

**Example: post a VAT sale**

```http
POST /api/v1/businesses/{businessId}/journal-entries
Authorization: Bearer eyJ...
Idempotency-Key: inv-0001-post
Content-Type: application/json

{
  "date": "2026-04-15",
  "memo": "INV-0001",
  "lines": [
    { "accountId": "<1200 Accounts Receivable>", "debit": "118000.00" },
    { "accountId": "<4000 Sales Revenue>",       "credit": "100000.00" },
    { "accountId": "<2100 VAT Payable>",         "credit": "18000.00" }
  ]
}
```

An unbalanced version returns:

```json
{
  "error": {
    "code": "UNBALANCED_ENTRY",
    "message": "Total debits must equal total credits",
    "details": { "debit": "118000.00", "credit": "117999.99", "difference": "0.01" }
  }
}
```

## 18. Roadmap

12 weeks; each phase ends with something you can demo. Details are in
[docs/IMPLEMENTATION_PLAN.md](docs/IMPLEMENTATION_PLAN.md).

- [x] **Phase 0: Foundation** (week 1)
  - [x] Monorepo (pnpm, Turborepo, uv), CI, dev infrastructure
  - [x] API, web and intelligence skeletons with health checks
  - [x] Ledger schema and database integrity rules, proven by tests
  - [x] `Money` type and shared schemas, ADRs
- [x] **Phase 1: Ledger core** (weeks 2–3)
  - [x] Authentication (argon2id, rotating refresh sessions with reuse detection, rate limits)
  - [x] Businesses, members, roles and an RBAC guard that fails closed
  - [x] Chart-of-accounts templates (general, retail, restaurant, services, distribution)
  - [x] PostingService, reversals, trial balance, idempotency, audit log writer
  - [x] e2e tests that try to break tenancy and RBAC, plus a property-based ledger test
  - [x] Synthetic data generator v1 (café and retail, labelled anomalies)
- [x] **Phase 2: Money in and out** (weeks 4–5)
  - [x] Customers, suppliers and configurable tax codes (VAT 18%, zero-rated)
  - [x] Invoices: drafts, gap-free numbering, issue, void, PDF
  - [x] Bills with input VAT and duplicate detection; expenses from tax-inclusive receipts
  - [x] Payments with multi-document allocation, row locking, idempotency and voids
  - [x] AR/AP aging as of any date, reconciled to the ledger
  - [x] Database rules: frozen documents (LG008), paid-amount integrity (LG009), tenant checks
  - [x] Generator v2: B2B customers with realistic payment behaviour, credit suppliers, VAT returns
- [x] **Phase 3: Reports and dashboard** (week 6)
  - [x] P&L with period comparison, balance sheet without closing entries, direct-method cash flow
  - [x] Dashboard API: KPIs with deltas, position, 12-month trend, attention lists
  - [x] Web app: sign-in with silent session restore, business picker, dashboard, statements, aging
  - [x] Charts built to the dataviz method (validated palette, both themes, table views)
  - [x] Tests tie every statement to the trial balance and to each other
- [x] **Phase 4: Data ingestion** (week 7)
  - [x] Bank CSV import: layout detection, staged rows, mapping editor, commit through existing services
  - [x] Duplicate detection: same file, earlier imports, already in the ledger (±3 days)
  - [x] Classification v1: rules, invoice/bill matching, history, Sri Lankan keywords; "remember" learns
  - [x] Recurring templates (expense and journal), idempotent runs, upcoming cash impact
  - [x] Receipt attachments with content sniffing and tenant checks
  - [x] Web review UI; generator exports bank statements
- [x] **Phase 5: Intelligence v1** (weeks 8–9)
  - [x] Postgres job queue with retries, crash recovery and a nightly scheduler (ADR 0008)
  - [x] Hybrid forecast with backtested model choice and a calibrated 80% range; shortfall alerts
  - [x] Anomaly detection with reasons and an alert inbox; ML classifier in bank import
  - [x] Health score ([docs/health-score.md](docs/health-score.md)); evaluation report ([docs/evaluation](docs/evaluation/README.md))
- [x] **Phase 6: Simulator and v2 models** (week 10)
  - [x] Scenario simulator (delta method), saved scenarios, comparison chart and itemised effects
  - [x] SARIMA and calendar gradient boosting adopted after beating v1 in 6/6 businesses
  - [x] Isolation Forest evaluated and rejected; v1-vs-v2 metrics in [docs/evaluation](docs/evaluation/README.md)
- [x] **Phase 7: Hardening** (week 11)
  - [x] Security suite over every discovered route (401 / 404 / 403 matrix), token forgery, cross-business IDs, headers, OpenAPI coverage
  - [x] Rate limiting proven by tests (it was silently off in tests before)
  - [x] Monthly report emails (SMTP or file outbox), idempotent, opt-out, sample send
  - [x] Invoice pages in the web app; Playwright golden path locally and in CI
- [ ] **Phase 8: Ship** (week 12): production Docker images, deployment, demo login, screenshots, video

**Cut first if behind:** Postgres RLS, LLM summaries, v2 models, email reminders.
**Never cut:** ledger integrity, tenant isolation, tests.

## 19. Architecture decision records

| ADR                                                     | Decision                                                                                                     |
| ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| [0001](docs/adr/0001-architecture.md)                   | Modular monolith + separate intelligence service; pnpm/Turborepo monorepo                                    |
| [0002](docs/adr/0002-double-entry-ledger.md)            | Double-entry ledger as the single source of truth; rules enforced by the database                            |
| [0003](docs/adr/0003-stateless-intelligence-service.md) | Stateless intelligence service with no database access                                                       |
| [0004](docs/adr/0004-authentication-and-tenancy.md)     | Authentication, rotating sessions and the fail-closed tenant access guard                                    |
| [0005](docs/adr/0005-documents-on-the-ledger.md)        | Invoices, bills, payments and expenses as documents posting to the ledger                                    |
| [0006](docs/adr/0006-financial-statements.md)           | Statements from one ledger aggregation; no closing entries; direct-method cash flow                          |
| [0007](docs/adr/0007-bank-import-and-classification.md) | Staged bank imports, three kinds of duplicate detection, classification v1, recurring templates, attachments |
| [0008](docs/adr/0008-intelligence-and-job-queue.md)     | Intelligence v1 engines; Postgres job queue instead of BullMQ/Redis                                          |
| [0009](docs/adr/0009-scenarios-and-v2-models.md)        | Scenario simulator (delta method); v2 models adopted or rejected by the evaluation                           |
| [0010](docs/adr/0010-hardening-email-and-e2e.md)        | Route-discovering security tests, testable rate limits, report emails, Playwright golden path                |

## 20. Contributing conventions

- **Commits:** [Conventional Commits](https://www.conventionalcommits.org/) (`feat:`, `fix:`, `chore:`, `docs:`, `test:`, `refactor:`)
- **Branches:** `feat/<topic>`, `fix/<topic>`; small pull requests with green CI
- **Money:** never use `number` for amounts. Use `Money` and decimal strings
- **Ledger:** never write to `journal_*` tables outside `PostingService`
- **Migrations:** schema changes go through `pnpm db:migrate`; hand-written SQL goes in its own migration with comments
- **Decisions:** significant architectural choices get a new ADR in `docs/adr/`

## 21. License

[MIT](LICENSE) © 2026 Thilina Samarasinghe
