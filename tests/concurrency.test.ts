import { createServer } from 'node:http';
import request from 'supertest';
import WebSocket from 'ws';
import { describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app';
import type { AuthVerifier } from '../src/auth/principal';
import { createInMemoryRepositories } from '../src/repositories/inMemoryRepositories';
import { createDomainServices } from '../src/services/domainServices';
import { LocationEventBus } from '../src/services/locationEvents';
import { attachWebSocketServer } from '../src/websocket/server';
import { createEnvelope } from '../src/websocket/protocol';
import { createNativeAuthService } from '../src/auth/native/nativeAuthService';

function createConcurrencyApp() {
  const repositories = createInMemoryRepositories({
    schedules: [
      { busId: 'bus_9', shift: 'MORNING', startTime: '00:00', endTime: '23:59', active: true, updatedAt: new Date().toISOString() },
      { busId: 'bus_10', shift: 'MORNING', startTime: '00:00', endTime: '23:59', active: true, updatedAt: new Date().toISOString() },
    ],
    assignments: [
      { driverId: 'driver_1', busId: 'bus_9', shift: 'MORNING', assignedAt: new Date().toISOString(), active: true },
      { driverId: 'driver_2', busId: 'bus_9', shift: 'MORNING', assignedAt: new Date().toISOString(), active: true },
    ],
  });
  const eventBus = new LocationEventBus();
  const services = createDomainServices(repositories, eventBus);
  const authVerifier: AuthVerifier = {
    async verifyIdToken(token) {
      if (token === 'driver-one-token') {
        return { subjectId: 'user_driver_1', provider: 'busbuddy', email: 'driver1@busbuddy.local', role: 'DRIVER', sessionId: 'sess_1' };
      }
      if (token === 'driver-two-token') {
        return { subjectId: 'user_driver_2', provider: 'busbuddy', email: 'driver2@busbuddy.local', role: 'DRIVER', sessionId: 'sess_2' };
      }
      if (token === 'student-token') {
        return { subjectId: 'student_user_1', provider: 'busbuddy', email: 'student1@example.edu', role: 'STUDENT', sessionId: 'sess_3' };
      }
      // Fall back to native auth verification for real tokens
      return testNativeVerifier(repositories).verifyIdToken(token);
    },
  };
  const app = createApp({
    repositories,
    services,
    authVerifier,
  });
  return { app, repositories, services, eventBus, authVerifier };
}

function testNativeVerifier(repositories: ReturnType<typeof createInMemoryRepositories>): AuthVerifier {
  const service = createNativeAuthService({
    users: repositories.users,
    credentials: repositories.authCredentials,
    sessions: repositories.authSessions,
    students: repositories.students,
    drivers: repositories.drivers,
    studentWhitelist: repositories.studentWhitelist,
  });
  return service.createVerifier();
}

describe('Concurrency Testing Suite', () => {
  describe('Trip Management Concurrency', () => {
    it('handles simultaneous double trip-start requests idempotently without creating duplicate active trips', async () => {
      const { app, repositories } = createConcurrencyApp();

      // Driver 1 sends 10 concurrent requests to start the trip for bus_9
      const requests = Array.from({ length: 10 }, () =>
        request(app)
          .post('/api/v1/trips/start')
          .set('Authorization', 'Bearer driver-one-token')
          .send({ busId: 'bus_9', deviceId: 'phone_alpha' }),
      );

      const responses = await Promise.all(requests);

      // All responses should succeed (200 or 201)
      for (const res of responses) {
        expect([200, 201]).toContain(res.status);
      }

      // All should return the exact same tripId
      const tripIds = responses.map((res) => res.body.data.tripId);
      const uniqueTripIds = new Set(tripIds);
      expect(uniqueTripIds.size).toBe(1);

      // Verify repository contains only ONE active trip for bus_9
      const allTrips = await repositories.trips.list();
      const activeTripsForBus9 = allTrips.filter((t) => t.busId === 'bus_9' && t.status === 'ACTIVE');
      expect(activeTripsForBus9).toHaveLength(1);
    });

    it('rejects a second driver attempting to start a trip on an already active bus concurrently', async () => {
      const { app, repositories } = createConcurrencyApp();

      // Driver 1 and Driver 2 attempt to start trip on bus_9 concurrently
      const [res1, res2] = await Promise.all([
        request(app)
          .post('/api/v1/trips/start')
          .set('Authorization', 'Bearer driver-one-token')
          .send({ busId: 'bus_9' }),
        request(app)
          .post('/api/v1/trips/start')
          .set('Authorization', 'Bearer driver-two-token')
          .send({ busId: 'bus_9' }),
      ]);

      const statuses = [res1.status, res2.status];
      // One driver must succeed (201), the other must receive conflict (409)
      expect(statuses).toContain(201);
      expect(statuses).toContain(409);

      // Verify only 1 active trip exists in the repository
      const allTrips = await repositories.trips.list();
      const activeTrips = allTrips.filter((t) => t.busId === 'bus_9' && t.status === 'ACTIVE');
      expect(activeTrips).toHaveLength(1);
    });
  });

  describe('Location Update Concurrency', () => {
    it('serializes 25 concurrent location updates and maintains monotonic ordering', async () => {
      const { app, repositories, eventBus } = createConcurrencyApp();

      // Start a trip first
      const tripRes = await request(app)
        .post('/api/v1/trips/start')
        .set('Authorization', 'Bearer driver-one-token')
        .send({ busId: 'bus_9' })
        .expect(201);
      const tripId = tripRes.body.data.tripId;

      const baseTime = Date.now();
      const emittedLocations: string[] = [];
      eventBus.subscribe((loc) => emittedLocations.push(loc.recordedAt));

      // Send 25 concurrent location updates with ascending recordedAt timestamps
      const updates = Array.from({ length: 25 }, (_, i) => {
        const recordedAt = new Date(baseTime + i * 1000).toISOString();
        return request(app)
          .post('/api/v1/drivers/me/location')
          .set('Authorization', 'Bearer driver-one-token')
          .send({
            busId: 'bus_9',
            tripId,
            latitude: 24.5 + i * 0.001,
            longitude: 73.7 + i * 0.001,
            accuracyMeters: 5,
            recordedAt,
          });
      });

      const responses = await Promise.all(updates);
      for (const res of responses) {
        expect(res.status).toBe(201);
      }

      // Check current location in repo: should be the latest timestamp (24 seconds ahead)
      const latestLocation = await repositories.currentLocations.findByBusId('bus_9');
      expect(latestLocation).not.toBeNull();
      const expectedLatestIso = new Date(baseTime + 24 * 1000).toISOString();
      expect(latestLocation?.recordedAt).toBe(expectedLatestIso);

      // Now send an older out-of-order GPS packet concurrently with a newer one
      const [olderRes, newerRes] = await Promise.all([
        request(app)
          .post('/api/v1/drivers/me/location')
          .set('Authorization', 'Bearer driver-one-token')
          .send({
            busId: 'bus_9',
            tripId,
            latitude: 24.1,
            longitude: 73.1,
            accuracyMeters: 5,
            recordedAt: new Date(baseTime - 10000).toISOString(),
          }),
        request(app)
          .post('/api/v1/drivers/me/location')
          .set('Authorization', 'Bearer driver-one-token')
          .send({
            busId: 'bus_9',
            tripId,
            latitude: 24.9,
            longitude: 73.9,
            accuracyMeters: 5,
            recordedAt: new Date(baseTime + 30000).toISOString(),
          }),
      ]);

      expect(olderRes.status).toBe(201);
      expect(newerRes.status).toBe(201);

      // The latest location must NOT be the older out-of-order packet
      const finalLocation = await repositories.currentLocations.findByBusId('bus_9');
      expect(finalLocation?.recordedAt).toBe(new Date(baseTime + 30000).toISOString());
    });
  });

  describe('Student Registration Concurrency', () => {
    it('prevents duplicate student registration when multiple concurrent requests use the same email', async () => {
      const { app, repositories } = createConcurrencyApp();
      const email = 'concurrency.student@example.edu';
      await repositories.studentWhitelist.upsertMany([email], 'user_admin_test');

      // 5 concurrent registration attempts for the same email
      const attempts = Array.from({ length: 5 }, (_, i) =>
        request(app)
          .post('/api/v1/auth/register')
          .send({
            email,
            password: 'strong-password-123',
            name: `Student Concurrent ${i}`,
            busId: 'bus_9',
          }),
      );

      const responses = await Promise.all(attempts);
      const statuses = responses.map((r) => r.status);

      // Exactly ONE request must succeed with 201
      const createdCount = statuses.filter((s) => s === 201).length;
      expect(createdCount).toBe(1);

      // The rest must be rejected with 409 Conflict (EMAIL_ALREADY_REGISTERED)
      const conflictCount = statuses.filter((s) => s === 409).length;
      expect(conflictCount).toBe(4);

      // Exactly one user should exist with that email
      const user = await repositories.users.findByEmail(email);
      expect(user).not.toBeNull();
      const allUsers = await repositories.users.list();
      const matchingUsers = allUsers.filter((u) => u.email.toLowerCase() === email);
      expect(matchingUsers).toHaveLength(1);
    });
  });

  describe('Session Refresh Concurrency', () => {
    it('allows concurrent refresh requests on the same session without revoking or corrupting the session', async () => {
      const { app, repositories } = createConcurrencyApp();
      const email = 'refresh.concurrent@example.edu';
      await repositories.studentWhitelist.upsertMany([email], 'user_admin_test');

      const registerRes = await request(app)
        .post('/api/v1/auth/register')
        .send({ email, password: 'password-12345', name: 'Refresh Student' })
        .expect(201);

      const refreshCookie = registerRes.headers['set-cookie'];
      expect(refreshCookie).toBeDefined();

      // 10 concurrent requests to /api/v1/auth/refresh (simulating multiple tabs refreshing at once)
      const refreshRequests = Array.from({ length: 10 }, () =>
        request(app).post('/api/v1/auth/refresh').set('Cookie', refreshCookie).send({}),
      );

      const responses = await Promise.all(refreshRequests);

      // All 10 must succeed with 200
      for (const res of responses) {
        expect(res.status).toBe(200);
        expect(res.body.data.accessToken).toBeDefined();
      }

      // Verify that all returned access tokens are valid and usable
      for (const res of responses) {
        const token = res.body.data.accessToken;
        const profileRes = await request(app)
          .get('/api/v1/students/me')
          .set('Authorization', `Bearer ${token}`)
          .expect(200);
        expect(profileRes.body.data.email).toBe(email);
      }
    });
  });

  describe('WebSocket Concurrency & Connection Stress', () => {
    it('handles concurrent WebSocket connections and simultaneous handshakes cleanly', async () => {
      const { app, repositories, services, authVerifier } = createConcurrencyApp();
      const httpServer = createServer(app);
      const wsRuntime = attachWebSocketServer(httpServer, { authVerifier, services });

      await new Promise<void>((resolve) => httpServer.listen(0, resolve));
      const port = (httpServer.address() as { port: number }).port;

      const clientCount = 8;
      const sockets: WebSocket[] = [];

      try {
        // Connect 8 clients simultaneously
        const connectPromises = Array.from({ length: clientCount }, () => {
          return new Promise<WebSocket>((resolve, reject) => {
            const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
            ws.once('open', () => resolve(ws));
            ws.once('error', reject);
            sockets.push(ws);
          });
        });

        await Promise.all(connectPromises);
        expect(wsRuntime.clients.size).toBe(clientCount);

        // Perform concurrent client_hello authentication on all 8 sockets
        const authPromises = sockets.map((ws, i) => {
          return new Promise<void>((resolve, reject) => {
            ws.on('message', (data) => {
              const msg = JSON.parse(data.toString());
              if (msg.type === 'ack') resolve();
            });
            ws.on('error', reject);
            ws.send(
              JSON.stringify(
                createEnvelope('client_hello', {
                  role: 'STUDENT',
                  authToken: 'student-token',
                  busId: i % 2 === 0 ? 'bus_9' : 'bus_10',
                }),
              ),
            );
          });
        });

        await Promise.all(authPromises);

        // Verify all 8 connections are registered on the server
        expect(wsRuntime.connections.size).toBe(clientCount);
        for (const ctx of wsRuntime.connections.values()) {
          expect(ctx.role).toBe('STUDENT');
          expect(ctx.principal).not.toBeNull();
        }

        // Concurrently close all sockets
        const closePromises = sockets.map(
          (ws) =>
            new Promise<void>((resolve) => {
              ws.once('close', () => resolve());
              ws.close();
            }),
        );

        await Promise.all(closePromises);

        // Verify clean cleanup on server
        await vi.waitFor(() => {
          expect(wsRuntime.clients.size).toBe(0);
          expect(wsRuntime.connections.size).toBe(0);
        });
      } finally {
        await wsRuntime.close();
        await new Promise<void>((resolve) => httpServer.close(() => resolve()));
      }
    });
  });
});
