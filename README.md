# BusBuddy Backend

IMPLEMENTED — Phase 7A backend realtime WebSocket pipeline with Firebase Auth bridge.

This backend now supports authenticated migration-stage Driver Android and Student PWA WebSocket transports. Firebase Auth remains the identity provider, Firebase Realtime Database remains active as the safety/fallback path, and operational backend data is still in memory.

## Stack

- Node.js
- TypeScript
- Express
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

Do not commit Firebase keys, MongoDB connection strings, passwords, tokens, or service-account credentials. Keep Firebase Admin service-account JSON outside Git or provide it through environment-managed secrets.

## Environment Variables

Variable names:

- `NODE_ENV`
- `PORT`
- `HOST`
- `CORS_ORIGINS`
- `BUS_STALE_AFTER_SECONDS`
- `BUS_OFFLINE_AFTER_SECONDS`
- `BUS_STATUS_SWEEP_SECONDS`
- `FIREBASE_PROJECT_ID`
- `FIREBASE_SERVICE_ACCOUNT_PATH`
- `FIREBASE_SERVICE_ACCOUNT_JSON`
- `ALLOW_DEV_AUTH_BYPASS`

`CORS_ORIGINS` is a comma-separated list, for example:

```text
http://localhost:5173,http://127.0.0.1:5173
```

`BUS_STALE_AFTER_SECONDS` and `BUS_OFFLINE_AFTER_SECONDS` are development defaults for current-location freshness. They are not final college production policy.

Firebase Admin credential options:

- `FIREBASE_SERVICE_ACCOUNT_PATH` points to a local service-account JSON file.
- `FIREBASE_SERVICE_ACCOUNT_JSON` contains the JSON payload directly for managed environments.
- If neither is set, the backend attempts application default credentials.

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
GET  /api/v1/stops?routeId=route_demo_1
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

Clients then register with authenticated migration-mode `client_hello` messages.

Student-like test client:

```json
{
  "type": "client_hello",
  "version": 1,
  "messageId": "student-hello",
  "sentAt": "2026-08-17T00:00:00.000Z",
  "payload": {
    "role": "STUDENT",
    "authToken": "firebase-id-token"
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
    "authToken": "firebase-id-token",
    "driverId": "driver_demo_1",
    "busId": "bus_9"
  }
}
```

For local development scripts only, start with `ALLOW_DEV_AUTH_BYPASS=true` and use `dev:student_test_1` or `dev:driver_demo_1` as the `authToken`.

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
    "tripId": "trip_demo_1",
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
curl -X POST http://localhost:3000/api/v1/dev/buses/bus_9/location \
  -H "Content-Type: application/json" \
  -d '{"tripId":"trip_demo_1","latitude":24.5854,"longitude":73.7125,"accuracyMeters":8.2,"speedMetersPerSecond":9.6,"headingDegrees":125.4,"recordedAt":"2026-08-17T12:30:14.900Z"}'
```

Retrieve it:

```bash
curl http://localhost:3000/api/v1/buses/bus_9/location
```

Manual WebSocket test with Node:

```bash
node -e "const WebSocket=require('ws'); const ws=new WebSocket('ws://localhost:3000/ws'); const seen=[]; const timer=setTimeout(()=>{ console.error('timeout'); process.exit(1); },3000); ws.on('message',d=>{ const msg=JSON.parse(d.toString()); seen.push(msg); if(msg.type==='connection_ack'){ ws.send(JSON.stringify({type:'ping',version:1,messageId:'manual-message-id',sentAt:new Date().toISOString(),payload:{}})); } if(msg.type==='pong'){ clearTimeout(timer); console.log(JSON.stringify({pong:msg,receivedTypes:seen.map(m=>m.type)})); ws.close(); }}); ws.on('close',()=>process.exit(0)); ws.on('error',e=>{ clearTimeout(timer); console.error(e.message); process.exit(1); });"
```

Manual WebSocket plus location broadcast test:

```bash
node -e "const http=require('http'); const WebSocket=require('ws'); const ws=new WebSocket('ws://localhost:3000/ws'); const payload=JSON.stringify({tripId:'trip_demo_1',latitude:24.5854,longitude:73.7125,accuracyMeters:8.2,speedMetersPerSecond:9.6,headingDegrees:125.4,recordedAt:'2026-08-17T12:30:14.900Z'}); const timer=setTimeout(()=>{console.error('timeout');process.exit(1)},5000); ws.on('message',d=>{const msg=JSON.parse(d.toString()); if(msg.type==='connection_ack'){ws.send(JSON.stringify({type:'client_hello',version:1,messageId:'student-hello',sentAt:new Date().toISOString(),payload:{role:'STUDENT',authToken:'dev:student_test_1'}}));} if(msg.type==='ack'){const req=http.request('http://localhost:3000/api/v1/dev/buses/bus_9/location',{method:'POST',headers:{'Content-Type':'application/json','Content-Length':Buffer.byteLength(payload)}}); req.end(payload);} if(msg.type==='bus_location'){clearTimeout(timer); console.log(JSON.stringify(msg)); ws.close();}}); ws.on('close',()=>process.exit(0)); ws.on('error',e=>{clearTimeout(timer); console.error(e.message); process.exit(1);});"
```

Manual Driver `location_update` plus Student broadcast test:

```bash
node -e "const WebSocket=require('ws'); const student=new WebSocket('ws://localhost:3000/ws'); const driver=new WebSocket('ws://localhost:3000/ws'); let ready=0; const timer=setTimeout(()=>{console.error('timeout');process.exit(1)},5000); const hello=(role)=>({type:'client_hello',version:1,messageId:role+'-hello',sentAt:new Date().toISOString(),payload:role==='STUDENT'?{role,authToken:'dev:student_test_1'}:{role,authToken:'dev:driver_demo_1',driverId:'driver_demo_1',busId:'bus_9'}}); function maybeSend(){ if(++ready===2){ driver.send(JSON.stringify({type:'location_update',version:1,messageId:'loc-1',sentAt:new Date().toISOString(),payload:{busId:'bus_9',driverId:'driver_demo_1',tripId:'trip_android_manual_1',latitude:24.5854,longitude:73.7125,accuracyMeters:8.2,speedMetersPerSecond:9.6,headingDegrees:125.4,recordedAt:'2026-08-17T12:30:14.900Z'}})); }} student.on('message',d=>{const m=JSON.parse(d); if(m.type==='connection_ack') student.send(JSON.stringify(hello('STUDENT'))); if(m.type==='ack') maybeSend(); if(m.type==='bus_location'){clearTimeout(timer); console.log(JSON.stringify(m)); student.close(); driver.close();}}); driver.on('message',d=>{const m=JSON.parse(d); if(m.type==='connection_ack') driver.send(JSON.stringify(hello('DRIVER'))); if(m.type==='ack') maybeSend();});"
```

Automated checks:

```bash
npm run typecheck
npm run build
npm test
```

## Android Emulator and Phone Notes

Android is in dual-write migration mode as of Phase 5.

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
./gradlew assembleRealDebug -PbusbuddyWsUrl=ws://192.168.x.x:3000/ws
```

## Development Seed Data

Phase 3 uses in-memory seed records only:

- buses: `bus_9`, `bus_10`, `bus_11`, `bus_12`, `bus_13`
- driver: `driver_demo_1`
- assignment: `driver_demo_1` to `bus_9`
- route: `route_demo_1`
- stop: `stop_demo_1`
- trip: `trip_demo_1`

## Phase 6/7A Limitations

- No database is connected.
- Firebase Auth is bridged, but final production auth migration is not complete.
- Firebase remains active and unchanged as a fallback/comparison path.
- The development location endpoint is not production-safe.
- In-memory data disappears when the backend restarts.
- Android has no durable offline queue for backend WebSocket samples.
- Production WSS/domain is not configured.
