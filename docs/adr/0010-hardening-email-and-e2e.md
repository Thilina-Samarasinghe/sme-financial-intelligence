# ADR 0010: Hardening, report emails and browser end-to-end tests

- Status: Accepted
- Date: 2026-12-04

## Context

Phase 7 makes the product safe to put in front of strangers: tests that actively try to break
access, rate limits that are proven to work, scheduled report emails, and a browser test of the
whole user journey that runs in CI.

## Decisions

### 1. Security tests discover the routes themselves

`test/e2e/security.e2e.spec.ts` reads every controller route from Nest's metadata
(`ModulesContainer`, `PATH_METADATA`, `METHOD_METADATA`, `REQUIRED_PERMISSION`). It does not use
a hand-written list, so **a route added later is tested automatically**.

| Check                                | Expectation                                                                                                       |
| ------------------------------------ | ----------------------------------------------------------------------------------------------------------------- |
| Static                               | every `:businessId` route declares `@RequirePermission` and none is `@Public`                                     |
| Static                               | the public routes are exactly `/health/*`, `/auth/register`, `/auth/login`, `/auth/refresh` and `/auth/logout`    |
| No token                             | 401 on every non-public route                                                                                     |
| Outsider (valid token, not a member) | 404 `BUSINESS_NOT_FOUND` on every business route, so IDs cannot be probed                                         |
| Each role × each business route      | 403 when the role lacks the permission; never 401 or 403 when it has it (> 200 checks)                            |
| Tokens                               | `alg=none`, wrong secret, expired, refresh-type, HS512 and a swapped payload are all rejected                     |
| Other business's data                | IDs from business B are 404 through business A, even for the owner of both; a `businessId` in the body is ignored |
| Hygiene                              | helmet headers, no `x-powered-by`, CORS never echoes a foreign origin, 400s carry no stack traces or SQL          |
| OpenAPI                              | `/docs-json` documents every discovered route and declares bearer auth                                            |

### 2. Rate limiting is switched explicitly, so it can be tested

Rate limiting used to be skipped whenever `NODE_ENV=test`, so it had never been exercised. It
is now controlled by `RATE_LIMIT_ENABLED` (default on). The e2e helper turns it off for
ordinary suites; the rate-limit suite turns it on and proves two things:

- login is cut off after 10 attempts a minute, with `Retry-After`;
- the global per-IP limit applies to every route.

Swagger moved into the shared `configureApp`, so tests see the same document as production. It
is controlled by `DOCS_ENABLED` (default: off in production).

### 3. Report emails: file outbox in development, SMTP in production

- **`MailerService`** sends over SMTP when `SMTP_URL` is set. Otherwise it writes each message
  as an `.eml` file to `STORAGE_DIR/outbox`. Development and tests exercise the same code with
  no Docker or Mailpit, and the files open in any mail client.
- **The monthly report** covers last month's results against the month before, the position
  today (cash, owed by customers and overdue, owed to suppliers), the forecast's lowest point,
  the health score, and overdue invoices and open alerts. It is sent to owners and accountants
  whose `reportEmails` preference is on.
- **Idempotent.** `email_deliveries` has a unique key on (business, kind, period, user).
  Re-running the job or retrying after a failure never sends a month twice. The nightly job
  queues it on days 1–3 of the business's local month, so a missed night still sends.
- **Safe content.** Every business, customer and alert name is HTML-escaped, which is tested
  with a business called `Cafe <b>Bold</b> & Co`. Each email also has a plain-text part.
- **Self-service.** Members turn the email on or off and can send themselves a sample
  (`PATCH /me/preferences`, `POST /reports/email-test`; Settings page).
- **Payment reminders to customers are not part of this phase.** They need customer consent
  and wording decisions, and are listed under "later".

### 4. A browser test of the main user journey, on the real stack

`apps/e2e` (Playwright) starts a fresh in-memory PGlite, applies the real migrations, and runs
the built API and the web app on their own ports (5446 / 4100 / 3200), so it never collides
with a running dev stack. The journey:

- sign up, create a business, add a customer;
- issue a VAT invoice (the preview total equals the API total);
- record the payment;
- check the dashboard revenue (net of VAT) and cash (VAT included), and the invoice list;
- check that the session survives a reload and that signing out locks the business pages;
- a second test checks that an outsider sees "Business not found".

This needed **invoice pages**, which the web app did not have yet: list, new (inline customer,
lines, shared totals maths) and detail (issue, record payment, PDF download, void).

- **Locally** the test uses the installed Google Chrome (`channel: 'chrome'`), so nothing is
  downloaded onto the nearly full C: drive.
- **In CI** an `e2e` job installs Chromium and uploads the HTML report on failure.

## Consequences

- An unprotected route, a public business route or a role leak now fails CI without anyone
  remembering to write a test for it.
- A deleted member's access token stays valid for up to 15 minutes, because access tokens are
  stateless. The membership check runs on every request, so removing a member takes effect
  immediately for business data. Only `/auth/me` and the business list rely on the token alone.
