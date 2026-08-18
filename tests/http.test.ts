import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { AppError } from '../src/domain/errors';
import { createApp } from '../src/app';
import type { AuthVerifier } from '../src/auth/principal';

describe('HTTP foundation endpoints', () => {
  const app = createApp({ authVerifier: testAuthVerifier });

  it('returns healthy status from GET /health', async () => {
    const response = await request(app).get('/health').expect(200);

    expect(response.body).toMatchObject({
      status: 'ok',
      service: 'busbuddy-backend',
    });
    expect(response.body.serverTime).toEqual(expect.any(String));
  });

  it('returns API metadata from GET /api/v1', async () => {
    const response = await request(app).get('/api/v1').expect(200);

    expect(response.body).toEqual({
      service: 'BusBuddy API',
      version: 'v1',
      status: 'domain-foundation',
    });
  });
});

describe('Phase 3 REST domain endpoints', () => {
  const app = createApp({ authVerifier: testAuthVerifier });

  it('returns canonical bus IDs from GET /api/v1/buses', async () => {
    const response = await request(app).get('/api/v1/buses').expect(200);
    const busIds = response.body.data.map((bus: { busId: string }) => bus.busId);

    expect(busIds).toEqual(['bus_9', 'bus_10', 'bus_11', 'bus_12', 'bus_13']);
    expect(busIds).toContain('bus_9');
    expect(busIds).not.toContain('9');
    expect(busIds).not.toContain('BUS9');
    expect(busIds).not.toContain('Bus 9');
  });

  it('returns open bus selection for an unassigned Driver account', async () => {
    const response = await request(app)
      .get('/api/v1/drivers/me/assignment')
      .set('Authorization', 'Bearer driver-one-token')
      .expect(200);

    expect(response.body.data).toMatchObject({
      driverId: 'driver_1',
      busId: 'bus_9',
      active: true,
      mode: 'OPEN_SELECTION',
      allowedBusIds: ['bus_9', 'bus_10', 'bus_11', 'bus_12', 'bus_13'],
    });
  });

  it('returns one bus by canonical ID', async () => {
    const response = await request(app).get('/api/v1/buses/bus_9').expect(200);

    expect(response.body.data).toMatchObject({
      busId: 'bus_9',
      displayNumber: '9',
      displayName: 'Bus 9',
      active: true,
    });
  });

  it('returns a structured 404 for an unknown bus', async () => {
    const response = await request(app).get('/api/v1/buses/bus_999').expect(404);

    expect(response.body).toEqual({
      error: {
        code: 'BUS_NOT_FOUND',
        message: 'Bus was not found.',
      },
    });
  });

  it('rejects invalid development location coordinates', async () => {
    const response = await request(app)
      .post('/api/v1/dev/buses/bus_9/location')
      .send({
        tripId: 'trip_invalid_location_test',
        latitude: 91,
        longitude: 73.7125,
        accuracyMeters: 8.2,
        speedMetersPerSecond: 9.6,
        headingDegrees: 125.4,
        recordedAt: '2026-08-17T12:30:14.900Z',
      })
      .expect(400);

    expect(response.body.error.code).toBe('INVALID_LOCATION');
  });

  it('accepts a development location and returns it as the latest bus location', async () => {
    const tripResponse = await request(app)
      .post('/api/v1/trips/start')
      .set('Authorization', 'Bearer driver-one-token')
      .send({ busId: 'bus_9' })
      .expect(201);

    const location = {
      tripId: tripResponse.body.data.tripId,
      latitude: 24.5854,
      longitude: 73.7125,
      accuracyMeters: 8.2,
      speedMetersPerSecond: 9.6,
      headingDegrees: 125.4,
      recordedAt: '2026-08-17T12:30:14.900Z',
    };

    const postResponse = await request(app).post('/api/v1/dev/buses/bus_9/location').send(location).expect(201);
    expect(postResponse.body.data).toMatchObject({
      busId: 'bus_9',
      ...location,
      status: 'LIVE',
    });
    expect(postResponse.body.data.receivedAt).toEqual(expect.any(String));

    const getResponse = await request(app).get('/api/v1/buses/bus_9/location').expect(200);
    expect(getResponse.body.data).toMatchObject({
      busId: 'bus_9',
      ...location,
      status: 'LIVE',
    });
  });
});

describe('Phase 7A REST authentication bridge', () => {
  const app = createApp({ authVerifier: testAuthVerifier });

  it('rejects missing Bearer token on authenticated REST endpoint', async () => {
    const response = await request(app).get('/api/v1/auth/me').expect(401);

    expect(response.body.error.code).toBe('AUTH_REQUIRED');
  });

  it('rejects malformed Authorization header', async () => {
    const response = await request(app).get('/api/v1/auth/me').set('Authorization', 'Token abc').expect(401);

    expect(response.body.error.code).toBe('AUTH_INVALID');
  });

  it('rejects invalid verified token', async () => {
    const response = await request(app).get('/api/v1/auth/me').set('Authorization', 'Bearer invalid-token').expect(401);

    expect(response.body.error.code).toBe('AUTH_INVALID');
  });

  it('accepts a verified test identity and returns an internal principal', async () => {
    const response = await request(app).get('/api/v1/auth/me').set('Authorization', 'Bearer student-token').expect(200);

    expect(response.body.data).toEqual({
      subjectId: 'student_test_1',
      provider: 'busbuddy',
      email: 'student@example.edu',
      role: 'STUDENT',
    });
  });
});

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
