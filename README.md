> **Updated release:** Apply all pending migrations through `008_student_usernames` with `npm run db:migrate` before deploying this backend. Read [PATCH_NOTES.md](PATCH_NOTES.md) for earlier release requirements. Password changes require `currentPassword` and a new login afterward. Environment configuration is left to you.

# BusBuddy Backend

IMPLEMENTED — BusBuddy-native PostgreSQL backend with REST auth and WebSocket realtime.

This backend is the single API and realtime service for the Driver Android app and Student PWA. Authentication uses BusBuddy-native JWT access tokens and refresh cookies. Persistent production data uses PostgreSQL.

## Student Self-Registration

Students register through public `POST /api/v1/auth/register` with `{ username, password }`; no email or whitelist approval is required. Usernames are case-insensitive, 3-32 letters/digits/dots/underscores/hyphens, starting with a letter/digit. The server generates internal IDs, assigns only STUDENT and stores a salted scrypt password hash. New student email fields are null, not fabricated addresses.

Student login sends `{ username, password }`; the username field also accepts a legacy student's email. Admin and Driver email/password login is unchanged. The retired Admin student-creation endpoint returns 410. Super Admins can still manage, ban, delete and reset student accounts; resets force a password change. Whitelist records/APIs remain for compatibility but no longer gate registration.

This is public signup, not verified college enrollment. Without email/phone recovery, forgotten passwords require a Super Admin reset after identity verification. Use HTTPS for real credentials. No new environment variables or Android rebuild are required for this feature.

## Stack

- Node.js
- TypeScript
- Express
- PostgreSQL via `pg`
- `ws`

## Setup

```bash
cd Backend
npm install
```

Create local environment values only if needed. Start from:

```bash
cp .env.example .env
```

Do not commit database URLs, passwords, JWT secrets, tokens, or other production credentials.

## Environment Variables

Variable names:

- `NODE_ENV`
- `PORT`
- `HOST`
- `CORS_ORIGINS`
- `DATABASE_URL`
- `REPOSITORY_MODE`
- `JWT_SECRET`
- `ACCESS_TOKEN_SECONDS`
- `REFRESH_TOKEN_DAYS`
- `BUS_STALE_AFTER_SECONDS`
- `BUS_OFFLINE_AFTER_SECONDS`
- `BUS_STATUS_SWEEP_SECONDS`
- `ALLOW_DEV_AUTH_BYPASS`

`CORS_ORIGINS` is a comma-separated list, for example:

```text
http://localhost:5173,http://127.0.0.1:5173
```

Set `REPOSITORY_MODE=postgres` with `DATABASE_URL` in deployed environments. `REPOSITORY_MODE=memory` is for local smoke testing only.

`BUS_STALE_AFTER_SECONDS` and `BUS_OFFLINE_AFTER_SECONDS` control current-location freshness.

`ALLOW_DEV_AUTH_BYPASS=true` accepts `dev:<subjectId>` tokens for local scripts/tests only. Never enable it in production.

## Commands

```bash
npm run dev
npm run typecheck
npm run build
npm test
npm start
```

`npm run dev` runs the TypeScript server in watch mode.

`npm start` runs the compiled server and requires:

```bash
npm run build
```

## HTTP Endpoints

### GET /health

Returns HTTP 200 when the backend foundation is healthy.

Example:

```json
{
  "status": "ok",
  "service": "busbuddy-backend",
  "environment": "development",
  "version": "0.1.0",
  "serverTime": "2026-08-17T12:30:15.250Z"
}
```

### GET /api/v1

Returns API metadata.

```json
{
  "service": "BusBuddy API",
  "version": "v1",
  "status": "domain-foundation"
}
```

### Resource Endpoints

All successful resource responses use `{ "data": ... }`.

Implemented in Phase 3:

```text
GET  /api/v1/buses
GET  /api/v1/buses/:busId
GET  /api/v1/buses/:busId/active-trip
GET  /api/v1/buses/:busId/location
GET  /api/v1/drivers
GET  /api/v1/drivers/:driverId
GET  /api/v1/drivers/:driverId/assignment
GET  /api/v1/assignments
GET  /api/v1/routes
GET  /api/v1/routes/:routeId
GET  /api/v1/stops
GET  /api/v1/stops?routeId=ROUTE-CURRENT
GET  /api/v1/stops/:stopId
GET  /api/v1/trips
GET  /api/v1/trips/:tripId
POST /api/v1/dev/buses/:busId/location
```

The development location injection endpoint is registered only when `NODE_ENV` is not `production`.

## WebSocket

Path:

```text
/ws
```

Local URL:

```text
ws://localhost:3000/ws
```

The WebSocket server is attached to the same HTTP server as Express.

On connection, the server sends a contract-shaped `connection_ack`.

Clients then register with authenticated `client_hello` messages.

Student-like test client:

```json
{
  "type": "client_hello",
  "version": 1,
  "messageId": "student-hello",
  "sentAt": "2026-08-17T00:00:00.000Z",
  "payload": {
    "role": "STUDENT",
    "authToken": "busbuddy-access-token"
  }
}
```

Driver-like test client:

```json
{
  "type": "client_hello",
  "version": 1,
  "messageId": "driver-hello",
  "sentAt": "2026-08-17T00:00:00.000Z",
  "payload": {
    "role": "DRIVER",
    "authToken": "busbuddy-access-token",
    "driverId": "driver_1",
    "busId": "bus_9"
  }
}
```

For local development scripts only, start with `ALLOW_DEV_AUTH_BYPASS=true` and use `dev:student_test_1`, `dev:user_driver_1`, or `dev:user_driver_2` as the `authToken`.

For local transport testing, send:

```json
{
  "type": "ping",
  "version": 1,
  "messageId": "test-message-id",
  "sentAt": "2026-08-17T00:00:00.000Z",
  "payload": {}
}
```

The server responds:

```json
{
  "type": "pong",
  "version": 1,
  "messageId": "msg_generated",
  "sentAt": "2026-08-17T12:30:15.250Z",
  "payload": {
    "replyTo": "test-message-id"
  }
}
```

This application-level test event is not the same as WebSocket protocol-level ping/pong frames.

Malformed JSON receives a contract-shaped `error` message and does not crash the process.

After a successful REST development injection or Driver `location_update`, registered Student-role WebSocket clients receive a `bus_location` event:

```json
{
  "type": "bus_location",
  "version": 1,
  "messageId": "msg_generated",
  "sentAt": "2026-08-17T12:30:15.250Z",
  "payload": {
    "busId": "bus_9",
    "tripId": "trip_started_by_driver",
    "latitude": 24.5854,
    "longitude": 73.7125,
    "accuracyMeters": 8.2,
    "speedMetersPerSecond": 9.6,
    "headingDegrees": 125.4,
    "recordedAt": "2026-08-17T12:30:14.900Z",
    "status": "LIVE"
  }
}
```

## Manual Testing

Start the backend:

```bash
npm run dev
```

In another terminal:

```bash
curl http://localhost:3000/health
curl http://localhost:3000/api/v1
curl http://localhost:3000/api/v1/buses
curl http://localhost:3000/api/v1/buses/bus_9
```

Authenticated principal check with a local development bypass token:

```bash
curl http://localhost:3000/api/v1/auth/me \
  -H "Authorization: Bearer dev:student_test_1"
```

Send a development location:

```bash
TRIP_ID=$(curl -s -X POST http://localhost:3000/api/v1/trips/start \
  -H "Authorization: Bearer dev:user_driver_1" \
  -H "Content-Type: application/json" \
  -d '{"busId":"bus_9"}' | node -pe "JSON.parse(require('fs').readFileSync(0,'utf8')).data.tripId")

curl -X POST http://localhost:3000/api/v1/dev/buses/bus_9/location \
  -H "Content-Type: application/json" \
  -d "{\"tripId\":\"$TRIP_ID\",\"latitude\":24.5854,\"longitude\":73.7125,\"accuracyMeters\":8.2,\"speedMetersPerSecond\":9.6,\"headingDegrees\":125.4,\"recordedAt\":\"2026-08-17T12:30:14.900Z\"}"
```

Retrieve it:

```bash
curl http://localhost:3000/api/v1/buses/bus_9/location
```

Manual WebSocket test with Node:

```bash
node -e "const WebSocket=require('ws'); const ws=new WebSocket('ws://localhost:3000/ws'); const seen=[]; const timer=setTimeout(()=>{ console.error('timeout'); process.exit(1); },3000); ws.on('message',d=>{ const msg=JSON.parse(d.toString()); seen.push(msg); if(msg.type==='connection_ack'){ ws.send(JSON.stringify({type:'ping',version:1,messageId:'manual-message-id',sentAt:new Date().toISOString(),payload:{}})); } if(msg.type==='pong'){ clearTimeout(timer); console.log(JSON.stringify({pong:msg,receivedTypes:seen.map(m=>m.type)})); ws.close(); }}); ws.on('close',()=>process.exit(0)); ws.on('error',e=>{ clearTimeout(timer); console.error(e.message); process.exit(1); });"
```

Manual Driver `location_update` plus Student broadcast test:

```bash
node -e "const WebSocket=require('ws'); const student=new WebSocket('ws://localhost:3000/ws'); const driver=new WebSocket('ws://localhost:3000/ws'); let ready=0; const timer=setTimeout(()=>{console.error('timeout');process.exit(1)},5000); const hello=(role)=>({type:'client_hello',version:1,messageId:role+'-hello',sentAt:new Date().toISOString(),payload:role==='STUDENT'?{role,authToken:'dev:student_test_1'}:{role,authToken:'dev:user_driver_1',driverId:'driver_1',busId:'bus_9'}}); function maybeSend(){ if(++ready===2){ driver.send(JSON.stringify({type:'location_update',version:1,messageId:'loc-1',sentAt:new Date().toISOString(),payload:{busId:'bus_9',driverId:'driver_1',tripId:'trip_android_manual_1',latitude:24.5854,longitude:73.7125,accuracyMeters:8.2,speedMetersPerSecond:9.6,headingDegrees:125.4,recordedAt:'2026-08-17T12:30:14.900Z'}})); }} student.on('message',d=>{const m=JSON.parse(d); if(m.type==='connection_ack') student.send(JSON.stringify(hello('STUDENT'))); if(m.type==='ack') maybeSend(); if(m.type==='bus_location'){clearTimeout(timer); console.log(JSON.stringify(m)); student.close(); driver.close();}}); driver.on('message',d=>{const m=JSON.parse(d); if(m.type==='connection_ack') driver.send(JSON.stringify(hello('DRIVER'))); if(m.type==='ack') maybeSend();});"
```

Automated checks:

```bash
npm run typecheck
npm run build
npm test
```

## Android Emulator and Phone Notes

Android real flavor uses the BusBuddy backend for login, trip start/stop, and WebSocket location transport.

Android emulator development uses:

```text
ws://10.0.2.2:3000/ws
```

Physical phones on the same Wi-Fi network will use the development machine LAN IP, for example:

```text
ws://192.168.x.x:3000/ws
```

The backend binds to `0.0.0.0` by default so LAN testing can be configured later.

Override the Android development URL without committing a personal LAN address:

```bash
./gradlew assembleRealDebug -PbusbuddyApiBaseUrl=http://192.168.x.x:3000 -PbusbuddyWsUrl=ws://192.168.x.x:3000/ws
```

## Development Seed Data

Local memory and PostgreSQL seed records:

- buses: `bus_9`, `bus_10`, `bus_11`, `bus_12`, `bus_13`
- drivers: `driver_1`, `driver_2`
- driver logins: configured with `SEED_DRIVER_1_EMAIL`, `SEED_DRIVER_1_PASSWORD`, `SEED_DRIVER_2_EMAIL`, and `SEED_DRIVER_2_PASSWORD`
- assignments: none; each driver can select any active bus when starting a trip
- route: `ROUTE-CURRENT`
- stops: `stop_current_1`
- trips: none; trips are created only when a driver starts one

## Current Limitations

- The development location endpoint is not production-safe.
- In-memory mode data disappears when the backend restarts.
- Android has no durable offline queue for backend WebSocket samples.
- Production WSS/domain must be configured through your deployed backend URL.
