# FinSight SME

An AI-powered financial intelligence platform for SMEs. It provides cash flow forecasting, invoice
management, expense analytics, financial health scoring and decision support, all built on a
double-entry ledger.

> **Status: Phase 0 (skeleton) complete.** See [the implementation plan](docs/IMPLEMENTATION_PLAN.md).

## Architecture

```
 Next.js web (apps/web) ──REST──▶ NestJS API (apps/api) ──▶ PostgreSQL (ledger, source of truth)
                                        │        └────────▶ Redis (cache, BullMQ jobs)
                                        └──JSON──▶ FastAPI intelligence (services/intelligence)
                                                   stateless: forecasting · anomalies ·
                                                   classification · health score · scenarios
```

Key decisions are recorded as ADRs:
[architecture](docs/adr/0001-architecture.md) ·
[double-entry ledger](docs/adr/0002-double-entry-ledger.md) ·
[stateless intelligence](docs/adr/0003-stateless-intelligence-service.md).

### Ledger integrity is enforced by the database

Posted journal entries must balance (checked at commit by a deferred trigger) and are immutable;
corrections are made with reversal entries. Composite foreign keys make cross-tenant references
impossible, and the audit log is append-only. `apps/api/test/ledger-integrity.spec.ts` proves each
rule against the real migrations, running in-process Postgres (PGlite).

## Tech stack

| Layer        | Technology                                                               |
| ------------ | ------------------------------------------------------------------------ |
| Frontend     | Next.js 15, React 19, TypeScript, Tailwind CSS 4                         |
| API          | NestJS 11, Prisma 6, PostgreSQL 17, Redis 7                              |
| Intelligence | Python 3.12, FastAPI, (later) pandas, scikit-learn, statsmodels, XGBoost |
| Shared       | `@finsight/shared`: `Money` (decimal.js), Zod schemas                    |
| Tooling      | pnpm workspaces, Turborepo, uv, Jest, Vitest, Pytest, GitHub Actions     |

## Getting started

Prerequisites: Node 20.19+, pnpm 10, Python 3.12 with [uv](https://docs.astral.sh/uv/), and Docker Desktop.

```bash
pnpm install
cp apps/api/.env.example apps/api/.env
cp apps/web/.env.example apps/web/.env.local
(cd services/intelligence && uv sync)

pnpm infra:up      # Postgres :5432, Redis :6379, Mailpit :8025
pnpm db:deploy     # apply migrations
pnpm dev           # web :3000 · API :4000 (Swagger /docs) · intelligence :8000 (/docs)
```

## Quality checks

```bash
pnpm test          # shared (Vitest), API (Jest + PGlite), intelligence (Pytest)
pnpm typecheck
pnpm lint
```

## Repository layout

```
apps/web                 Next.js frontend
apps/api                 NestJS API, Prisma schema and migrations
packages/shared          Money, Zod schemas shared by web and API
services/intelligence    FastAPI service (forecasting, anomaly_detection, classification,
                         financial_health, scenarios)
infrastructure/          docker-compose for local infrastructure
datasets/synthetic       Generated demo data (Phase 1)
docs/                    Plan, ADRs, API and model evaluation docs
```

## License

[MIT](LICENSE)
