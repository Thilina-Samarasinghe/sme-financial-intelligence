# ADR 0001: Modular monolith + separate intelligence service

- Status: Accepted
- Date: 2026-11-29

## Context

FinSight needs a reliable transactional core (ledger, invoices, payments) and ML workloads
(forecasting, anomaly detection, classification). It is built by one developer on a 16 GB laptop.

## Decision

- **pnpm + Turborepo monorepo**: `apps/web` (Next.js), `apps/api` (NestJS + Prisma),
  `packages/shared` (Money, Zod schemas), `services/intelligence` (FastAPI, managed by uv).
- The API is a **modular monolith**: one deployable, with feature modules (ledger, invoicing,
  reporting...) that talk to each other through services, not HTTP.
- ML runs in a **separate Python service** because the Python data ecosystem is better suited to it
  and its resource profile is different (see ADR 0003).
- In development, only infrastructure (Postgres, Redis, Mailpit) runs in Docker. The apps run
  natively for fast reloads.

## Consequences

- No distributed-transaction problems in the financial core.
- The TS/Python boundary needs an explicit contract (OpenAPI generated from Pydantic, converted to TS types).
- Modules can be extracted later if a real scaling need appears.
