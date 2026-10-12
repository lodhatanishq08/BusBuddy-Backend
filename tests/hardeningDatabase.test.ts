import { readFile, readdir } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import type { Pool } from 'pg';
import { beforeAll, afterAll, expect, it } from 'vitest';
import { createPostgresRepositories } from '../src/repositories/postgres/postgresRepositories';
import { createNativeAuthService } from '../src/auth/native/nativeAuthService';
import { createDomainServices } from '../src/services/domainServices';
import { LocationEventBus } from '../src/services/locationEvents';
import { PostgresRateLimitRepository } from '../src/repositories/postgres/rateLimits';

// PGlite has one connection. This pool adapter reserves it until release so
// concurrent test callers cannot accidentally interleave separate transactions.
const db = new PGlite();
let tail = Promise.resolve();
let failSql: RegExp | undefined;
const statements: string[] = [];
const execute = async (sql: string, params?: unknown[]) => {
  statements.push(sql);
  if (failSql?.test(sql)) { failSql = undefined; throw new Error('Injected persistence failure'); }
  const result = await db.query(sql, params);
  return { rows: result.rows, rowCount: result.affectedRows || result.rows.length };
};
const connect = async () => {
  const previous = tail;
  let release!: () => void;
  tail = new Promise<void>(resolve => { release = resolve; });
  await previous;
  return { query: execute, release };
};
const pool = { connect, query: async (sql: string, params?: unknown[]) => {
  const client = await connect();
  try { return await client.query(sql, params); } finally { client.release(); }
} } as unknown as Pool;
const repositories = createPostgresRepositories(pool);
const auth = createNativeAuthService(repositories);

beforeAll(async () => {
  for (const file of (await readdir('migrations')).filter(f => f.endsWith('.sql')).sort()) {
    if (file === '008_student_usernames.sql') await db.exec("INSERT INTO users(user_id,email,role) VALUES ('legacy','legacy@example.test','STUDENT')");
    await db.exec(await readFile(`migrations/${file}`, 'utf8'));
  }
  await db.exec(`
    INSERT INTO users(user_id,email,role) VALUES ('admin','admin@example.test','SUPER_ADMIN'), ('driver_user','driver@example.test','DRIVER');
    INSERT INTO routes(route_id,name) VALUES ('route','Test route');
    INSERT INTO buses(bus_id,display_number,display_name,route_id) VALUES ('bus_9','9','Test bus','route');
    INSERT INTO drivers(driver_id,user_id,display_name) VALUES ('driver','driver_user','Test driver');
    INSERT INTO driver_assignments(assignment_id,driver_id,bus_id,shift) VALUES ('assignment','driver','bus_9','MORNING');
    INSERT INTO bus_schedules(bus_id,shift,start_time,end_time,active) VALUES ('bus_9','MORNING','00:00','23:59',true);
  `);
}, 30000);
afterAll(async () => { await db.close(); });

it('preserves legacy accounts and enforces username uniqueness and real login identities in PostgreSQL', async () => {
  expect(await repositories.users.findByEmail('legacy@example.test')).toMatchObject({ userId: 'legacy', username: null, email: 'legacy@example.test' });
  const input = { userId: 'unique-test', username: 'unique-test', email: null, role: 'STUDENT' as const };
  expect(await repositories.users.create(input)).toMatchObject({ username: 'unique-test', email: null });
  await expect(repositories.users.create({ ...input, userId: 'unique-conflict', username: 'UNIQUE-TEST' })).rejects.toHaveProperty('code', '23505');
  await expect(repositories.users.create({ userId: 'no-identity', email: null, role: 'STUDENT' })).rejects.toHaveProperty('code', '23514');
  await expect(repositories.users.create({ ...input, userId: 'admin-no-email', username: 'admin-no-email', role: 'SUPER_ADMIN' })).rejects.toHaveProperty('code', '23514');
  await expect(repositories.users.create({ ...input, userId: 'invalid-username', username: 'not valid' })).rejects.toHaveProperty('code', '23514');
});

it('rolls back every registration record when the final session write fails', async () => {
  const username = 'rollback';
  const input = { username, password: 'valid-password', name: 'Rollback', busId: 'bus_9', routeId: 'route', customPin: { lat: 24, lng: 73 } };
  failSql = /INSERT INTO auth_sessions/;
  await expect(auth.registerStudent(input)).rejects.toThrow('Injected persistence failure');
  expect(await repositories.users.findByUsername(username)).toBeNull();
  expect((await pool.query('SELECT * FROM students')).rows).toHaveLength(0);
  expect((await pool.query('SELECT * FROM auth_credentials')).rows).toHaveLength(0);
  expect((await pool.query('SELECT * FROM student_preferences')).rows).toHaveLength(0);
  expect((await pool.query('SELECT * FROM student_custom_pins')).rows).toHaveLength(0);
  await expect(auth.registerStudent(input)).resolves.toHaveProperty('student.name', 'Rollback');
});

it('coordinates registration through independent service instances', async () => {
  const username = 'concurrent-db';
  const attempts = [auth, createNativeAuthService(createPostgresRepositories(pool))];
  const results = await Promise.allSettled(attempts.map(service => service.registerStudent({username, password: 'valid-password', name: 'Concurrent'})));
  expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1);
  const rejected = results.find(result => result.status === 'rejected') as PromiseRejectedResult;
  expect(rejected.reason.code).toBe('USERNAME_ALREADY_REGISTERED');
  expect(statements.some(sql => sql.includes('backend_operation_locks') && sql.includes('FOR UPDATE'))).toBe(true);
});

it('makes concurrent trip starts idempotent and prevents late GPS after stop', async () => {
  const first = createDomainServices(repositories);
  const second = createDomainServices(createPostgresRepositories(pool));
  const trips = await Promise.all([first, second].map(service => service.trips.startForDriver('driver_user', {busId:'bus_9'})));
  expect(trips[0].tripId).toBe(trips[1].tripId);
  await second.trips.stopForDriver('driver_user', trips[0].tripId);
  await expect(first.locations.updateFromDriverRealtime({busId:'bus_9', driverId:'driver', tripId:trips[0].tripId, latitude:24, longitude:73, accuracyMeters:5, recordedAt:new Date().toISOString()})).rejects.toHaveProperty('code','TRIP_NOT_ACTIVE');
});

it('does not replace a newer stored GPS row with an older write', async () => {
  const services = createDomainServices(repositories);
  const trip = await services.trips.startForDriver('driver_user', {busId:'bus_9'});
  const base = {busId:'bus_9',tripId:trip.tripId,latitude:24,longitude:73,accuracyMeters:5,speedMetersPerSecond:null,headingDegrees:null,receivedAt:new Date().toISOString(),status:'LIVE' as const};
  const newer = new Date(Date.now()+1000).toISOString();
  await repositories.currentLocations.upsert({...base,recordedAt:newer});
  await repositories.currentLocations.upsert({...base,latitude:10,recordedAt:new Date(Date.now()-1000).toISOString()});
  expect(await repositories.currentLocations.findByBusId('bus_9')).toMatchObject({latitude:24,recordedAt:newer});
});

it('rolls back GPS writes and publishes no event when a dependent write fails', async () => {
  const events = new LocationEventBus();
  let published = 0;
  events.subscribe(() => published++);
  const services = createDomainServices(repositories, events);
  const trip = await repositories.trips.findActiveByBusId('bus_9');
  const before = await repositories.currentLocations.findByBusId('bus_9');
  failSql = /INSERT INTO location_history/;
  await expect(services.locations.updateFromDriverRealtime({busId:'bus_9',driverId:'driver',tripId:trip!.tripId,latitude:25,longitude:74,accuracyMeters:5,recordedAt:new Date(Date.now()+3000).toISOString()})).rejects.toThrow();
  expect(await repositories.currentLocations.findByBusId('bus_9')).toEqual(before);
  expect(published).toBe(0);
});

it('rolls back password/session changes together if account update fails', async () => {
  const username = 'password-db';
  const registered = await auth.registerStudent({username,password:'old-password',name:'Password'});
  const services = createDomainServices(repositories);
  failSql = /UPDATE users/;
  await expect(services.passwords.changePassword(registered.user.userId,{password:'new-password',currentPassword:'old-password'})).rejects.toThrow();
  await expect(auth.getPrincipal(registered.tokens.accessToken)).resolves.toHaveProperty('subjectId',registered.user.userId);
  await expect(auth.login({username,password:'old-password'})).resolves.toHaveProperty('user.username',username);
  await services.passwords.changePassword(registered.user.userId,{password:'new-password',currentPassword:'old-password'});
  await expect(auth.getPrincipal(registered.tokens.accessToken)).rejects.toHaveProperty('code','AUTH_INVALID');
  await expect(auth.refresh(registered.tokens.refreshToken)).rejects.toHaveProperty('code','AUTH_INVALID');
});

it('shares rate counters between repository instances and expires windows', async () => {
  const a = new PostgresRateLimitRepository(pool);
  const b = new PostgresRateLimitRepository(pool);
  const results = await Promise.all([a,b,a,b].map(repo => repo.increment('shared:test',60000)));
  expect(results.map(result => result.totalHits).sort()).toEqual([1,2,3,4]);
  await pool.query("UPDATE api_rate_limits SET reset_at=now()-interval '1 second'");
  expect((await b.increment('shared:test',60000)).totalHits).toBe(1);
});

it('rolls back administrator-created accounts and revokes sessions on admin reset', async () => {
  const services = createDomainServices(repositories);
  failSql = /INSERT INTO drivers/;
  await expect(services.drivers.create({email:'driver-failure@example.test',password:'valid-password',name:'Driver'})).rejects.toThrow();
  expect(await repositories.users.findByEmail('driver-failure@example.test')).toBeNull();
  const username='reset-admin';
  const registered=await auth.registerStudent({username,password:'old-password',name:'Reset'});
  await services.admin.resetUserPassword(registered.user.userId,{password:'temporary-password'});
  await expect(auth.getPrincipal(registered.tokens.accessToken)).rejects.toHaveProperty('code','AUTH_INVALID');
  const reset=await auth.login({username,password:'temporary-password'});
  expect(reset.user.mustChangePassword).toBe(true);
  await services.passwords.changePassword(registered.user.userId,{password:'chosen-password',currentPassword:'temporary-password'});
  await expect(auth.login({username,password:'chosen-password'})).resolves.toHaveProperty('user.mustChangePassword',false);
});

it('keeps the previous preset, driver assignments, and schedules when activation fails midway', async () => {
  await pool.query("INSERT INTO buses(bus_id,display_number,display_name,route_id) VALUES ('bus_10','10','Second bus','route')");
  const first = await repositories.assignmentPresets.create({ presetId: 'activation_first', name: 'First', shift: 'MORNING', matches: [{ busId: 'bus_9', driverId: 'driver' }] });
  const second = await repositories.assignmentPresets.create({ presetId: 'activation_second', name: 'Second', shift: 'MORNING', matches: [{ busId: 'bus_10', driverId: 'driver' }] });
  const services = createDomainServices(repositories);
  await services.admin.activatePreset('admin', first.presetId);
  await services.admin.saveSchedules({ shift: 'MORNING', schedules: [{ busId: 'bus_10', startTime: '00:00', endTime: '23:59' }] });
  const assignments = await repositories.assignments.list();
  const schedules = await repositories.schedules.list();

  for (const failure of [/INSERT INTO driver_assignments/, /UPDATE bus_schedules/]) {
    failSql = failure;
    await expect(services.admin.activatePreset('admin', second.presetId)).rejects.toThrow('Injected persistence failure');
    expect(await repositories.assignmentPresets.findById(first.presetId)).toMatchObject({ active: true });
    expect(await repositories.assignmentPresets.findById(second.presetId)).toMatchObject({ active: false });
    expect(await repositories.assignments.list()).toEqual(assignments);
    expect(await repositories.schedules.list()).toEqual(schedules);
  }

  await services.admin.activatePreset('admin', second.presetId);
  expect(await services.assignments.getSelectionForDriver('driver')).toMatchObject({ busId: 'bus_10', scheduleActive: true });
  await services.admin.activatePreset('admin', second.presetId);
  expect(await services.assignments.getSelectionForDriver('driver')).toMatchObject({ busId: 'bus_10', scheduleActive: true });
  expect(await repositories.assignments.listActiveByDriverId('driver')).toHaveLength(1);
});

it('hides a deleted driver account from assignment choices while preserving PostgreSQL trip history', async () => {
  const services = createDomainServices(repositories);
  const driver = await services.drivers.create({ email: 'deleted-driver@example.test', password: 'valid-password', name: 'Deleted driver' });
  const preset = await services.admin.createPreset({
    name: 'Deleted driver preset', shift: 'EVENING', matches: [{ busId: 'bus_9', driverId: driver.driverId }],
  });
  await repositories.trips.create({
    tripId: 'trip_deleted-driver-history', busId: 'bus_9', driverId: driver.driverId, routeId: 'route',
    status: 'COMPLETED', startedAt: '2026-08-17T07:30:00.000Z', endedAt: '2026-08-17T09:30:00.000Z',
  });

  await services.admin.deleteUser(driver.userId!);
  expect(await repositories.users.findById(driver.userId!)).toBeNull();
  expect(await repositories.drivers.findById(driver.driverId)).toMatchObject({ userId: null });
  expect(await repositories.trips.findById('trip_deleted-driver-history')).toMatchObject({ driverId: driver.driverId });
  expect((await services.admin.dashboard()).drivers.map((item) => item.driverId)).not.toContain(driver.driverId);
  expect((await services.drivers.list()).map((item) => item.driverId)).toContain('driver');
  await expect(services.admin.activatePreset('admin', preset.presetId)).rejects.toHaveProperty('code', 'DRIVER_NOT_FOUND');
  expect(await repositories.assignmentPresets.findById(preset.presetId)).toMatchObject({ active: false });
});
