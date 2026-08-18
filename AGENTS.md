# Backend Agent Instructions

## Current state

`Backend/` now contains the BusBuddy backend domain and REST foundation.

IMPLEMENTED — Phase 2:

- Node.js
- TypeScript
- Express
- `ws` WebSocket server
- `GET /health`
- `GET /api/v1`
- WebSocket endpoint at `/ws`
- contract-shaped `ping` -> `pong` test event
- centralized basic HTTP error handling
- malformed WebSocket message handling
- structured console logging
- SIGINT/SIGTERM shutdown handling
- focused HTTP and WebSocket tests

IMPLEMENTED — Phase 3:

- domain models for buses, drivers, driver assignments, routes, stops, trips, and current bus locations
- repository interfaces with in-memory development implementations
- development seed buses `bus_9`, `bus_10`, `bus_11`, `bus_12`, and `bus_13`
- read-only REST endpoints under `/api/v1`
- development-only `POST /api/v1/dev/buses/:busId/location`
- current location validation and normalization
- WebSocket `bus_location` broadcast after development location injection

IMPLEMENTED — Phase 4:

- WebSocket client roles `DRIVER` and `STUDENT`
- original unauthenticated development/migration `client_hello` before Phase 7A auth
- Driver `location_update` handling through the same location service used by REST development injection
- assignment-aware validation for known in-memory driver assignments
- Student-role `bus_location` broadcasts
- configurable development freshness thresholds for `LIVE`, `STALE`, and `OFFLINE`
- connection registration cleanup and duplicate Driver connection logging

IMPLEMENTED — Phase 7A:

- Firebase Admin SDK ID token verification
- shared authenticated principal type
- HTTP auth middleware for `Authorization: Bearer <Firebase ID token>`
- `GET /api/v1/auth/me`
- WebSocket `client_hello` requires `authToken`
- Driver WebSocket identity must match the verified Firebase principal subject
- development-only `ALLOW_DEV_AUTH_BYPASS=true` support for `dev:<subjectId>` local tokens

## Current commands

From `Backend/`:

```bash
npm install
npm run dev
npm run typecheck
npm run build
npm test
npm start
```

`npm run dev` runs the TypeScript server through `tsx watch`. `npm start` runs the compiled output from `dist/` and requires `npm run build` first.

## Boundaries

Driver Android and Student PWA are now connected to this backend for migration-stage realtime flows. Keep Firebase fallback/dual-write behavior active until a later phase explicitly removes it.

Do not move the existing Student PWA Express API from `BusBuddy-Student/server/` during backend foundation work.

## Future role

The future BusBuddy backend is intended to become the authoritative layer between clients and data storage:

- Driver Android app sends authenticated location updates to the backend.
- Backend persists operational data.
- Backend broadcasts realtime state to Student PWA clients.
- Student PWA uses backend REST and WebSockets instead of directly reading Firebase/database.

## Not implemented yet

- Database integration
- MongoDB, PostgreSQL, Redis, or ORM usage
- Final non-Firebase production authentication
- Full Driver/student authorization model beyond Phase 7A identity checks
- Location history persistence
- Firebase synchronization
- Production persistence

## Decisions pending

These remain DECISION PENDING:

- Production database technology/deployment
- Final authentication strategy
- WebSocket heartbeat interval
- WebSocket acknowledgement strategy
- LIVE/STALE/OFFLINE timeout thresholds
- Jetson TX2 vs Jetson Nano responsibilities
- Production domain/public IP/network topology

## Safety

- Do not copy Firebase or MongoDB secrets into this folder.
- Do not add database dependencies until the relevant phase asks for them.
- Keep CURRENT architecture separate from TARGET architecture in docs and code comments.
- `ALLOW_DEV_AUTH_BYPASS` is for local scripts/tests only and is unsafe for production.
