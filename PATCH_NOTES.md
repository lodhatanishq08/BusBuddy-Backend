# Backend hardening update — 5 October 2026

This release is based on `BusBuddy-Backend-main.zip`. The original archives and review copies were preserved. No `.env` was created or copied; `.env.example` and `src/config/env.ts` are unchanged.

## Before starting this release

1. Back up your PostgreSQL database and preserve the currently deployed release.
2. Configure your environment yourself, including PostgreSQL mode, database URL, JWT secret, allowed origins, HTTPS cookies and push keys. Preserve deployed JWT/push keys if you need session/subscription continuity.
3. From this folder run:

   ```powershell
   npm ci
   npm run typecheck
   npm test
   npm run build
   npm run db:migrate
   npm run db:status
   npm start
   ```

4. **Migration `007_backend_hardening.sql` is required.** It adds bounded database lock rows and shared rate-limit counters. Earlier migrations are unchanged. Do not seed a live database. The migration is additive; retain its tables if rolling back the application.
5. Stop the previous backend instances before switching traffic. Old instances do not participate in the new locking protocol. Validate the frontend/Android flows in staging before production rollout.

Dependencies are intentionally omitted from the ZIP. Install on the target machine with `npm ci`. Fresh compiled `dist` files are included, but rebuild after source changes. The bundled historical HTML audit is marked as superseded; it is not a certification of this release.

## Client changes you must account for

**Password changes require the current password.** The route and existing `password` field stay the same:

```http
POST /api/v1/auth/change-password
Authorization: Bearer <access token>
Content-Type: application/json
```

```json
{
  "currentPassword": "the user's current password",
  "password": "the new password"
}
```

Missing current password returns 400 `CURRENT_PASSWORD_REQUIRED`; a wrong password returns 401 `AUTH_INVALID`. On success, the response remains `{ "data": <updated user> }`, all of that user's sessions are revoked, and the refresh cookie is cleared. Clear client tokens and send the user to login. First-login password changes use the temporary password as `currentPassword`. Administrator resets keep their existing payload but also revoke the affected user's sessions. Disabling an account revokes sessions, so re-enabling it requires a new login.

Other normal endpoint paths and response envelopes are preserved. Preference and registration references are checked against existing buses/routes/stops and their relationships. Coordinate numbers and numeric strings remain supported, including `latitude`/`longitude` aliases; empty strings, booleans, objects, arrays, null coordinate scalars, and out-of-range values are rejected. The whole `customPin` may still be null to clear it.

Unapproved WebSocket origins now receive **HTTP 403 before upgrade**, rather than a successful connection followed by close code 1008. Approved origins and native clients without Origin still require the normal token handshake. Clients should treat connection rejection as configuration/authentication failure, not retry in a tight loop.

## Implemented fixes

- Reject disallowed origins before WebSocket upgrade; handle transport errors safely.
- Preserve infrastructure failures as server errors; sanitize HTTP authentication and WebSocket error messages.
- Validate JWT header and required claim types; use correctly signed expiry regression tests.
- Validate registration inputs before writes. PostgreSQL registration, including session creation, is one transaction with rollback. Administrator-created student/admin/driver accounts also use transactions.
- Serialize registration by email and login/password/account operations by user across backend processes using bounded PostgreSQL row locks.
- Serialize trip lifecycle, GPS writes and status sweeps by bus across processes. Guard current-location SQL against stale overwrites. Publish local events only after successful commit.
- Validate student reference existence and route relationships.
- Require current-password verification and revoke sessions for self-service changes and administrator resets.
- Add HTTP security headers with Helmet.
- Add shared PostgreSQL HTTP rate counters and a shared HTTP/WebSocket telemetry quota. Memory mode uses process-local counters and remains for development only.
- Add PostgreSQL LISTEN/NOTIFY location invalidations, with a dedicated listener connection, reconnect and resynchronization. Receiving instances load committed current data and do not echo notifications.
- Update locked runtime packages: Express 4.22.3, body-parser 1.20.8 and qs 6.16.0. Add express-rate-limit 8.7.0 and Helmet 8.3.0.

## Rate limits and deployment behavior

All windows are 60 seconds:

| Scope | Limit |
|---|---:|
| General `/api/v1` requests per IP | 3,000 |
| Login/registration combined per IP | 60 |
| Login/registration combined per normalized email | 10 |
| Password changes per authenticated user | 10 |
| Driver telemetry per authenticated user | 300 |

The email limit counts successful and unsuccessful attempts. Refresh remains under the general limit rather than the login/registration limit. HTTP throttling returns 429 `RATE_LIMIT_EXCEEDED`, rate headers and `Retry-After`. WebSocket telemetry returns `RATE_LIMITED`. In PostgreSQL mode the telemetry allowance is shared across HTTP, WebSockets and backend instances. Existing WebSocket payload/queue limits remain in place.

These defaults allow ordinary 1 Hz GPS updates with headroom. Tune for the actual school/NAT traffic and GPS behavior before rollout. Express retains its default proxy trust behavior; if deployed behind a reverse proxy, explicitly configure only your trusted proxy addresses/hops in the application and test client-IP handling. Otherwise IP quotas apply to the proxy's address. Do not indiscriminately trust user-supplied forwarding headers.

PostgreSQL mode needs one extra dedicated connection per backend instance for LISTEN/NOTIFY, in addition to the normal pool. Use a connection endpoint that supports session-level LISTEN; transaction-pooling proxies need a suitable session/direct endpoint. Failed initial listener setup causes startup to fail cleanly. After a transient listener disconnect the backend reconnects and refreshes known locations. Notifications are transient invalidations; the database and periodic live-state refresh remain the source of truth.

No existing user records, sessions, passwords, whitelist entries or partial accounts were altered during development. Existing partial accounts from the previous implementation require separate data repair; this patch prevents new PostgreSQL partial registrations.

## Verification

- Node 22.19.0 / npm 10.9.3 on Windows.
- Application typecheck and build passed.
- **106 tests passed across 11 test files**, including the original 82 tests and 24 additional cases.
- New cases cover early origin rejection with malformed frames, valid/no-origin connectivity, registration prevalidation and rollback, independent service instances, late/stale GPS, commit-only events, password rollback/revocation, administrator resets/account creation rollback, shared rate counters, correct JWT expiry/header checks and realtime relay reconnect/no-echo behavior.
- `npm audit --omit=dev` reports **0 known production dependency vulnerabilities** at verification time. This is a registry check, not a guarantee that all security defects are absent.
- Database SQL/transaction tests use PGlite with a single-connection pool adapter. This exercises rollback and query behavior but is **not** a multi-process PostgreSQL load test. The row-lock SQL is in the tested transaction path; full server locking and LISTEN/NOTIFY behavior must be verified in staging. The relay tests use controlled client doubles.
- No live database migration or deployment was performed, and the actual frontend/Android applications were not supplied for end-to-end testing.

Machine-readable evidence is in `verification-tests.json` and `verification-dependencies.json`.
