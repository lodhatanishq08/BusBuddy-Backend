import { createServer } from 'node:http';
import request from 'supertest';
import WebSocket from 'ws';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createApp } from '../src/app';
import type { AuthVerifier } from '../src/auth/principal';
import { createInMemoryRepositories } from '../src/repositories/inMemoryRepositories';
import { createDomainServices } from '../src/services/domainServices';
import { LocationEventBus } from '../src/services/locationEvents';
import { attachWebSocketServer } from '../src/websocket/server';

const now = '2026-09-23T03:00:00.000Z';
beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date(now)); });
afterEach(() => vi.useRealTimers());
const verifier: AuthVerifier = {
  async verifyIdToken(token) {
    return { subjectId: token === 'driver' ? 'user_driver_1' : 'student_1', provider: 'busbuddy', email: null, role: token === 'driver' ? 'DRIVER' : 'STUDENT' };
  },
};
function fixture(scheduled = true) {
  const repositories = createInMemoryRepositories({
    assignments: [{ driverId: 'driver_1', busId: 'bus_9', shift: 'MORNING', assignedAt: now, active: true }],
    schedules: scheduled ? [{ busId: 'bus_9', shift: 'MORNING', startTime: '07:30', endTime: '09:30', active: true, updatedAt: now }] : [],
  });
  const services = createDomainServices(repositories);
  const app = createApp({ repositories, services, authVerifier: verifier });
  return { repositories, services, app };
}
function location(tripId: string, recordedAt = now) {
  return { busId: 'bus_9', driverId: 'driver_1', tripId, latitude: 24.58, longitude: 73.71, accuracyMeters: 8, recordedAt };
}

it('requires authentication before exposing fleet, routes, trips, or location', async () => {
  const { app } = fixture();
  for (const path of ['/buses', '/buses/bus_9/live-state', '/buses/bus_9/location', '/drivers', '/routes', '/trips', '/assignments']) {
    await request(app).get(`/api/v1${path}`).expect(401);
  }
  await request(app).get('/health').expect(200);
});

it('selects the next chronological shift after morning ends', async () => {
  vi.setSystemTime(new Date('2026-09-23T04:30:00.000Z')); // 10:00 in Asia/Kolkata
  const repositories = createInMemoryRepositories({
    assignments: [
      { driverId: 'driver_1', busId: 'bus_9', shift: 'MORNING', assignedAt: now, active: true },
      { driverId: 'driver_1', busId: 'bus_10', shift: 'EVENING', assignedAt: now, active: true },
    ],
    schedules: [
      { busId: 'bus_9', shift: 'MORNING', startTime: '07:30', endTime: '09:30', active: true, updatedAt: now },
      { busId: 'bus_10', shift: 'EVENING', startTime: '16:00', endTime: '18:00', active: true, updatedAt: now },
    ],
  });
  const assignment = await createDomainServices(repositories).assignments.getActiveForDriver('driver_1');
  expect(assignment).toMatchObject({ busId: 'bus_10', shift: 'EVENING', autoStartDue: false });
});

it('rejects unscheduled tracking, unknown trips, completed trips, and the wrong driver', async () => {
  const { services, repositories } = fixture();
  await expect(fixture(false).services.trips.startForDriver('user_driver_1', { busId: 'bus_9' })).rejects.toMatchObject({ code: 'BUS_NOT_ASSIGNED' });
  await expect(services.locations.updateFromDriverRealtime(location('trip_unknown'))).rejects.toMatchObject({ code: 'TRIP_NOT_FOUND' });
  const trip = await services.trips.startForDriver('user_driver_1', { busId: 'bus_9' });
  await expect(services.locations.updateFromDriverRealtime({ ...location(trip.tripId), driverId: 'driver_2' })).rejects.toMatchObject({ code: 'TRIP_NOT_ACTIVE' });
  await repositories.trips.complete(trip.tripId, now);
  await expect(services.locations.updateFromDriverRealtime(location(trip.tripId))).rejects.toMatchObject({ code: 'TRIP_NOT_ACTIVE' });
});

it('permits a scheduled start after the start time but before the end time', async () => {
  const { app } = fixture(); // 08:30 IST, inside the 07:30-09:30 window
  const assignment = await request(app).get('/api/v1/drivers/me/assignment').set('Authorization', 'Bearer driver').expect(200);
  expect(assignment.body.data).toMatchObject({ autoStartDue: true, trackingWindowActive: true, scheduleTimeZone: 'Asia/Kolkata' });
  await request(app).post('/api/v1/trips/start').set('Authorization', 'Bearer driver').send({ busId: 'bus_9' }).expect(201);
});

it('changes an upcoming shift to due at the exact start boundary and rejects starts at the end', async () => {
  const { services } = fixture();
  vi.setSystemTime(new Date('2026-09-23T01:59:59Z'));
  expect(await services.assignments.getActiveForDriver('driver_1')).toMatchObject({ autoStartDue: false, trackingWindowActive: false });
  vi.setSystemTime(new Date('2026-09-23T02:00:00Z'));
  expect(await services.assignments.getActiveForDriver('driver_1')).toMatchObject({ autoStartDue: true, trackingWindowActive: true });
  await services.trips.startForDriver('user_driver_1', { busId: 'bus_9' });
  vi.setSystemTime(new Date('2026-09-23T04:00:00Z'));
  expect(await services.assignments.getActiveForDriver('driver_1')).toMatchObject({ autoStartDue: false, trackingWindowActive: false });
  await expect(services.trips.startForDriver('user_driver_1', { busId: 'bus_9' })).rejects.toBeDefined();
});

it('deduplicates retries and prevents older GPS samples replacing newer data', async () => {
  const { repositories } = fixture();
  const events = new LocationEventBus();
  const services = createDomainServices(repositories, events);
  const observed: unknown[] = [];
  events.subscribe((value) => observed.push(value));
  const trip = await services.trips.startForDriver('user_driver_1', { busId: 'bus_9' });
  await Promise.all([
    services.locations.updateFromDriverRealtime(location(trip.tripId)),
    services.locations.updateFromDriverRealtime(location(trip.tripId)),
  ]);
  await services.locations.updateFromDriverRealtime(location(trip.tripId, '2026-09-23T02:59:59.000Z'));
  expect(observed).toHaveLength(1);
  expect((await repositories.currentLocations.findByBusId('bus_9'))?.recordedAt).toBe(now);
});

it('does not mistake yesterday\'s completed trip for today\'s trip', async () => {
  const { services, repositories } = fixture();
  await repositories.trips.create({ tripId: 'trip_yesterday', driverId: 'driver_1', busId: 'bus_9', routeId: 'ROUTE-CURRENT', status: 'COMPLETED', startedAt: '2026-09-22T02:00:00Z', endedAt: '2026-09-22T04:00:00Z', createdByDeviceId: null });
  expect((await services.liveStates.getForBus('bus_9')).tripState).toBe('WAITING_FOR_DRIVER');
});

it('replaces a previous shift\'s abandoned active trip when the new shift starts', async () => {
  const { services, repositories } = fixture();
  await repositories.trips.create({ tripId: 'trip_abandoned', driverId: 'driver_1', busId: 'bus_9', routeId: 'ROUTE-CURRENT', status: 'ACTIVE', startedAt: '2026-09-22T02:00:00Z', endedAt: null, createdByDeviceId: null });
  expect((await services.liveStates.getForBus('bus_9')).tripState).toBe('WAITING_FOR_DRIVER');
  const trip = await services.trips.startForDriver('user_driver_1', { busId: 'bus_9' });
  expect(trip.tripId).not.toBe('trip_abandoned');
  expect((await repositories.trips.findById('trip_abandoned'))?.status).toBe('COMPLETED');
});

it('pushes selected-bus state and hides coordinates at shift end without new GPS', async () => {
  const { app, services } = fixture();
  const trip = await services.trips.startForDriver('user_driver_1', { busId: 'bus_9' });
  await services.locations.updateFromDriverRealtime(location(trip.tripId));
  const server = createServer(app);
  const runtime = attachWebSocketServer(server, { services, authVerifier: verifier });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address() as { port: number };
  const socket = new WebSocket(`ws://127.0.0.1:${address.port}/ws`);
  const states: any[] = [];
  socket.on('message', (raw) => { const frame = JSON.parse(raw.toString()); if (frame.type === 'bus_live_state') states.push(frame.payload); });
  try {
    await new Promise<void>((resolve) => socket.once('open', resolve));
    socket.send(JSON.stringify({ type: 'client_hello', version: 1, messageId: 'hello', sentAt: now, payload: { role: 'STUDENT', authToken: 'student', busId: 'bus_9' } }));
    await waitFor(() => states.length > 0);
    expect(states[0]).toMatchObject({ busId: 'bus_9', tripState: 'TRIP_ACTIVE', locationState: 'LIVE' });
    vi.setSystemTime(new Date('2026-09-23T04:00:00.000Z'));
    await waitFor(() => states.some((state) => state.tripState === 'SHIFT_ENDED'), 6500);
    expect(states.at(-1)).toMatchObject({ location: null, withinShiftWindow: false });
    expect(states.every((state) => state.busId === 'bus_9')).toBe(true);
  } finally {
    socket.terminate();
    await runtime.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}, 10000);

async function waitFor(condition: () => boolean, timeout = 1500) {
  const began = performance.now();
  while (!condition()) {
    if (performance.now() - began > timeout) throw new Error('Expected tracking state was not delivered');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}
