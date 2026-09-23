import { createServer } from 'node:http';
import request from 'supertest';
import WebSocket from 'ws';
import { afterEach, describe, expect, it } from 'vitest';
import { AppError } from '../src/domain/errors';
import { createApp } from '../src/app';
import type { AuthVerifier } from '../src/auth/principal';
import type { RealtimeEnvelope } from '../src/types/realtime';
import { attachWebSocketServer, type WebSocketRuntime } from '../src/websocket/server';
import { computeBusRealtimeStatus, createDomainServices } from '../src/services/domainServices';
import { createInMemoryRepositories } from '../src/repositories/inMemoryRepositories';

describe('WebSocket foundation transport', () => {
  let runtime: WebSocketRuntime | null = null;
  let httpServer: ReturnType<typeof createServer> | null = null;

  afterEach(async () => {
    await runtime?.close();
    runtime = null;

    if (httpServer?.listening) {
      await new Promise<void>((resolve, reject) => {
        httpServer?.close((error) => (error ? reject(error) : resolve()));
      });
    }
    httpServer = null;
  });

  it('connects, responds to test ping with pong, and disconnects cleanly', async () => {
    const { wsUrl } = await startTestServer();
    const socket = new WebSocket(`${wsUrl}/ws`);
    const messages: RealtimeEnvelope[] = [];

    socket.on('message', (data) => {
      messages.push(JSON.parse(data.toString()) as RealtimeEnvelope);
    });

    await new Promise<void>((resolve, reject) => {
      socket.once('open', resolve);
      socket.once('error', reject);
    });

    const ping = {
      type: 'ping',
      version: 1,
      messageId: 'test-message-id',
      sentAt: '2026-08-17T00:00:00.000Z',
      payload: {},
    };

    socket.send(JSON.stringify(ping));

    await waitFor(() => messages.some((message) => message.type === 'pong'));
    const pong = messages.find((message) => message.type === 'pong');

    expect(messages.some((message) => message.type === 'connection_ack')).toBe(true);
    expect(pong).toMatchObject({
      type: 'pong',
      version: 1,
      payload: {
        replyTo: 'test-message-id',
      },
    });
    expect(pong?.messageId).toEqual(expect.any(String));
    expect(pong?.sentAt).toEqual(expect.any(String));

    await closeSocket(socket);
    await waitFor(() => runtime?.clients.size === 0);
    expect(runtime?.clients.size).toBe(0);
  });

  it('responds with contract-shaped error for malformed JSON', async () => {
    const { wsUrl } = await startTestServer();
    const socket = new WebSocket(`${wsUrl}/ws`);
    const messages: RealtimeEnvelope[] = [];

    socket.on('message', (data) => {
      messages.push(JSON.parse(data.toString()) as RealtimeEnvelope);
    });

    await new Promise<void>((resolve, reject) => {
      socket.once('open', resolve);
      socket.once('error', reject);
    });

    socket.send('{not-json');

    await waitFor(() => messages.some((message) => message.type === 'error'));
    const error = messages.find((message) => message.type === 'error');

    expect(error).toMatchObject({
      type: 'error',
      version: 1,
      payload: {
        code: 'INVALID_MESSAGE',
        recoverable: true,
      },
    });

    await closeSocket(socket);
  });

  it('broadcasts bus_location when development REST injection updates a location', async () => {
    const { httpUrl, wsUrl } = await startTestServer();
    const socket = new WebSocket(`${wsUrl}/ws`);
    const messages: RealtimeEnvelope[] = [];

    socket.on('message', (data) => {
      messages.push(JSON.parse(data.toString()) as RealtimeEnvelope);
    });

    await new Promise<void>((resolve, reject) => {
      socket.once('open', resolve);
      socket.once('error', reject);
    });

    await waitFor(() => messages.some((message) => message.type === 'connection_ack'));
    socket.send(JSON.stringify(envelope('client_hello', 'student-hello', { role: 'STUDENT', authToken: 'student-token' })));
    await waitFor(() => messages.some((message) => message.type === 'ack'));

    const tripResponse = await request(httpUrl)
      .post('/api/v1/trips/start')
      .set('Authorization', 'Bearer driver-one-token')
      .send({ busId: 'bus_9' })
      .expect(201);

    await request(httpUrl)
      .post('/api/v1/dev/buses/bus_9/location')
      .send({
        tripId: tripResponse.body.data.tripId,
        latitude: 24.5854,
        longitude: 73.7125,
        accuracyMeters: 8.2,
        speedMetersPerSecond: 9.6,
        headingDegrees: 125.4,
        recordedAt: '2026-08-17T12:30:14.900Z',
      })
      .expect(201);

    await waitFor(() => messages.some((message) => message.type === 'bus_location'));
    const busLocation = messages.find((message) => message.type === 'bus_location');

    expect(busLocation).toMatchObject({
      type: 'bus_location',
      version: 1,
      payload: {
        busId: 'bus_9',
        tripId: tripResponse.body.data.tripId,
        latitude: 24.5854,
        longitude: 73.7125,
        accuracyMeters: 8.2,
        speedMetersPerSecond: 9.6,
        headingDegrees: 125.4,
        recordedAt: '2026-08-17T12:30:14.900Z',
        status: 'LIVE',
      },
    });
    expect(busLocation?.payload).not.toHaveProperty('driverId');

    await closeSocket(socket);
  });

  it('registers a valid Driver client', async () => {
    const { wsUrl } = await startTestServer();
    const socket = new WebSocket(`${wsUrl}/ws`);
    const messages: RealtimeEnvelope[] = [];

    socket.on('message', (data) => {
      messages.push(JSON.parse(data.toString()) as RealtimeEnvelope);
    });

    await openSocket(socket);
    socket.send(
      JSON.stringify(
        envelope('client_hello', 'driver-hello', {
          role: 'DRIVER',
          authToken: 'driver-one-token',
          driverId: 'driver_1',
          busId: 'bus_9',
        }),
      ),
    );

    await waitFor(() => messages.some((message) => message.type === 'ack'));
    expect(messages.find((message) => message.type === 'ack')).toMatchObject({
      payload: {
        acknowledgedMessageId: 'driver-hello',
        role: 'DRIVER',
        driverId: 'driver_1',
        busId: 'bus_9',
        subjectId: 'user_driver_1',
      },
    });

    await closeSocket(socket);
  });

  it('rejects a Driver client trying to claim a bus outside the active Admin assignment', async () => {
    const { wsUrl } = await startTestServer();
    const socket = new WebSocket(`${wsUrl}/ws`);
    const messages: RealtimeEnvelope[] = [];

    socket.on('message', (data) => {
      messages.push(JSON.parse(data.toString()) as RealtimeEnvelope);
    });

    await openSocket(socket);
    socket.send(
      JSON.stringify(
        envelope('client_hello', 'any-active-bus', {
          role: 'DRIVER',
          authToken: 'driver-one-token',
          driverId: 'driver_1',
          busId: 'bus_12',
        }),
      ),
    );

    await waitFor(() => messages.some((message) => message.type === 'error'));
    expect(messages.find((message) => message.type === 'error')).toMatchObject({
      payload: {
        code: 'BUS_NOT_ASSIGNED',
      },
    });

    await closeSocket(socket);
  });

  it('accepts Driver location_update, updates repository, and broadcasts to Student clients', async () => {
    const { httpUrl, wsUrl } = await startTestServer('trip_android_test_1');
    const student = new WebSocket(`${wsUrl}/ws`);
    const driver = new WebSocket(`${wsUrl}/ws`);
    const studentMessages: RealtimeEnvelope[] = [];
    const driverMessages: RealtimeEnvelope[] = [];

    student.on('message', (data) => {
      studentMessages.push(JSON.parse(data.toString()) as RealtimeEnvelope);
    });
    driver.on('message', (data) => {
      driverMessages.push(JSON.parse(data.toString()) as RealtimeEnvelope);
    });

    await Promise.all([openSocket(student), openSocket(driver)]);

    student.send(JSON.stringify(envelope('client_hello', 'student-hello', { role: 'STUDENT', authToken: 'student-token' })));
    driver.send(
      JSON.stringify(
        envelope('client_hello', 'driver-hello', {
          role: 'DRIVER',
          authToken: 'driver-one-token',
          driverId: 'driver_1',
          busId: 'bus_9',
        }),
      ),
    );

    await waitFor(() => studentMessages.some((message) => message.type === 'ack'));
    await waitFor(() => driverMessages.some((message) => message.type === 'ack'));

    driver.send(
      JSON.stringify(
        envelope('location_update', 'location-message', {
          busId: 'bus_9',
          driverId: 'driver_1',
          tripId: 'trip_android_test_1',
          latitude: 24.5854,
          longitude: 73.7125,
          accuracyMeters: 8.2,
          speedMetersPerSecond: 9.6,
          headingDegrees: 125.4,
          recordedAt: '2026-08-17T12:30:14.900Z',
        }),
      ),
    );

    await waitFor(() => driverMessages.some((message) => message.type === 'ack' && message.payload.acknowledgedMessageId === 'location-message'));
    await waitFor(() => studentMessages.some((message) => message.type === 'bus_location'));

    const busLocation = studentMessages.find((message) => message.type === 'bus_location');
    expect(busLocation).toMatchObject({
      type: 'bus_location',
      version: 1,
      payload: {
        busId: 'bus_9',
        tripId: 'trip_android_test_1',
        latitude: 24.5854,
        longitude: 73.7125,
        accuracyMeters: 8.2,
        speedMetersPerSecond: 9.6,
        headingDegrees: 125.4,
        recordedAt: '2026-08-17T12:30:14.900Z',
        status: 'LIVE',
      },
    });
    expect(busLocation?.payload).not.toHaveProperty('driverId');

    const locationResponse = await request(httpUrl).get('/api/v1/buses/bus_9/location').set('Authorization', 'Bearer student-token').expect(200);
    expect(locationResponse.body.data).toMatchObject({
      busId: 'bus_9',
      tripId: 'trip_android_test_1',
      latitude: 24.5854,
      longitude: 73.7125,
      status: 'LIVE',
    });

    await closeSocket(driver);
    await closeSocket(student);
  });

  it('accepts authenticated Driver REST location upload and broadcasts to Student clients', async () => {
    const { httpUrl, wsUrl } = await startTestServer('trip_android_rest_1');
    const student = new WebSocket(`${wsUrl}/ws`);
    const studentMessages: RealtimeEnvelope[] = [];

    student.on('message', (data) => {
      studentMessages.push(JSON.parse(data.toString()) as RealtimeEnvelope);
    });

    await openSocket(student);
    student.send(JSON.stringify(envelope('client_hello', 'student-hello', { role: 'STUDENT', authToken: 'student-token' })));
    await waitFor(() => studentMessages.some((message) => message.type === 'ack'));

    await request(httpUrl)
      .post('/api/v1/drivers/me/location')
      .set('Authorization', 'Bearer driver-one-token')
      .send({
        busId: 'bus_9',
        tripId: 'trip_android_rest_1',
        latitude: 24.5854,
        longitude: 73.7125,
        accuracyMeters: 8.2,
        speedMetersPerSecond: 9.6,
        headingDegrees: 125.4,
        recordedAt: '2026-08-17T12:30:14.900Z',
      })
      .expect(201);

    await waitFor(() => studentMessages.some((message) => message.type === 'bus_location'));
    expect(studentMessages.find((message) => message.type === 'bus_location')).toMatchObject({
      payload: {
        busId: 'bus_9',
        tripId: 'trip_android_rest_1',
        latitude: 24.5854,
        longitude: 73.7125,
        status: 'LIVE',
      },
    });

    const locationResponse = await request(httpUrl).get('/api/v1/buses/bus_9/location').set('Authorization', 'Bearer student-token').expect(200);
    expect(locationResponse.body.data).toMatchObject({
      busId: 'bus_9',
      tripId: 'trip_android_rest_1',
      latitude: 24.5854,
      longitude: 73.7125,
      status: 'LIVE',
    });

    await closeSocket(student);
  });

  it('rejects invalid Driver coordinates without closing the server', async () => {
    const { wsUrl } = await startTestServer();
    const socket = new WebSocket(`${wsUrl}/ws`);
    const messages: RealtimeEnvelope[] = [];

    socket.on('message', (data) => {
      messages.push(JSON.parse(data.toString()) as RealtimeEnvelope);
    });

    await openSocket(socket);
    socket.send(
      JSON.stringify(
        envelope('client_hello', 'driver-hello', {
          role: 'DRIVER',
          authToken: 'driver-two-token',
          driverId: 'driver_2',
          busId: 'bus_10',
        }),
      ),
    );
    await waitFor(() => messages.some((message) => message.type === 'ack'));

    socket.send(
      JSON.stringify(
        envelope('location_update', 'invalid-location', {
          busId: 'bus_10',
          driverId: 'driver_2',
          tripId: 'trip_android_test_2',
          latitude: 91,
          longitude: 73.7125,
          accuracyMeters: 8.2,
          recordedAt: '2026-08-17T12:30:14.900Z',
        }),
      ),
    );

    await waitFor(() => messages.some((message) => message.type === 'error'));
    expect(messages.find((message) => message.type === 'error')).toMatchObject({
      payload: {
        code: 'INVALID_LOCATION',
      },
    });
    expect(runtime?.clients.size).toBe(1);

    await closeSocket(socket);
  });

  it('rejects non-canonical Driver bus IDs', async () => {
    const { wsUrl } = await startTestServer();
    const socket = new WebSocket(`${wsUrl}/ws`);
    const messages: RealtimeEnvelope[] = [];

    socket.on('message', (data) => {
      messages.push(JSON.parse(data.toString()) as RealtimeEnvelope);
    });

    await openSocket(socket);
    socket.send(
      JSON.stringify(
        envelope('client_hello', 'bad-bus-id', {
          role: 'DRIVER',
          authToken: 'driver-two-token',
          driverId: 'driver_2',
          busId: '9',
        }),
      ),
    );

    await waitFor(() => messages.some((message) => message.type === 'error'));
    expect(messages.find((message) => message.type === 'error')).toMatchObject({
      payload: {
        code: 'INVALID_LOCATION',
      },
    });

    await closeSocket(socket);
  });

  it('rejects unauthenticated Driver location_update before client_hello authentication', async () => {
    const { wsUrl } = await startTestServer();
    const socket = new WebSocket(`${wsUrl}/ws`);
    const messages: RealtimeEnvelope[] = [];

    socket.on('message', (data) => {
      messages.push(JSON.parse(data.toString()) as RealtimeEnvelope);
    });

    await openSocket(socket);
    socket.send(
      JSON.stringify(
        envelope('location_update', 'unauthenticated-location', {
          busId: 'bus_9',
          driverId: 'driver_1',
          tripId: 'trip_android_test_3',
          latitude: 24.5854,
          longitude: 73.7125,
          accuracyMeters: 8.2,
          recordedAt: '2026-08-17T12:30:14.900Z',
        }),
      ),
    );

    await waitFor(() => messages.some((message) => message.type === 'error'));
    expect(messages.find((message) => message.type === 'error')).toMatchObject({
      payload: {
        code: 'AUTH_REQUIRED',
      },
    });

    await closeSocket(socket);
  });

  it('rejects client_hello with missing or invalid auth token', async () => {
    const { wsUrl } = await startTestServer();
    const socket = new WebSocket(`${wsUrl}/ws`);
    const messages: RealtimeEnvelope[] = [];

    socket.on('message', (data) => {
      messages.push(JSON.parse(data.toString()) as RealtimeEnvelope);
    });

    await openSocket(socket);
    socket.send(JSON.stringify(envelope('client_hello', 'missing-token', { role: 'STUDENT' })));

    await waitFor(() => messages.some((message) => message.type === 'error'));
    expect(messages.find((message) => message.type === 'error')).toMatchObject({
      payload: {
        code: 'AUTH_REQUIRED',
      },
    });

    socket.send(JSON.stringify(envelope('client_hello', 'invalid-token', { role: 'STUDENT', authToken: 'invalid-token' })));

    await waitFor(() => messages.filter((message) => message.type === 'error').length >= 2);
    expect(messages.filter((message) => message.type === 'error')[1]).toMatchObject({
      payload: {
        code: 'AUTH_INVALID',
      },
    });

    await closeSocket(socket);
  });

  it('rejects Driver registration when verified identity does not match driverId', async () => {
    const { wsUrl } = await startTestServer();
    const socket = new WebSocket(`${wsUrl}/ws`);
    const messages: RealtimeEnvelope[] = [];

    socket.on('message', (data) => {
      messages.push(JSON.parse(data.toString()) as RealtimeEnvelope);
    });

    await openSocket(socket);
    socket.send(
      JSON.stringify(
        envelope('client_hello', 'mismatch', {
          role: 'DRIVER',
          authToken: 'student-token',
          driverId: 'driver_1',
          busId: 'bus_9',
        }),
      ),
    );

    await waitFor(() => messages.some((message) => message.type === 'error'));
    expect(messages.find((message) => message.type === 'error')).toMatchObject({
      payload: {
        code: 'FORBIDDEN',
      },
    });

    await closeSocket(socket);
  });

  it('cleans up connection registration after disconnect', async () => {
    const { wsUrl } = await startTestServer();
    const socket = new WebSocket(`${wsUrl}/ws`);

    await openSocket(socket);
    expect(runtime?.clients.size).toBe(1);
    expect(runtime?.connections.size).toBe(1);

    await closeSocket(socket);
    await waitFor(() => runtime?.clients.size === 0 && runtime?.connections.size === 0);

    expect(runtime?.clients.size).toBe(0);
    expect(runtime?.connections.size).toBe(0);
  });

  it('computes LIVE, STALE, and OFFLINE from current-location freshness', () => {
    const nowMs = Date.parse('2026-08-17T12:01:01.000Z');

    expect(computeBusRealtimeStatus('2026-08-17T12:01:00.000Z', nowMs)).toBe('LIVE');
    expect(computeBusRealtimeStatus('2026-08-17T12:00:45.000Z', nowMs)).toBe('STALE');
    expect(computeBusRealtimeStatus('2026-08-17T12:00:00.000Z', nowMs)).toBe('OFFLINE');
  });

  async function startTestServer(tripId?: string): Promise<{ httpUrl: string; wsUrl: string }> {
    const repositories = createInMemoryRepositories({
      schedules: ['bus_9', 'bus_10'].map((busId) => ({ busId, shift: 'MORNING', startTime: '00:00', endTime: '23:59', active: true, updatedAt: new Date().toISOString() })),
      assignments: [
        {
          driverId: 'driver_1',
          busId: 'bus_9',
          shift: 'MORNING',
          assignedAt: '2026-08-17T00:00:00.000Z',
          active: true,
        },
        {
          driverId: 'driver_2',
          busId: 'bus_10',
          shift: 'MORNING',
          assignedAt: '2026-08-17T00:00:00.000Z',
          active: true,
        },
      ],
    });
    const services = createDomainServices(repositories);
    // Realtime writes require a real, active trip, just like the Android app creates.
    if (tripId) {
      await repositories.trips.create({ tripId, busId: 'bus_9', driverId: 'driver_1', routeId: 'ROUTE-CURRENT', status: 'ACTIVE', startedAt: new Date().toISOString(), endedAt: null, createdByDeviceId: null });
    }
    httpServer = createServer(createApp({ authVerifier: testAuthVerifier, repositories, services }));
    runtime = attachWebSocketServer(httpServer, { authVerifier: testAuthVerifier, services });

    await new Promise<void>((resolve) => {
      httpServer?.listen(0, '127.0.0.1', resolve);
    });

    const address = httpServer.address();
    if (!address || typeof address === 'string') {
      throw new Error('Test server did not bind to a TCP port.');
    }

    const host = `127.0.0.1:${address.port}`;

    return {
      httpUrl: `http://${host}`,
      wsUrl: `ws://${host}`,
    };
  }
});

function envelope(type: string, messageId: string, payload: Record<string, unknown>) {
  return {
    type,
    version: 1,
    messageId,
    sentAt: '2026-08-17T00:00:00.000Z',
    payload,
  };
}

const testAuthVerifier: AuthVerifier = {
  async verifyIdToken(token) {
    if (token === 'student-token') {
      return { subjectId: 'student_test_1', provider: 'busbuddy', email: 'student@example.edu', role: 'STUDENT' };
    }
    if (token === 'driver-one-token') {
      return { subjectId: 'user_driver_1', provider: 'busbuddy', email: 'driver1@busbuddy.local', role: 'DRIVER' };
    }
    if (token === 'driver-two-token') {
      return { subjectId: 'user_driver_2', provider: 'busbuddy', email: 'driver2@busbuddy.local', role: 'DRIVER' };
    }
    throw new AppError(401, 'AUTH_INVALID', 'Authentication token is invalid or expired.');
  },
};

async function openSocket(socket: WebSocket): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    socket.once('open', resolve);
    socket.once('error', reject);
  });
}

async function waitFor(assertion: () => boolean, timeoutMs = 1500): Promise<void> {
  const startedAt = Date.now();

  while (!assertion()) {
    if (Date.now() - startedAt > timeoutMs) {
      throw new Error('Timed out waiting for condition.');
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

async function closeSocket(socket: WebSocket): Promise<void> {
  if (socket.readyState === WebSocket.CLOSED) return;

  await new Promise<void>((resolve) => {
    socket.once('close', resolve);
    socket.close();
  });
}
