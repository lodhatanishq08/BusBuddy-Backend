import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app';
import { hashPassword } from '../src/auth/native/password';
import { createInMemoryRepositories } from '../src/repositories/inMemoryRepositories';
import { createDomainServices } from '../src/services/domainServices';

describe('Phase 7B BusBuddy native authentication', () => {
  it('registers a student, returns a short-lived access token, and exposes /students/me', async () => {
    const { app, repositories } = createTestApp();
    await repositories.studentWhitelist.upsertMany(['student.native@example.edu'], 'user_admin_test');

    const registerResponse = await request(app)
      .post('/api/v1/auth/register')
      .send({
        email: 'student.native@example.edu',
        password: 'correct-horse-42',
        name: 'Native Student',
        busId: 'bus_9',
        routeId: 'ROUTE-CURRENT',
      })
      .expect(201);

    expect(registerResponse.headers['set-cookie']?.[0]).toContain('busbuddy_refresh=');
    expect(registerResponse.body.data).toMatchObject({
      user: {
        email: 'student.native@example.edu',
        role: 'STUDENT',
      },
      student: {
        name: 'Native Student',
        busId: 'bus_9',
        routeId: 'ROUTE-CURRENT',
      },
      accessTokenExpiresInSeconds: expect.any(Number),
    });
    expect(registerResponse.body.data.accessToken).toEqual(expect.any(String));
    expect(registerResponse.body.data.refreshToken).toBeUndefined();

    const profileResponse = await request(app)
      .get('/api/v1/students/me')
      .set('Authorization', `Bearer ${registerResponse.body.data.accessToken}`)
      .expect(200);

    expect(profileResponse.body.data).toMatchObject({
      name: 'Native Student',
      email: 'student.native@example.edu',
      busId: 'bus_9',
    });
  });

  it('logs in, refreshes a fixed-lifetime session, updates preferences, and logs out', async () => {
    const { app, repositories } = createTestApp();
    await repositories.studentWhitelist.upsertMany(['student.login@example.edu'], 'user_admin_test');

    await request(app).post('/api/v1/auth/register').send({
      email: 'student.login@example.edu',
      password: 'correct-horse-42',
      name: 'Login Student',
    });

    const loginResponse = await request(app)
      .post('/api/v1/auth/login')
      .send({ email: 'student.login@example.edu', password: 'correct-horse-42' })
      .expect(200);
    const cookie = loginResponse.headers['set-cookie'];
    const accessToken = loginResponse.body.data.accessToken;

    const updateResponse = await request(app)
      .patch('/api/v1/students/me/preferences')
      .set('Authorization', `Bearer ${accessToken}`)
      .send({
        busId: 'bus_10',
        routeId: 'ROUTE-CURRENT',
        stopAlias: 'Gate',
        customPin: { lat: 24.58, lng: 73.71 },
      })
      .expect(200);

    expect(updateResponse.body.data).toMatchObject({
      busId: 'bus_10',
      stopAlias: 'Gate',
      customPin: { lat: 24.58, lng: 73.71 },
    });

    const refreshResponse = await request(app).post('/api/v1/auth/refresh').set('Cookie', cookie).send({}).expect(200);
    expect(refreshResponse.body.data.accessToken).toEqual(expect.any(String));
    expect(refreshResponse.body.data.accessToken).not.toBe(accessToken);
    const parallel = await Promise.all([0, 1].map(() => request(app).post('/api/v1/auth/refresh').set('Cookie', cookie).send({}).expect(200)));
    expect(parallel[0].body.data.refreshTokenExpiresAt).toBe(loginResponse.body.data.refreshTokenExpiresAt);
    const restored = await request(app).get('/api/v1/auth/session').set('Authorization', `Bearer ${accessToken}`).expect(200);
    expect(restored.body.data.student.stopAlias).toBe('Gate');
    expect(restored.body.data.refreshToken).toBeUndefined();

    await request(app)
      .post('/api/v1/auth/logout')
      .set('Authorization', `Bearer ${refreshResponse.body.data.accessToken}`)
      .set('Cookie', refreshResponse.headers['set-cookie'])
      .send({})
      .expect(204);
    await request(app).get('/api/v1/auth/session').set('Authorization', `Bearer ${accessToken}`).expect(401);
    await request(app).post('/api/v1/auth/refresh').set('Cookie', cookie).send({}).expect(401);
  });

  it('returns refresh token in the body only for Driver Android clients', async () => {
    const { app } = createTestApp();

    const response = await request(app)
      .post('/api/v1/auth/login')
      .set('X-BusBuddy-Client', 'driver-android')
      .send({ email: 'driver1@busbuddy.local', password: 'ChangeMeDriver1!' })
      .expect(200);

    expect(response.body.data).toMatchObject({
      user: {
        email: 'driver1@busbuddy.local',
        role: 'DRIVER',
      },
      driver: {
        driverId: 'driver_1',
      },
      refreshToken: expect.any(String),
    });
  });

  it('logs in an Admin account through native authentication', async () => {
    const { app, repositories } = createTestApp();
    const admin = await repositories.users.create({
      userId: 'user_admin_test',
      email: 'admin.native@example.edu',
      role: 'SUPER_ADMIN',
    });
    await repositories.authCredentials.upsert(await hashPassword(admin.userId, 'admin-horse-42'));

    const loginResponse = await request(app)
      .post('/api/v1/auth/login')
      .send({ email: 'admin.native@example.edu', password: 'admin-horse-42' })
      .expect(200);

    expect(loginResponse.body.data).toMatchObject({
      user: {
        email: 'admin.native@example.edu',
        role: 'SUPER_ADMIN',
      },
      accessToken: expect.any(String),
    });
    expect(loginResponse.body.data.student).toBeUndefined();
    expect(loginResponse.body.data.driver).toBeUndefined();

    const meResponse = await request(app)
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${loginResponse.body.data.accessToken}`)
      .expect(200);

    expect(meResponse.body.data).toMatchObject({
      email: 'admin.native@example.edu',
      role: 'SUPER_ADMIN',
    });
  });

  it('rejects wrong passwords without creating a session', async () => {
    const { app, repositories } = createTestApp();
    await repositories.studentWhitelist.upsertMany(['student.invalid@example.edu'], 'user_admin_test');

    await request(app).post('/api/v1/auth/register').send({
      email: 'student.invalid@example.edu',
      password: 'correct-horse-42',
      name: 'Invalid Student',
    });

    const response = await request(app)
      .post('/api/v1/auth/login')
      .send({ email: 'student.invalid@example.edu', password: 'wrong-password' })
      .expect(401);

    expect(response.body.error.code).toBe('AUTH_INVALID');
  });
});

function createTestApp() {
  const repositories = createInMemoryRepositories();
  const services = createDomainServices(repositories);
  return {
    app: createApp({ repositories, services }),
    repositories,
  };
}
