# ADR 0004: Authentication, sessions and tenant access control

- Status: Accepted
- Date: 2026-11-29

## Context

FinSight holds financial data for several businesses per user. Authentication must resist stolen
tokens, and tenant isolation must not depend on every developer remembering a `where` clause.

## Decision

### Authentication

- Passwords are hashed with **argon2id** (`@node-rs/argon2`, prebuilt binaries) using OWASP
  minimums (19 MiB memory, t=2, p=1). Login does a dummy verify for unknown emails, so response
  time does not reveal which accounts exist. Wrong password and unknown email return the same error.
- **Access token:** HS256 JWT, 15 minutes by default, sent as `Authorization: Bearer`.
- **Refresh token:** 256-bit opaque random value in an `httpOnly`, `SameSite=Strict` cookie
  (`Secure` in production) scoped to `/api/v1/auth`. Only its SHA-256 hash is stored (`sessions`).
- **Rotation with reuse detection:** every refresh revokes the presented token and issues a new
  one. Presenting an already-revoked token means it was stolen or replayed, so **all** of that
  user's sessions are revoked and the event is written to the audit log.
- Rate limits: auth endpoints allow 10 requests per minute per IP; everything else uses `RATE_LIMIT_PER_MINUTE`.

### Tenant access

Three global guards run in a fixed order: **rate limit → authentication → business access**.

`BusinessAccessGuard` handles every route with a `:businessId` parameter:

1. Loads the caller's membership. **Non-members get 404**, so business IDs cannot be probed.
2. Checks the route's `@RequirePermission(...)` against `ROLE_PERMISSIONS` in
   `@finsight/shared`, the same map the web UI will use. Missing permission returns 403.
3. **Fails closed:** a business route without `@RequirePermission` is refused, not left open.

Services receive `businessId` only from the guard (through `@Actor()` / `@CurrentMembership()`),
never from the request body. Composite foreign keys in the database (ADR 0002) are the second line
of defence.

### Membership rules

- The creator of a business becomes `OWNER`.
- The last owner cannot be demoted or removed. Membership rows are locked (`FOR UPDATE`) so two
  concurrent demotions cannot both pass the check.

## Consequences

- A stolen refresh token is usable at most once before it locks out every session of that user.
- Access tokens cannot be revoked before they expire (15 minutes). That is an accepted trade-off for stateless verification.
- Adding a business endpoint requires choosing a permission. Forgetting to choose one breaks the route instead of exposing it.
