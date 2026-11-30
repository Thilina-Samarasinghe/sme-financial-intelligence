# ADR 0011: Shipping: per-visitor demo sandboxes and a single-server deployment

- Status: Accepted
- Date: 2026-12-05

## Context

Phase 8's done criterion is that **a stranger can try it in 30 seconds**. Two problems stand
between a portfolio project and that:

1. **Trying it.** Signing up and typing six months of books is not 30 seconds. A shared demo
   login is fast, but one visitor can wreck it for everyone, and a read-only one hides the
   interesting parts: scenarios, bank import, issuing invoices.
2. **Running it.** It has to run on a modest server without hand-built steps.

## Decision

### Every visitor gets a private, seeded sandbox

`POST /auth/demo`, behind the **Try the live demo** button, does four things:

1. **Creates a throwaway user.** The email is `visitor-<random>@demo.finsight.invalid` (a
   reserved TLD) and the password is random and never returned. The only way into the account
   is the session issued in that response, which is the normal rotating refresh cookie.
2. **Seeds a private cafe** (`DemoService`) with six months of trading, posted **through the
   real services**: `PostingService`, `InvoicesService`, `BillsService`, `PaymentsService` and
   `RecurringService`. Every validation and database trigger applies, so demo data can never
   be in a state real data could not reach. It contains:
   - daily cash and card sales with fees, deposits, stock purchases, rent, utilities, payroll
     with EPF/ETF, and a bank loan;
   - catering invoices to customers who pay on time, late and very late, and supplier credit
     bills;
   - a recurring rent template;
   - planted surprises for the alert inbox.

   The data is deterministic (a seeded PRNG), so every visitor, test and screenshot sees the
   same story.

3. **Queues** the forecast, anomaly scan and health score on the job queue. They appear within
   a minute; a banner says so.
4. **Signs the visitor in.**

Seeding takes about 10 s on in-memory PGlite and less on Postgres. The journal entries go in
one transaction, so a failure leaves nothing behind. The seeder's first run caught two real
issues, both now fixed in the seeder: sales splits rounded separately, which the ledger refused
because the entry was out of balance by one cent, and duplicate supplier-bill references.

Safeguards:

- **Off by default** (`DEMO_ENABLED`; 404 when off).
- **5 sandboxes per IP per hour.** This needs the real client IP, so production sets
  `TRUST_PROXY=uniquelocal` behind Caddy. Otherwise every visitor would share the proxy's IP
  and its limit.
- **Demo businesses are flagged** (`businesses.is_demo`) and never receive report emails.
- **Visitors are isolated** by the normal tenancy rules, covered by an e2e test.

Not done: automatic deletion of old sandboxes. Posted ledger entries are immutable by design
(LG001), so a purge would need a carefully scoped bypass. At a few hundred rows per sandbox,
growth is acceptable for a demo server. A periodic database reset is the documented
alternative.

### One server, Docker Compose, Caddy

- **Three images** (`infrastructure/docker/`):
  - **API:** multi-stage build. It keeps the Prisma CLI so the container runs
    `migrate deploy` on start, uses tini as PID 1, runs as the non-root `node` user, and has a
    health check.
  - **Web:** Next.js standalone output, traced from the monorepo root. `NEXT_PUBLIC_*` values
    are build arguments.
  - **Intelligence:** Python 3.12 slim with `uv sync --locked --no-dev` and a non-root user.
- **`docker-compose.prod.yml`** runs Postgres 17, the three services and Caddy. Only Caddy
  publishes ports, and it serves web and API on one origin with automatic HTTPS.
- **CI builds every image and validates the compose file on every push.** These images were
  never built on the development machine: its disk cannot hold Docker, so CI is the check.

The trade-off: the API image is bigger than a pruned production install, because it keeps
dev dependencies for the Prisma CLI. That is simpler and more reliable than splitting migrations
into a separate job, and the image size does not matter on a single server.

### The done criterion is a test

`apps/e2e/tests/demo.spec.ts` opens the landing page, clicks **Try the live demo** and requires
a dashboard with real numbers in under 30 seconds. It then checks the invoices and receivables
pages have content. It runs in CI with the golden path.

## Consequences

- Anyone can try every feature, including the destructive ones, without affecting anyone else.
- Going live is one command once a domain points at a server. The actual deployment, and its
  domain, server and secrets, is the owner's decision and account. CI never deploys.
