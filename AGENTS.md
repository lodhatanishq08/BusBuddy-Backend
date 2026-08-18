# Backend Agent Instructions

## Current State

`Backend/` is the authoritative BusBuddy API and realtime service.

Implemented:

- Node.js, TypeScript, Express
- PostgreSQL repositories through `pg`
- BusBuddy-native student and driver authentication
- JWT access tokens and refresh-cookie sessions
- REST API under `/api/v1`
- WebSocket endpoint at `/ws`
- Driver trip start/stop endpoints
- Driver WebSocket `location_update` handling
- Student WebSocket `bus_location` broadcasts
- PostgreSQL migrations and seed command

## Commands

From `Backend/`:

```bash
npm install
npm run db:migrate
npm run db:seed
npm run dev
npm run typecheck
npm run build
npm test
npm start
```

## Boundaries

This folder owns backend HTTP, WebSocket, auth, domain services, repository interfaces, PostgreSQL repositories, migrations, and backend tests.

Do not put React PWA or Android code in this folder.

## Safety

- Do not commit database URLs, JWT secrets, passwords, tokens, or production credentials.
- Use `REPOSITORY_MODE=postgres` for deployed environments.
- `REPOSITORY_MODE=memory` and `ALLOW_DEV_AUTH_BYPASS=true` are local testing tools only.
