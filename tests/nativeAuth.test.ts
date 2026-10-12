import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app';
import { hashPassword } from '../src/auth/native/password';
import { createInMemoryRepositories } from '../src/repositories/inMemoryRepositories';
import { createDomainServices } from '../src/services/domainServices';

describe('Phase 7B BusBuddy native authentication', () => {
  it('registers a student, returns a short-lived access token, and exposes /students/me', async () => {
    const { app, repositories } = createTestApp();

    const registerResponse = await request(app)
      .post('/api/v1/auth/register')
      .send({
        username: 'Student.Native',
        password: 'correct-horse-42',
        name: 'Native Student',
        busId: 'bus_9',
        routeId: 'ROUTE-CURRENT',
      })
      .expect(201);

    expect(registerResponse.headers['set-cookie']?.[0]).toContain('busbuddy_refresh=');
    expect(registerResponse.body.data).toMatchObject({
      user: {
        username: 'student.native',
        email: null,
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
      email: null,
      busId: 'bus_9',
    });
    const credential = await repositories.authCredentials.findByUserId(registerResponse.body.data.user.userId);
    expect(credential?.passwordHash).not.toBe('correct-horse-42');
    expect(credential?.passwordSalt).toBeTruthy();
    expect(JSON.stringify(registerResponse.body)).not.toContain('passwordHash');
    await request(app).get('/api/v1/admin/users')
      .set('Authorization', `Bearer ${registerResponse.body.data.accessToken}`).expect(403);
  });

  it('registers without email or whitelist, ignores supplied privileges, and rejects case-insensitive duplicates', async () => {
    const { app, repositories } = createTestApp();
    const registered = await request(app).post('/api/v1/auth/register').send({
      username: '  First.Student  ', password: 'chosen-password', role: 'SUPER_ADMIN', mustChangePassword: true,
    }).expect(201);
    expect(registered.body.data.user).toMatchObject({ username: 'first.student', email: null, role: 'STUDENT', mustChangePassword: false });
    expect(registered.body.data.student).toMatchObject({ name: 'first.student', email: null, busId: null });
    expect(registered.body.data.user.userId).toMatch(/^user_/);
    expect(await repositories.studentWhitelist.list()).toEqual([]);
    const conflict = await request(app).post('/api/v1/auth/register').send({ username: 'FIRST.STUDENT', password: 'other-password' }).expect(409);
    expect(conflict.body.error.code).toBe('USERNAME_ALREADY_REGISTERED');
    await request(app).post('/api/v1/auth/register').send({ email: 'no-username@example.edu', password: 'chosen-password' }).expect(400);
  });

  it('keeps existing email-only student accounts working', async () => {
    const { app, repositories } = createTestApp();
    const user = await repositories.users.create({ userId: 'legacy_student', email: 'legacy@example.edu', role: 'STUDENT' });
    await repositories.authCredentials.upsert(await hashPassword(user.userId, 'legacy-password'));
    await repositories.students.create({ studentId: 'legacy_profile', userId: user.userId, name: 'Legacy student' });
    for (const identity of [{ email: 'legacy@example.edu' }, { username: 'LEGACY@example.edu' }]) {
      const response = await request(app).post('/api/v1/auth/login').send({ ...identity, password: 'legacy-password' }).expect(200);
      expect(response.body.data.student.name).toBe('Legacy student');
      expect(response.body.data.user.userId).toBe(user.userId);
    }
  });

  it('blocks banned username accounts, invalidates their session, and allows reactivation', async () => {
    const { app, repositories } = createTestApp();
    const registered = await request(app).post('/api/v1/auth/register').send({ username: 'ban-test', password: 'chosen-password' }).expect(201);
    const userId = registered.body.data.user.userId;
    const services = createDomainServices(repositories);
    await services.admin.updateUserStatus(userId, { status: 'BANNED' });
    await request(app).post('/api/v1/auth/login').send({ username: 'ban-test', password: 'chosen-password' }).expect(401);
    await request(app).get('/api/v1/auth/session').set('Authorization', `Bearer ${registered.body.data.accessToken}`).expect(401);
    await request(app).post('/api/v1/auth/refresh').set('Cookie', registered.headers['set-cookie']).send({}).expect(401);
    await services.admin.updateUserStatus(userId, { status: 'ACTIVE' });
    await request(app).post('/api/v1/auth/login').send({ username: 'ban-test', password: 'chosen-password' }).expect(200);
  });

  it('rate-limits a username across spelling case and whitespace variations', async () => {
    const { app } = createTestApp();
    for (let i = 0; i < 10; i++) {
      await request(app).post('/api/v1/auth/login').send({ username: i % 2 ? ' RATE.TEST ' : 'rate.test', password: 'wrong' }).expect(401);
    }
    await request(app).post('/api/v1/auth/login').send({ username: 'rate.test', password: 'wrong' }).expect(429);
  });

  it('disables administrator-created students but keeps user management available', async () => {
    const { app, repositories } = createTestApp();
    const admin = await repositories.users.create({ userId: 'admin_student_test', email: 'create-admin@example.edu', role: 'SUPER_ADMIN' });
    await repositories.authCredentials.upsert(await hashPassword(admin.userId, 'admin-password'));
    const login = await request(app).post('/api/v1/auth/login').send({ email: admin.email, password: 'admin-password' }).expect(200);
    const auth = `Bearer ${login.body.data.accessToken}`;
    await request(app).post('/api/v1/admin/users/students').set('Authorization', auth)
      .send({ email: 'manual@example.edu', password: 'initial-password', name: 'Manual' }).expect(410);
    expect(await repositories.users.findByEmail('manual@example.edu')).toBeNull();
    await request(app).get('/api/v1/admin/users').set('Authorization', auth).expect(200);
  });

  it('logs in, refreshes a fixed-lifetime session, updates preferences, and logs out', async () => {
    const { app, repositories } = createTestApp();

    await request(app).post('/api/v1/auth/register').send({
      username: 'student.login',
      password: 'correct-horse-42',
      name: 'Login Student',
    });

    const loginResponse = await request(app)
      .post('/api/v1/auth/login')
      .send({ username: 'STUDENT.LOGIN', password: 'correct-horse-42' })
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

    await request(app).post('/api/v1/auth/register').send({
      username: 'student.invalid',
      password: 'correct-horse-42',
      name: 'Invalid Student',
    });

    const response = await request(app)
      .post('/api/v1/auth/login')
      .send({ username: 'student.invalid', password: 'wrong-password' })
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
