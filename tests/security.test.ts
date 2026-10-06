import { createServer } from 'node:http';
import { createHmac } from 'node:crypto';
import { env } from '../src/config/env';
import request from 'supertest';
import WebSocket from 'ws';
import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app';
import { createAccessToken, verifyAccessToken } from '../src/auth/native/tokens';
import type { AuthVerifier } from '../src/auth/principal';
import { createInMemoryRepositories } from '../src/repositories/inMemoryRepositories';
import { createDomainServices } from '../src/services/domainServices';
import { attachWebSocketServer } from '../src/websocket/server';
import { createEnvelope } from '../src/websocket/protocol';
import { errorHandler } from '../src/middleware/errorHandler';

function createSecurityTestApp() {
  const repositories = createInMemoryRepositories({
    schedules: [
      { busId: 'bus_9', shift: 'MORNING', startTime: '00:00', endTime: '23:59', active: true, updatedAt: new Date().toISOString() },
    ],
    assignments: [
      { driverId: 'driver_1', busId: 'bus_9', shift: 'MORNING', assignedAt: new Date().toISOString(), active: true },
      { driverId: 'driver_2', busId: 'bus_10', shift: 'MORNING', assignedAt: new Date().toISOString(), active: true },
    ],
  });

  const services = createDomainServices(repositories);

  const authVerifier: AuthVerifier = {
    async verifyIdToken(token) {
      if (token === 'student-token') {
        return { subjectId: 'student_user_1', provider: 'busbuddy', email: 'student@example.edu', role: 'STUDENT', sessionId: 'sess_student' };
      }
      if (token === 'driver-one-token') {
        return { subjectId: 'user_driver_1', provider: 'busbuddy', email: 'driver1@busbuddy.local', role: 'DRIVER', sessionId: 'sess_driver1' };
      }
      if (token === 'driver-two-token') {
        return { subjectId: 'user_driver_2', provider: 'busbuddy', email: 'driver2@busbuddy.local', role: 'DRIVER', sessionId: 'sess_driver2' };
      }
      if (token === 'sub-admin-token') {
        return { subjectId: 'user_sub_admin_1', provider: 'busbuddy', email: 'subadmin@example.edu', role: 'SUB_ADMIN', sessionId: 'sess_subadmin' };
      }
      if (token === 'super-admin-token') {
        return { subjectId: 'user_admin_test', provider: 'busbuddy', email: 'superadmin@example.edu', role: 'SUPER_ADMIN', sessionId: 'sess_superadmin' };
      }
      // If token looks like a real JWT, verify it using verifyAccessToken
      try {
        const payload = verifyAccessToken(token);
        return {
          subjectId: payload.sub,
          provider: 'busbuddy',
          email: payload.email,
          role: payload.role,
          sessionId: payload.sid,
        };
      } catch {
        const err = new Error('Authentication token is invalid or expired.');
        (err as unknown as { statusCode: number; code: string }).statusCode = 401;
        (err as unknown as { statusCode: number; code: string }).code = 'AUTH_INVALID';
        throw err;
      }
    },
  };

  const app = createApp({ repositories, services, authVerifier });
  return { app, repositories, services, authVerifier };
}

describe('Security & Vulnerability Testing Suite', () => {
  describe('JWT Cryptographic Integrity & Token Security', () => {
    it('generates and verifies valid native access tokens', () => {
      const token = createAccessToken({
        userId: 'user_123',
        role: 'STUDENT',
        email: 'student@example.edu',
        sessionId: 'session_123',
      });

      const payload = verifyAccessToken(token);
      expect(payload.sub).toBe('user_123');
      expect(payload.role).toBe('STUDENT');
      expect(payload.email).toBe('student@example.edu');
      expect(payload.iss).toBe('busbuddy');
    });

    it('rejects tampered tokens where payload has been modified', () => {
      const token = createAccessToken({
        userId: 'user_123',
        role: 'STUDENT',
        email: 'student@example.edu',
        sessionId: 'session_123',
      });

      const [header, payload, signature] = token.split('.');
      // Tamper payload to elevate role to SUPER_ADMIN
      const parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
      parsed.role = 'SUPER_ADMIN';
      const tamperedPayload = Buffer.from(JSON.stringify(parsed)).toString('base64url');
      const tamperedToken = `${header}.${tamperedPayload}.${signature}`;

      expect(() => verifyAccessToken(tamperedToken)).toThrow();
    });

    it('rejects tokens with forged/invalid signatures', () => {
      const token = createAccessToken({
        userId: 'user_123',
        role: 'STUDENT',
        email: 'student@example.edu',
        sessionId: 'session_123',
      });

      const [header, payload] = token.split('.');
      const forgedToken = `${header}.${payload}.forged_signature_xyz`;
      expect(() => verifyAccessToken(forgedToken)).toThrow();
    });

    it('rejects algorithm confusion attacks (e.g. alg: none)', () => {
      const evilHeader = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url');
      const evilPayload = Buffer.from(
        JSON.stringify({
          sub: 'user_attacker',
          role: 'SUPER_ADMIN',
          sid: 'session_evil',
          email: 'attacker@evil.com',
          iat: Math.floor(Date.now() / 1000),
          exp: Math.floor(Date.now() / 1000) + 3600,
          iss: 'busbuddy',
        }),
      ).toString('base64url');

      const attackToken = `${evilHeader}.${evilPayload}.`;
      expect(() => verifyAccessToken(attackToken)).toThrow();
    });

    it('rejects expired tokens', () => {
      const expiredPayload = {
        sub: 'user_123',
        role: 'STUDENT',
        sid: 'session_123',
        email: 'student@example.edu',
        iat: Math.floor(Date.now() / 1000) - 7200,
        exp: Math.floor(Date.now() / 1000) - 3600, // Expired 1 hour ago
        iss: 'busbuddy',
        jti: 'test_jti',
      };
      const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
      const payload = Buffer.from(JSON.stringify(expiredPayload)).toString('base64url');
      const unsigned = `${header}.${payload}`;
      const signature = createHmac('sha256', env.jwtSecret).update(unsigned).digest('base64url');
      expect(() => verifyAccessToken(`${unsigned}.${signature}`)).toThrow();
    });
  });

  describe('Authorization & Privilege Escalation (RBAC & IDOR)', () => {
    it('rejects unauthenticated requests to protected API endpoints with 401', async () => {
      const { app } = createSecurityTestApp();

      const protectedRoutes = [
        ['get', '/api/v1/buses'],
        ['get', '/api/v1/drivers'],
        ['get', '/api/v1/trips'],
        ['get', '/api/v1/admin/dashboard'],
        ['get', '/api/v1/students/me'],
        ['get', '/api/v1/drivers/me'],
        ['post', '/api/v1/trips/start'],
      ] as const;

      for (const [method, path] of protectedRoutes) {
        const res = await request(app)[method](path);
        expect(res.status).toBe(401);
      }
    });

    it('prevents students from accessing driver-only endpoints', async () => {
      const { app } = createSecurityTestApp();

      // Student tries to start a trip
      const startRes = await request(app)
        .post('/api/v1/trips/start')
        .set('Authorization', 'Bearer student-token')
        .send({ busId: 'bus_9' });
      expect(startRes.status).toBe(403);
      expect(startRes.body.error.code).toBe('DRIVER_ROLE_REQUIRED');

      // Student tries to push GPS location
      const locRes = await request(app)
        .post('/api/v1/drivers/me/location')
        .set('Authorization', 'Bearer student-token')
        .send({ busId: 'bus_9', tripId: 'trip_1', latitude: 24.58, longitude: 73.71, accuracyMeters: 5, recordedAt: new Date().toISOString() });
      expect(locRes.status).toBe(403);
      expect(locRes.body.error.code).toBe('DRIVER_ROLE_REQUIRED');
    });

    it('prevents students and drivers from accessing admin-only endpoints', async () => {
      const { app } = createSecurityTestApp();

      // Student accessing admin dashboard
      const studentRes = await request(app)
        .get('/api/v1/admin/dashboard')
        .set('Authorization', 'Bearer student-token');
      expect(studentRes.status).toBe(403);
      expect(studentRes.body.error.code).toBe('ADMIN_ROLE_REQUIRED');

      // Driver accessing admin users list
      const driverRes = await request(app)
        .get('/api/v1/admin/users')
        .set('Authorization', 'Bearer driver-one-token');
      expect(driverRes.status).toBe(403);
      expect(driverRes.body.error.code).toBe('SUPER_ADMIN_ROLE_REQUIRED');
    });

    it('prevents sub-admins from performing super-admin operations (privilege escalation check)', async () => {
      const { app } = createSecurityTestApp();

      // Sub-admin attempts to view users list
      const viewUsersRes = await request(app)
        .get('/api/v1/admin/users')
        .set('Authorization', 'Bearer sub-admin-token');
      expect(viewUsersRes.status).toBe(403);
      expect(viewUsersRes.body.error.code).toBe('SUPER_ADMIN_ROLE_REQUIRED');

      // Sub-admin attempts to create a bus
      const createBusRes = await request(app)
        .post('/api/v1/admin/buses')
        .set('Authorization', 'Bearer sub-admin-token')
        .send({ displayNumber: '42' });
      expect(createBusRes.status).toBe(403);
      expect(createBusRes.body.error.code).toBe('SUPER_ADMIN_ROLE_REQUIRED');
    });

    it('prevents IDOR: driver cannot stop another driver active trip', async () => {
      const { app } = createSecurityTestApp();

      // Driver 1 starts trip
      const startRes = await request(app)
        .post('/api/v1/trips/start')
        .set('Authorization', 'Bearer driver-one-token')
        .send({ busId: 'bus_9' })
        .expect(201);
      const tripId = startRes.body.data.tripId;

      // Driver 2 attempts to stop Driver 1's trip
      const stopRes = await request(app)
        .post(`/api/v1/trips/${tripId}/stop`)
        .set('Authorization', 'Bearer driver-two-token');
      expect(stopRes.status).toBe(403);
      expect(stopRes.body.error.code).toBe('FORBIDDEN');
    });

    it('prevents driver from updating location for unassigned bus', async () => {
      const { app } = createSecurityTestApp();

      // Driver 2 is assigned to bus_10, attempts to push location for bus_9
      const res = await request(app)
        .post('/api/v1/drivers/me/location')
        .set('Authorization', 'Bearer driver-two-token')
        .send({
          busId: 'bus_9',
          tripId: 'trip_123',
          latitude: 24.58,
          longitude: 73.71,
          accuracyMeters: 5,
          recordedAt: new Date().toISOString(),
        });
      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe('BUS_NOT_ASSIGNED');
    });
  });

  describe('Input Validation & Malicious Payloads', () => {
    it('rejects out-of-bounds and invalid GPS coordinates', async () => {
      const { app } = createSecurityTestApp();

      const startRes = await request(app)
        .post('/api/v1/trips/start')
        .set('Authorization', 'Bearer driver-one-token')
        .send({ busId: 'bus_9' })
        .expect(201);
      const tripId = startRes.body.data.tripId;

      const invalidPayloads = [
        { latitude: 95.0, longitude: 73.71 },   // lat > 90
        { latitude: -91.0, longitude: 73.71 },  // lat < -90
        { latitude: 24.58, longitude: 185.0 },  // lng > 180
        { latitude: 24.58, longitude: -190.0 }, // lng < -180
        { latitude: 'invalid', longitude: 73.71 },
        { latitude: null, longitude: 73.71 },
      ];

      for (const payload of invalidPayloads) {
        const res = await request(app)
          .post('/api/v1/drivers/me/location')
          .set('Authorization', 'Bearer driver-one-token')
          .send({
            busId: 'bus_9',
            tripId,
            accuracyMeters: 5,
            recordedAt: new Date().toISOString(),
            ...payload,
          });
        expect(res.status).toBe(400);
        expect(res.body.error.code).toBe('INVALID_LOCATION');
      }
    });

    it('rejects non-canonical and path-traversal bus IDs', async () => {
      const { app } = createSecurityTestApp();

      const maliciousBusIds = [
        '9',
        'BUS9',
        'bus_../../etc/passwd',
        'bus_9;DROP TABLE users;',
        'bus_<script>',
        'bus_invalid_name',
      ];

      for (const busId of maliciousBusIds) {
        const res = await request(app)
          .get(`/api/v1/buses/${encodeURIComponent(busId)}`)
          .set('Authorization', 'Bearer student-token');
        expect(res.status).toBe(400);
        expect(res.body.error.code).toBe('INVALID_BUS_ID');
      }
    });

    it('rejects password below minimum length (8 characters)', async () => {
      const { app, repositories } = createSecurityTestApp();
      await repositories.studentWhitelist.upsertMany(['shortpw@example.edu'], 'user_admin_test');

      const res = await request(app)
        .post('/api/v1/auth/register')
        .send({
          email: 'shortpw@example.edu',
          password: 'short',
          name: 'Short Password Student',
        });
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('INVALID_PASSWORD');
    });

    it('rejects malformed email format during registration', async () => {
      const { app } = createSecurityTestApp();

      const invalidEmails = [
        'notanemail',
        '@missinguser.com',
        'spaces in@email.com',
        'test@.com',
      ];

      for (const email of invalidEmails) {
        const res = await request(app)
          .post('/api/v1/auth/register')
          .send({
            email,
            password: 'strong-password-123',
            name: 'Invalid Email Student',
          });
        expect(res.status).toBe(400);
        expect(res.body.error.code).toBe('INVALID_EMAIL');
      }
    });
  });

  describe('WebSocket Transport Security', () => {
    it('rejects unauthenticated location_update over WebSocket', async () => {
      const { app, services, authVerifier } = createSecurityTestApp();
      const httpServer = createServer(app);
      const wsRuntime = attachWebSocketServer(httpServer, { authVerifier, services });

      await new Promise<void>((resolve) => httpServer.listen(0, resolve));
      const port = (httpServer.address() as { port: number }).port;

      try {
        const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
        await new Promise<void>((resolve) => ws.once('open', resolve));

        const responsePromise = new Promise<{ code: string }>((resolve) => {
          ws.on('message', (data) => {
            const msg = JSON.parse(data.toString());
            if (msg.type === 'error') resolve(msg.payload);
          });
        });

        // Send location_update without doing client_hello authentication
        ws.send(
          JSON.stringify(
            createEnvelope('location_update', {
              busId: 'bus_9',
              driverId: 'driver_1',
              tripId: 'trip_1',
              latitude: 24.58,
              longitude: 73.71,
              accuracyMeters: 5,
              recordedAt: new Date().toISOString(),
            }),
          ),
        );

        const error = await responsePromise;
        expect(error.code).toBe('AUTH_REQUIRED');
        ws.close();
      } finally {
        await wsRuntime.close();
        await new Promise<void>((resolve) => httpServer.close(() => resolve()));
      }
    });

    it('rejects client_hello with invalid authentication token', async () => {
      const { app, services, authVerifier } = createSecurityTestApp();
      const httpServer = createServer(app);
      const wsRuntime = attachWebSocketServer(httpServer, { authVerifier, services });

      await new Promise<void>((resolve) => httpServer.listen(0, resolve));
      const port = (httpServer.address() as { port: number }).port;

      try {
        const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
        await new Promise<void>((resolve) => ws.once('open', resolve));

        const responsePromise = new Promise<{ code: string }>((resolve) => {
          ws.on('message', (data) => {
            const msg = JSON.parse(data.toString());
            if (msg.type === 'error') resolve(msg.payload);
          });
        });

        ws.send(
          JSON.stringify(
            createEnvelope('client_hello', {
              role: 'STUDENT',
              authToken: 'completely-invalid-token',
            }),
          ),
        );

        const error = await responsePromise;
        expect(error.code).toBe('AUTH_INVALID');
        ws.close();
      } finally {
        await wsRuntime.close();
        await new Promise<void>((resolve) => httpServer.close(() => resolve()));
      }
    });

    it('rejects student attempting to register as DRIVER on WebSocket', async () => {
      const { app, services, authVerifier } = createSecurityTestApp();
      const httpServer = createServer(app);
      const wsRuntime = attachWebSocketServer(httpServer, { authVerifier, services });

      await new Promise<void>((resolve) => httpServer.listen(0, resolve));
      const port = (httpServer.address() as { port: number }).port;

      try {
        const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
        await new Promise<void>((resolve) => ws.once('open', resolve));

        const responsePromise = new Promise<{ code: string }>((resolve) => {
          ws.on('message', (data) => {
            const msg = JSON.parse(data.toString());
            if (msg.type === 'error') resolve(msg.payload);
          });
        });

        // Student token with DRIVER role claim
        ws.send(
          JSON.stringify(
            createEnvelope('client_hello', {
              role: 'DRIVER',
              authToken: 'student-token',
              driverId: 'driver_1',
              busId: 'bus_9',
            }),
          ),
        );

        const error = await responsePromise;
        expect(error.code).toBe('FORBIDDEN');
        ws.close();
      } finally {
        await wsRuntime.close();
        await new Promise<void>((resolve) => httpServer.close(() => resolve()));
      }
    });

    it('enforces backpressure / message flood limit (>32 messages)', async () => {
      const { app, services, authVerifier } = createSecurityTestApp();
      const httpServer = createServer(app);
      const wsRuntime = attachWebSocketServer(httpServer, { authVerifier, services });

      await new Promise<void>((resolve) => httpServer.listen(0, resolve));
      const port = (httpServer.address() as { port: number }).port;

      try {
        const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
        await new Promise<void>((resolve) => ws.once('open', resolve));

        const closePromise = new Promise<{ code: number; reason: string }>((resolve) => {
          ws.on('close', (code, reason) => resolve({ code, reason: reason.toString() }));
        });

        // Flood 40 messages rapidly
        for (let i = 0; i < 40; i++) {
          ws.send(JSON.stringify(createEnvelope('ping', {})));
        }

        const closeResult = await closePromise;
        expect(closeResult.code).toBe(1008);
      } finally {
        await wsRuntime.close();
        await new Promise<void>((resolve) => httpServer.close(() => resolve()));
      }
    });
  });

  describe('Error Sanitization & Information Leakage', () => {
    it('masks internal server error details in production mode', () => {
      const req = {} as any;
      let responseBody: any = null;
      const res = {
        status(code: number) {
          expect(code).toBe(500);
          return {
            json(body: unknown) {
              responseBody = body;
            },
          };
        },
      } as any;

      // Simulate unhandled internal database/system error
      const sensitiveError = new Error('Database password failed: host 192.168.1.50:5432');
      errorHandler(sensitiveError, req, res, () => {});

      expect(responseBody.error.code).toBe('SERVER_ERROR');
      expect(responseBody.error.message).toBe('Internal server error.');
    });
  });
});
