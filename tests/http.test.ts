import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { AppError } from '../src/domain/errors';
import { createApp } from '../src/app';
import type { AuthVerifier } from '../src/auth/principal';
import { createDomainServices } from '../src/services/domainServices';
import { createInMemoryRepositories } from '../src/repositories/inMemoryRepositories';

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
  const app = createAssignedTestApp();

  it('returns canonical bus IDs from GET /api/v1/buses', async () => {
    const response = await request(app).get('/api/v1/buses').set('Authorization', 'Bearer student-token').expect(200);
    const busIds = response.body.data.map((bus: { busId: string }) => bus.busId);

    expect(busIds).toEqual(['bus_9', 'bus_10', 'bus_11', 'bus_12', 'bus_13']);
    expect(busIds).toContain('bus_9');
    expect(busIds).not.toContain('9');
    expect(busIds).not.toContain('BUS9');
    expect(busIds).not.toContain('Bus 9');
  });

  it('rejects bus selection when a Driver has no active Admin assignment', async () => {
    const unassignedApp = createApp({ authVerifier: testAuthVerifier });
    const response = await request(app)
      .get('/api/v1/drivers/me/assignment')
      .set('Authorization', 'Bearer driver-one-token')
      .expect(200);

    expect(response.body.data).toMatchObject({
      driverId: 'driver_1',
      busId: 'bus_9',
      active: true,
    });

    const missingResponse = await request(unassignedApp)
      .get('/api/v1/drivers/me/assignment')
      .set('Authorization', 'Bearer driver-one-token')
      .expect(404);

    expect(missingResponse.body.error.code).toBe('ASSIGNMENT_NOT_FOUND');
  });

  it('returns schedule timing state with the Driver assignment', async () => {
    const scheduledApp = createApp({
      authVerifier: testAuthVerifier,
      repositories: createInMemoryRepositories({
        assignments: [
          {
            driverId: 'driver_1',
            busId: 'bus_9',
            shift: 'MORNING',
            assignedAt: '2026-08-17T00:00:00.000Z',
            active: true,
          },
        ],
        schedules: [
          {
            busId: 'bus_9',
            shift: 'MORNING',
            startTime: '00:00',
            endTime: '23:59',
            active: true,
            updatedAt: '2026-08-17T00:00:00.000Z',
          },
        ],
      }),
    });

    const response = await request(scheduledApp)
      .get('/api/v1/drivers/me/assignment')
      .set('Authorization', 'Bearer driver-one-token')
      .expect(200);

    expect(response.body.data).toMatchObject({
      driverId: 'driver_1',
      busId: 'bus_9',
      shift: 'MORNING',
      scheduleStartTime: '00:00',
      scheduleEndTime: '23:59',
      scheduleActive: true,
      autoStartDue: true,
      trackingWindowActive: true,
      scheduleTimeZone: 'Asia/Kolkata',
    });
    expect(response.body.data.serverTime).toEqual(expect.any(String));
  });

  it('distinguishes an assigned bus with an inactive schedule from a missing assignment', async () => {
    const scheduledOffApp = createApp({
      authVerifier: testAuthVerifier,
      repositories: createInMemoryRepositories({
        assignments: [
          {
            driverId: 'driver_1',
            busId: 'bus_9',
            shift: 'MORNING',
            assignedAt: '2026-08-17T00:00:00.000Z',
            active: true,
          },
        ],
        schedules: [
          {
            busId: 'bus_9',
            shift: 'MORNING',
            startTime: null,
            endTime: null,
            active: false,
            updatedAt: '2026-08-17T00:00:00.000Z',
          },
        ],
      }),
    });

    const response = await request(scheduledOffApp)
      .get('/api/v1/drivers/me/assignment')
      .set('Authorization', 'Bearer driver-one-token')
      .expect(409);

    expect(response.body.error.code).toBe('SHIFT_SCHEDULE_INACTIVE');
  });

  it('returns one bus by canonical ID', async () => {
    const response = await request(app).get('/api/v1/buses/bus_9').set('Authorization', 'Bearer student-token').expect(200);

    expect(response.body.data).toMatchObject({
      busId: 'bus_9',
      displayNumber: '9',
      displayName: 'Bus 9',
      active: true,
    });
  });

  it('returns a structured 404 for an unknown bus', async () => {
    const response = await request(app).get('/api/v1/buses/bus_999').set('Authorization', 'Bearer student-token').expect(404);

    expect(response.body).toEqual({
      error: {
        code: 'BUS_NOT_FOUND',
        message: 'Bus was not found.',
      },
    });
  });

  it('rejects trip start when a Driver has no active Admin assignment', async () => {
    const unassignedApp = createApp({ authVerifier: testAuthVerifier });

    const response = await request(unassignedApp)
      .post('/api/v1/trips/start')
      .set('Authorization', 'Bearer driver-one-token')
      .send({ busId: 'bus_9' })
      .expect(403);

    expect(response.body.error.code).toBe('BUS_NOT_ASSIGNED');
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

    const getResponse = await request(app).get('/api/v1/buses/bus_9/location').set('Authorization', 'Bearer student-token').expect(200);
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

describe('Admin operations', () => {
  const app = createAssignedTestApp();

  it('requires Admin role for Admin dashboard', async () => {
    const response = await request(app)
      .get('/api/v1/admin/dashboard')
      .set('Authorization', 'Bearer student-token')
      .expect(403);

    expect(response.body.error.code).toBe('ADMIN_ROLE_REQUIRED');
  });

  it('creates buses, drivers, schedules, and activates shift presets', async () => {
    const busResponse = await request(app)
      .post('/api/v1/admin/buses')
      .set('Authorization', 'Bearer admin-token')
      .send({ displayNumber: '14' })
      .expect(201);

    expect(busResponse.body.data).toMatchObject({
      busId: 'bus_14',
      displayName: 'Bus 14',
    });

    const driverResponse = await request(app)
      .post('/api/v1/admin/drivers')
      .set('Authorization', 'Bearer admin-token')
      .send({ displayName: 'New Driver', email: 'new.driver@example.edu', password: 'new-driver-password' })
      .expect(201);

    const driverId = driverResponse.body.data.driverId;
    expect(driverResponse.body.data).toMatchObject({
      displayName: 'New Driver',
      active: true,
    });

    await request(app)
      .patch('/api/v1/admin/schedules')
      .set('Authorization', 'Bearer admin-token')
      .send({
        shift: 'MORNING',
        schedules: [
          { busId: 'bus_9', startTime: '07:30', endTime: '09:30' },
          { busId: 'bus_14', startTime: '07:45', endTime: '09:45' },
        ],
      })
      .expect(200);

    const presetResponse = await request(app)
      .post('/api/v1/admin/assignment-presets')
      .set('Authorization', 'Bearer admin-token')
      .send({
        name: 'Morning Main',
        shift: 'MORNING',
        matches: [{ busId: 'bus_14', driverId }],
      })
      .expect(201);

    const presetId = presetResponse.body.data.presetId;
    await request(app)
      .post(`/api/v1/admin/assignment-presets/${presetId}/activate`)
      .set('Authorization', 'Bearer admin-token')
      .send({})
      .expect(200);

    const dashboardResponse = await request(app)
      .get('/api/v1/admin/dashboard')
      .set('Authorization', 'Bearer admin-token')
      .expect(200);

    expect(dashboardResponse.body.data.presets.find((preset: { presetId: string }) => preset.presetId === presetId)).toMatchObject({
      active: true,
      shift: 'MORNING',
    });
    expect(dashboardResponse.body.data.assignments).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          driverId,
          busId: 'bus_14',
          shift: 'MORNING',
          active: true,
        }),
      ]),
    );
    expect(dashboardResponse.body.data.schedules).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          busId: 'bus_9',
          shift: 'MORNING',
          startTime: null,
          endTime: null,
          active: false,
        }),
      ]),
    );
  });

  it.each([false, true])('removes deleted drivers from assignment choices (trip history: %s)', async (hasHistory) => {
    const repositories = createInMemoryRepositories();
    const services = createDomainServices(repositories);
    const deletedDriver = await repositories.drivers.findById('driver_1');
    if (hasHistory) {
      await repositories.trips.create({
        tripId: 'trip_deleted-driver', busId: 'bus_9', driverId: 'driver_1', routeId: 'ROUTE-CURRENT',
        status: 'COMPLETED', startedAt: '2026-08-17T07:30:00.000Z', endedAt: '2026-08-17T09:30:00.000Z',
      });
    }
    const stalePreset = await services.admin.createPreset({
      name: 'Old preset', shift: 'MORNING', matches: [{ busId: 'bus_9', driverId: 'driver_1' }],
    });
    const validPreset = await services.admin.createPreset({
      name: 'Current preset', shift: 'MORNING', matches: [{ busId: 'bus_10', driverId: 'driver_2' }],
    });
    await services.admin.activatePreset('user_admin_test', validPreset.presetId);
    const previousAssignments = await repositories.assignments.list();
    const testApp = createApp({ authVerifier: testAuthVerifier, repositories });

    await request(testApp).delete(`/api/v1/admin/users/${deletedDriver!.userId}`)
      .set('Authorization', 'Bearer admin-token').expect(200);
    const dashboard = await request(testApp).get('/api/v1/admin/dashboard')
      .set('Authorization', 'Bearer admin-token').expect(200);
    expect(dashboard.body.data.drivers.map((driver: { driverId: string }) => driver.driverId)).toEqual(['driver_2']);
    const drivers = await request(testApp).get('/api/v1/drivers')
      .set('Authorization', 'Bearer admin-token').expect(200);
    expect(drivers.body.data).toEqual(dashboard.body.data.drivers);

    await request(testApp).post('/api/v1/admin/assignment-presets')
      .set('Authorization', 'Bearer admin-token')
      .send({ name: 'Stale browser selection', shift: 'MORNING', matches: stalePreset.matches }).expect(404);
    await request(testApp).patch(`/api/v1/admin/assignment-presets/${stalePreset.presetId}`)
      .set('Authorization', 'Bearer admin-token')
      .send({ name: 'Edited stale selection', shift: 'MORNING', matches: stalePreset.matches }).expect(404);
    await request(testApp).post(`/api/v1/admin/assignment-presets/${stalePreset.presetId}/activate`)
      .set('Authorization', 'Bearer admin-token').send({}).expect(404);
    expect(await repositories.assignmentPresets.findById(validPreset.presetId)).toMatchObject({ active: true });
    expect(await repositories.assignments.list()).toEqual(previousAssignments);
    expect(await repositories.trips.findById('trip_deleted-driver')).toEqual(hasHistory ? expect.objectContaining({ driverId: 'driver_1' }) : null);
    expect(await repositories.drivers.findById('driver_1')).toEqual(hasHistory ? deletedDriver : null);
  });

  it('excludes driver profiles orphaned before this update without requiring another deletion', async () => {
    const repositories = createInMemoryRepositories();
    await repositories.users.deleteById('user_driver_1');
    await repositories.drivers.create({ driverId: 'orphan-driver', userId: null, displayName: 'Historical driver' });
    const services = createDomainServices(repositories);
    expect((await services.admin.dashboard()).drivers.map((driver) => driver.driverId)).toEqual(['driver_2']);
  });

  it('allows only Super Admins to manage users and student whitelist', async () => {
    await request(app)
      .get('/api/v1/admin/users')
      .set('Authorization', 'Bearer sub-admin-token')
      .expect(403);

    const adminResponse = await request(app)
      .post('/api/v1/admin/users/admins')
      .set('Authorization', 'Bearer admin-token')
      .send({ email: 'ops.admin@example.edu', password: 'ops-password-42', role: 'SUB_ADMIN' })
      .expect(201);

    expect(adminResponse.body.data).toMatchObject({
      email: 'ops.admin@example.edu',
      role: 'SUB_ADMIN',
      mustChangePassword: true,
      status: 'ACTIVE',
    });

    await request(app)
      .post('/api/v1/admin/student-whitelist')
      .set('Authorization', 'Bearer admin-token')
      .send({ emails: ['allowed.student@example.edu'] })
      .expect(201);

    const usersResponse = await request(app)
      .get('/api/v1/admin/users?role=SUB_ADMIN')
      .set('Authorization', 'Bearer admin-token')
      .expect(200);

    expect(usersResponse.body.data).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          email: 'ops.admin@example.edu',
          role: 'SUB_ADMIN',
        }),
      ]),
    );

    await request(app)
      .delete(`/api/v1/admin/users/${adminResponse.body.data.userId}`)
      .set('Authorization', 'Bearer admin-token')
      .expect(200);

    const afterDeleteResponse = await request(app)
      .get('/api/v1/admin/users?role=SUB_ADMIN')
      .set('Authorization', 'Bearer admin-token')
      .expect(200);

    expect(afterDeleteResponse.body.data).not.toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          email: 'ops.admin@example.edu',
        }),
      ]),
    );
  });

  it('lets Sub-Admins update schedules but not create buses', async () => {
    await request(app)
      .patch('/api/v1/admin/schedules')
      .set('Authorization', 'Bearer sub-admin-token')
      .send({
        shift: 'EVENING',
        schedules: [{ busId: 'bus_9', startTime: '16:00', endTime: '18:00' }],
      })
      .expect(200);

    await request(app)
      .post('/api/v1/admin/buses')
      .set('Authorization', 'Bearer sub-admin-token')
      .send({ displayNumber: '15' })
      .expect(403);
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
    if (token === 'admin-token') {
      return { subjectId: 'user_admin_test', provider: 'busbuddy', email: 'admin@example.edu', role: 'ADMIN' };
    }
    if (token === 'sub-admin-token') {
      return { subjectId: 'user_sub_admin_test', provider: 'busbuddy', email: 'subadmin@example.edu', role: 'SUB_ADMIN' };
    }
    throw new AppError(401, 'AUTH_INVALID', 'Authentication token is invalid or expired.');
  },
};

function createAssignedTestApp() {
  const repositories = createInMemoryRepositories({
    schedules: [{ busId: 'bus_9', shift: 'MORNING', startTime: '00:00', endTime: '23:59', active: true, updatedAt: new Date().toISOString() }],
    assignments: [
      {
        driverId: 'driver_1',
        busId: 'bus_9',
        shift: 'MORNING',
        assignedAt: '2026-08-17T00:00:00.000Z',
        active: true,
      },
    ],
  });
  return createApp({
    authVerifier: testAuthVerifier,
    repositories,
    services: createDomainServices(repositories),
  });
}
