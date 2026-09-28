import { randomUUID } from 'node:crypto';
import { Router } from 'express';
import type { Pool } from 'pg';
import webPush from 'web-push';
import { requireAuth } from '../auth/httpAuth';
import type { AuthVerifier } from '../auth/principal';
import { env } from '../config/env';
import { getPostgresPool } from '../db/pool';
import { AppError, badRequest } from '../domain/errors';
import { asyncHandler, dataResponse } from '../routes/apiV1/helpers';
import { logger } from '../utils/logger';
import type { BusLiveState } from '../domain/models';

export function parsePushSubscription(value: unknown): webPush.PushSubscription {
  const raw = value as Partial<webPush.PushSubscription> | null;
  let url: URL;
  try { url = new URL(raw?.endpoint ?? ''); } catch { throw badRequest('INVALID_SUBSCRIPTION', 'Invalid notification subscription.'); }
  // Only browser-operated push services may receive outbound requests.
  const allowedHost = url.hostname === 'fcm.googleapis.com' || url.hostname === 'updates.push.services.mozilla.com' ||
    url.hostname.endsWith('.push.services.mozilla.com') || url.hostname === 'web.push.apple.com' ||
    url.hostname.endsWith('.notify.windows.com');
  if (!allowedHost || url.protocol !== 'https:' || url.port || url.username || url.password || url.hash || url.href.length > 2048 ||
      !raw?.keys || !/^[A-Za-z0-9_-]{87}$/.test(raw.keys.p256dh) || !/^[A-Za-z0-9_-]{22}$/.test(raw.keys.auth)) {
    throw badRequest('INVALID_SUBSCRIPTION', 'Invalid notification subscription.');
  }
  return { endpoint: url.href, keys: { p256dh: raw.keys.p256dh, auth: raw.keys.auth } };
}

export class WebPushService {
  readonly enabled = env.repositoryMode === 'postgres' && Boolean(env.webPushPublicKey && env.webPushPrivateKey && env.webPushSubject);
  private running: Promise<void> | null = null;
  private timer?: NodeJS.Timeout;
  constructor(
    private readonly pool: () => Pool = getPostgresPool,
    private readonly liveState?: (busId: string) => Promise<BusLiveState>,
    private readonly send = webPush.sendNotification,
  ) {}

  router(verifier: AuthVerifier) {
    const router = Router();
    router.use(requireAuth(verifier), (req, res, next) => {
      if (req.principal?.role !== 'STUDENT' || !req.principal.sessionId) {
        res.status(403).json({ error: { code: 'STUDENT_REQUIRED', message: 'Student access is required.' } });
        return;
      }
      next();
    });
    router.get('/config', (_req, res) => res.json(dataResponse({ enabled: this.enabled, publicKey: this.enabled ? env.webPushPublicKey : null })));
    router.post('/subscriptions', asyncHandler(async (req, res) => {
      if (!this.enabled) throw new AppError(503, 'PUSH_UNAVAILABLE', 'Phone notifications are not available yet.');
      const subscription = parsePushSubscription(req.body);
      const principal = req.principal!;
      const saved = await this.pool().query(`INSERT INTO push_subscriptions(subscription_id,user_id,session_id,endpoint,p256dh,auth)
        SELECT $1,$2,$3,$4,$5,$6 WHERE (SELECT count(*) FROM push_subscriptions WHERE user_id=$2) < 10
          OR EXISTS(SELECT 1 FROM push_subscriptions WHERE endpoint=$4)
        ON CONFLICT(endpoint) DO UPDATE SET user_id=$2,session_id=$3,p256dh=$5,auth=$6 RETURNING subscription_id`,
      [`push_${randomUUID()}`, principal.subjectId, principal.sessionId, subscription.endpoint, subscription.keys.p256dh, subscription.keys.auth]);
      if (!saved.rowCount) throw new AppError(409, 'PUSH_DEVICE_LIMIT', 'Notification device limit reached. Remove an old device before adding another.');
      res.status(204).end();
    }));
    router.delete('/subscriptions', asyncHandler(async (req, res) => {
      if (this.enabled && typeof req.body?.endpoint === 'string') {
        await this.pool().query('DELETE FROM push_subscriptions WHERE endpoint=$1 AND user_id=$2', [req.body.endpoint, req.principal!.subjectId]);
      }
      res.status(204).end();
    }));
    return router;
  }

  start() {
    if (!this.enabled || this.timer) return;
    this.timer = setInterval(() => {
      if (this.running) return;
      this.running = this.deliver().catch(() => logger.warn('Phone notification delivery failed; will retry.'))
        .finally(() => { this.running = null; });
    }, 5000);
    this.timer.unref();
  }

  async stop() { clearInterval(this.timer); await this.running; }

  async deliver() {
    const db = this.pool();
    await db.query(`DELETE FROM push_deliveries d USING notifications n
      WHERE d.notification_id=n.notification_id AND n.created_at < now()-interval '1 day'`);
    // The persisted notification is the outbox. A delivery is leased atomically
    // and retried after failure; old arrival alerts never wake a phone hours later.
    const pending = await db.query(`SELECT n.*,s.subscription_id,s.endpoint,s.p256dh,s.auth
      FROM notifications n JOIN push_subscriptions s ON s.user_id=n.user_id
      JOIN users u ON u.user_id=n.user_id AND u.active=true AND u.status='ACTIVE'
      JOIN auth_sessions a ON a.session_id=s.session_id AND a.revoked_at IS NULL AND a.expires_at>now()
      JOIN trips t ON t.trip_id=n.trip_id AND t.status='ACTIVE'
      LEFT JOIN push_deliveries d ON d.notification_id=n.notification_id AND d.subscription_id=s.subscription_id
      WHERE n.created_at>now()-interval '5 minutes' AND n.created_at>=s.created_at AND n.read_at IS NULL
        AND n.type IN ('BUS_ARRIVING_SOON','BUS_NEAR_STOP','BUS_STARTED')
        AND d.delivered_at IS NULL AND COALESCE(d.attempts,0)<3 AND COALESCE(d.next_attempt_at,now())<=now()
      ORDER BY n.created_at LIMIT 100`);
    const states = new Map<string, BusLiveState>();
    if (this.liveState) {
      for (const busId of new Set(pending.rows.map((row) => String(row.bus_id)))) states.set(busId, await this.liveState(busId));
    }
    for (let offset = 0; offset < pending.rows.length; offset += 5) {
      await Promise.all(pending.rows.slice(offset, offset + 5).map(async (row) => {
        const state = states.get(row.bus_id);
        if (this.liveState && (!state?.withinShiftWindow || state.activeTripId !== row.trip_id ||
          (row.type !== 'BUS_STARTED' && state.locationState !== 'LIVE'))) return;
        const lease = await db.query(`INSERT INTO push_deliveries(notification_id,subscription_id,attempts,next_attempt_at)
          VALUES($1,$2,1,now()+interval '60 seconds') ON CONFLICT(notification_id,subscription_id)
          DO UPDATE SET attempts=push_deliveries.attempts+1,next_attempt_at=now()+interval '60 seconds'
          WHERE push_deliveries.delivered_at IS NULL AND push_deliveries.next_attempt_at<=now() AND push_deliveries.attempts<3
          RETURNING notification_id`, [row.notification_id, row.subscription_id]);
        if (!lease.rowCount) return;
        const expiresAt = new Date(row.created_at).getTime() + 300_000;
        const ttl = Math.floor((expiresAt - Date.now()) / 1000);
        if (ttl <= 0) return;
        try {
          await this.send({ endpoint: row.endpoint, keys: { p256dh: row.p256dh, auth: row.auth } },
            JSON.stringify({ title: row.title, body: row.body, tag: row.notification_id, expiresAt, url: '/' }), {
              vapidDetails: { subject: env.webPushSubject, publicKey: env.webPushPublicKey, privateKey: env.webPushPrivateKey },
              TTL: ttl, urgency: 'high', timeout: 8000,
            });
          await db.query('UPDATE push_deliveries SET delivered_at=now() WHERE notification_id=$1 AND subscription_id=$2', [row.notification_id, row.subscription_id]);
        } catch (error) {
          const status = (error as { statusCode?: number }).statusCode;
          if (status === 404 || status === 410) await db.query('DELETE FROM push_subscriptions WHERE subscription_id=$1', [row.subscription_id]);
          else logger.warn('Phone notification send will be retried', { statusCode: status ?? null });
        }
      }));
    }
  }
}
