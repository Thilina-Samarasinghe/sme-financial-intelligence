# ADR 0002: Double-entry ledger as the single source of truth

- Status: Accepted
- Date: 2026-11-29

## Context

Plain income/expense records cannot produce a consistent balance sheet, AR/AP or cash flow
statement. Financial data must be exact, auditable and isolated per business.

## Decision

1. Every financial event (invoice, payment, expense, bill) is recorded through a single
   `PostingService` that creates a balanced **journal entry**. Reports are queries over
   `journal_lines`; no other table holds balances.
2. **Money** is `NUMERIC(19,4)` in Postgres and the `Money` class (decimal.js) in TypeScript.
   APIs exchange amounts as decimal strings, never JSON numbers.
3. Rules are enforced **in the database** (`prisma/migrations/*_ledger_integrity`), not only in code:

   | Rule                                                         | Mechanism                                       | SQLSTATE      |
   | ------------------------------------------------------------ | ----------------------------------------------- | ------------- |
   | A line is a debit or a credit, positive                      | `CHECK`                                         | 23514         |
   | Posted entry balances, at least 2 lines                      | Deferred constraint trigger (checked at commit) | LG002         |
   | Entries are created as DRAFT                                 | Trigger                                         | LG003         |
   | Posted entries and their lines are immutable                 | Trigger                                         | LG001         |
   | Correction = reversal entry; at most one per entry           | Trigger + unique `reverses_entry_id`            | LG005 / 23505 |
   | Lines cannot reference another tenant's entry or account     | Composite FKs `(id, business_id)`               | 23503         |
   | Parent accounts and reversal targets stay in the same tenant | Trigger                                         | LG004         |
   | `business_id` never changes                                  | Trigger                                         | LG007         |
   | Audit log is append-only                                     | Trigger                                         | LG006         |

4. **Posting flow** (one transaction): insert the entry as `DRAFT` → insert its lines →
   `UPDATE status = 'POSTED', posted_at = now()`.
5. Mutating money endpoints accept an `Idempotency-Key` (table `idempotency_keys`).

## Consequences

- Bugs in application code cannot corrupt the ledger. `test/ledger-integrity.spec.ts` proves this
  against real migrations, using PGlite (in-process Postgres).
- Prisma does not model triggers or CHECKs. They live in hand-written migrations, and CI checks
  that `schema.prisma` and the migrations do not drift.
