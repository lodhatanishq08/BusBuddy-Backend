import { readFile, readdir } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import type { Pool } from 'pg';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { WebPushService } from '../src/services/webPushService';
import type { BusLiveState } from '../src/domain/models';

const db = new PGlite();
const pool = { query: async (sql: string, params?: unknown[]) => {
  const result = await db.query(sql, params);
  return { rows: result.rows, rowCount: result.affectedRows || result.rows.length };
} } as unknown as Pool;
const sender = vi.fn().mockResolvedValue({ statusCode: 201 });
const live = vi.fn().mockResolvedValue({ withinShiftWindow: true, activeTripId: 'trip_test', locationState: 'LIVE' } as BusLiveState);
const push = new WebPushService(() => pool, live, sender);

beforeAll(async () => {
  for (const file of (await readdir('migrations')).filter((file) => file.endsWith('.sql')).sort()) await db.exec(await readFile(`migrations/${file}`, 'utf8'));
  await db.exec(`
    INSERT INTO users(user_id,email,role) VALUES('student','student@example.test','STUDENT');
    INSERT INTO auth_sessions(session_id,user_id,refresh_token_hash,expires_at) VALUES('session','student','hash',now()+interval '1 day');
    INSERT INTO drivers(driver_id,display_name) VALUES('driver','Test driver');
    INSERT INTO routes(route_id,name) VALUES('route','Test route');
    INSERT INTO buses(bus_id,display_number,display_name,route_id) VALUES('bus_9','9','Bus 9','route');
    INSERT INTO trips(trip_id,bus_id,driver_id,route_id,status,started_at) VALUES('trip_test','bus_9','driver','route','ACTIVE',now());
    INSERT INTO push_subscriptions(subscription_id,user_id,session_id,endpoint,p256dh,auth,created_at)
      VALUES('sub','student','session','https://fcm.googleapis.com/test','key','key',now()-interval '1 minute');
  `);
}, 30000);
afterAll(async () => { await db.close(); });

async function notification(id: string, age = '0 minutes') {
  await db.query(`INSERT INTO notifications(notification_id,type,audience,user_id,bus_id,trip_id,title,body,dedupe_key,created_at)
    VALUES($1,'BUS_ARRIVING_SOON','STUDENT','student','bus_9','trip_test','Bus arriving','Leave for your stop',$1,now()-$2::interval)`, [id, age]);
}

it('migrates PostgreSQL and sends each fresh arrival alert once per subscription', async () => {
  await notification('fresh');
  await notification('stale', '10 minutes');
  await push.deliver();
  await push.deliver();
  expect(sender).toHaveBeenCalledTimes(1);
  expect(JSON.parse(sender.mock.calls[0][1]).tag).toBe('fresh');
  expect(sender.mock.calls[0][2].TTL).toBeLessThanOrEqual(300);
});

it('does not send after logout, banning, or shift end', async () => {
  await notification('blocked');
  await db.exec("UPDATE auth_sessions SET revoked_at=now()");
  await push.deliver();
  await db.exec("UPDATE auth_sessions SET revoked_at=NULL; UPDATE users SET status='BANNED'");
  await push.deliver();
  await db.exec("UPDATE users SET status='ACTIVE'");
  live.mockResolvedValueOnce({ withinShiftWindow: false } as BusLiveState);
  await push.deliver();
  expect(sender).toHaveBeenCalledTimes(1);
  await push.deliver();
  expect(sender).toHaveBeenCalledTimes(2);
});

it('leases failed sends for retry and removes expired browser subscriptions', async () => {
  await notification('retry');
  sender.mockRejectedValueOnce({ statusCode: 503 });
  await push.deliver();
  const count = sender.mock.calls.length;
  await push.deliver();
  expect(sender).toHaveBeenCalledTimes(count);
  await db.exec("UPDATE push_deliveries SET next_attempt_at=now()-interval '1 second' WHERE notification_id='retry'");
  sender.mockRejectedValueOnce({ statusCode: 410 });
  await push.deliver();
  expect((await db.query('SELECT * FROM push_subscriptions')).rows).toHaveLength(0);
});
