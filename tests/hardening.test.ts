import { createHmac } from 'node:crypto';
import { createServer } from 'node:http';
import { connect } from 'node:net';
import request from 'supertest';
import WebSocket from 'ws';
import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app';
import { env } from '../src/config/env';
import { createInMemoryRepositories } from '../src/repositories/inMemoryRepositories';
import { createDomainServices } from '../src/services/domainServices';
import { parseCustomPin } from '../src/domain/validation';
import { createAccessToken, verifyAccessToken } from '../src/auth/native/tokens';
import { attachWebSocketServer } from '../src/websocket/server';

describe('Backend hardening regressions', () => {
  it('validates all registration fields before creating a user', async () => {
    const repositories = createInMemoryRepositories();
    const app = createApp({ repositories });
    const email = 'atomic@example.test';
    await repositories.studentWhitelist.upsertMany([email], 'admin');
    const payload = { email, password: 'valid-password', name: 'Atomic student' };
    await request(app).post('/api/v1/auth/register').send({ ...payload, customPin: { lat: 100, lng: 0 } }).expect(400);
    expect(await repositories.users.findByEmail(email)).toBeNull();
    await request(app).post('/api/v1/auth/register').send({ ...payload, busId: 'bus_999' }).expect(404);
    expect(await repositories.users.findByEmail(email)).toBeNull();
    await request(app).post('/api/v1/auth/register').send(payload).expect(201);
  });

  it.each(['', ' ', false, true, [], {}, null])('rejects invalid coordinate scalar %j', (lat) => {
    expect(() => parseCustomPin({ lat, lng: 1 })).toThrow();
  });

  it('preserves numeric-string and coordinate-alias compatibility', () => {
    expect(parseCustomPin({ latitude: '24.5', longitude: '73.1' })).toEqual({ lat: 24.5, lng: 73.1 });
  });

  it('keeps infrastructure failures as server errors and masks recognized verifier failures', async () => {
    const repositories = createInMemoryRepositories();
    const app = createApp({ repositories, authVerifier: { async verifyIdToken() { throw new Error('Synthetic private database detail'); } } });
    const result = await request(app).get('/api/v1/students/me').set('Authorization', 'Bearer test').expect(500);
    expect(result.body.error.message).toBe('Internal server error.');
    const invalid = createApp({ repositories, authVerifier: { async verifyIdToken() { throw Object.assign(new Error('Synthetic private auth detail'), { code: 'AUTH_INVALID' }); } } });
    const rejected = await request(invalid).get('/api/v1/students/me').set('Authorization', 'Bearer test').expect(401);
    expect(JSON.stringify(rejected.body)).not.toContain('private');
  });

  it('checks current password, revokes access/refresh sessions, and permits login with the new password', async () => {
    const repositories = createInMemoryRepositories();
    const app = createApp({ repositories });
    const email = 'password@example.test';
    await repositories.studentWhitelist.upsertMany([email], 'admin');
    const registered = await request(app).post('/api/v1/auth/register').send({ email, password: 'old-password', name: 'Password' }).expect(201);
    const login = await request(app).post('/api/v1/auth/login').send({ email, password: 'old-password' }).expect(200);
    const auth = `Bearer ${registered.body.data.accessToken}`;
    await request(app).post('/api/v1/auth/change-password').set('Authorization', auth).send({ password: 'new-password' }).expect(400);
    await request(app).post('/api/v1/auth/change-password').set('Authorization', auth).send({ password: 'new-password', currentPassword: 'wrong-password' }).expect(401);
    const changed = await request(app).post('/api/v1/auth/change-password').set('Authorization', auth).send({ password: 'new-password', currentPassword: 'old-password' }).expect(200);
    expect(changed.headers['set-cookie'][0]).toContain('Max-Age=0');
    for (const response of [registered, login]) {
      await request(app).get('/api/v1/auth/session').set('Authorization', `Bearer ${response.body.data.accessToken}`).expect(401);
      await request(app).post('/api/v1/auth/refresh').set('Cookie', response.headers['set-cookie']).send({}).expect(401);
    }
    await request(app).post('/api/v1/auth/login').send({ email, password: 'old-password' }).expect(401);
    await request(app).post('/api/v1/auth/login').send({ email, password: 'new-password' }).expect(200);
  });

  it('checks expiry and header algorithms on correctly signed tokens', () => {
    const token = createAccessToken({ userId: 'u', email: 'u@example.test', role: 'STUDENT', sessionId: 's' });
    const [head, body] = token.split('.');
    const payload = JSON.parse(Buffer.from(body, 'base64url').toString());
    const signed = (header: unknown, claims: unknown) => {
      const content = [header, claims].map(v => Buffer.from(JSON.stringify(v)).toString('base64url')).join('.');
      return `${content}.${createHmac('sha256', env.jwtSecret).update(content).digest('base64url')}`;
    };
    const header = JSON.parse(Buffer.from(head, 'base64url').toString());
    expect(() => verifyAccessToken(signed(header, { ...payload, exp: Math.floor(Date.now() / 1000) - 1 }))).toThrow();
    expect(() => verifyAccessToken(signed({ alg: 'none', typ: 'JWT' }, payload))).toThrow();
    expect(() => verifyAccessToken(signed(null, payload))).toThrow();
    expect(() => verifyAccessToken(signed(header, { ...payload, exp: undefined }))).toThrow();
    expect(verifyAccessToken(token).sub).toBe('u');
  });

  it('rate-limits repeated login attempts and returns retry instructions', async () => {
    const app = createApp({ repositories: createInMemoryRepositories() });
    for (let i = 0; i < 10; i++) await request(app).post('/api/v1/auth/login').send({ email: 'rate@example.test', password: 'wrong' }).expect(401);
    const rejected = await request(app).post('/api/v1/auth/login').send({ email: 'rate@example.test', password: 'wrong' }).expect(429);
    expect(rejected.body.error.code).toBe('RATE_LIMIT_EXCEEDED');
    expect(Number(rejected.headers['retry-after'])).toBeGreaterThan(0);
    expect(rejected.headers['x-content-type-options']).toBe('nosniff');
  });

  it('rejects an unapproved origin before upgrade, including malformed trailing frames', async () => {
    const repositories = createInMemoryRepositories();
    const server = createServer(createApp({ repositories }));
    const runtime = attachWebSocketServer(server, { services: createDomainServices(repositories), authVerifier: { async verifyIdToken() { throw new Error('test'); } } });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as { port: number }).port;
    try {
      const response = await new Promise<string>((resolve, reject) => {
        const socket = connect(port, '127.0.0.1', () => {
          socket.write(Buffer.concat([
            Buffer.from('GET /ws HTTP/1.1\r\nHost: localhost\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\nOrigin: https://unapproved.example\r\n\r\n'),
            Buffer.from([0x81, 0x00]),
          ]));
        });
        let text = '';
        socket.setTimeout(2000, () => socket.destroy(new Error('timeout')));
        socket.on('data', chunk => { text += chunk.toString(); });
        socket.on('end', () => { socket.destroy(); resolve(text); });
        socket.on('error', reject);
      });
      expect(response).toContain('403 Forbidden');
      expect(response).not.toContain('101 Switching');
      expect(runtime.clients.size).toBe(0);
      await request(server).get('/health').expect(200);
      for (const origin of [undefined, env.corsOrigins[0]]) {
        const client = new WebSocket(`ws://127.0.0.1:${port}/ws`, origin ? { origin } : {});
        await new Promise<void>((resolve, reject) => { client.once('open', resolve); client.once('error', reject); });
        await new Promise<void>(resolve => { client.once('close', () => resolve()); client.close(); });
      }
    } finally {
      await runtime.close();
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });
});
