# ADR 0003: Stateless intelligence service without database access

- Status: Accepted
- Date: 2026-11-29

## Context

The ML service needs tenant financial data. Giving it database credentials would create a second
path to tenant data that bypasses the API's authorization and tenant scoping.

## Decision

- A BullMQ worker in the API aggregates one tenant's data (e.g. daily cash flows, open AR/AP,
  transactions to score), POSTs it to the FastAPI service, and stores the results
  (`financial_forecasts`, `anomaly_events`).
- The Python service is **stateless compute**. Trained per-tenant models (small) are either
  recomputed per request or cached by key in `models/`. They are never a source of truth.
- The contract is defined with Pydantic. OpenAPI is exported and TS types are generated into
  `packages/shared`.
- Requests are authenticated with a service token (`X-Service-Token`).

## Consequences

- The service can be tested with plain JSON fixtures. There are no tenancy bugs in Python.
- Every result is reproducible from its input payload. The input hash is stored next to each forecast.
