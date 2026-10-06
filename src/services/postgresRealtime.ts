import { randomUUID } from 'node:crypto';
import { Client, type Pool } from 'pg';
import type { CurrentLocationRepository } from '../repositories/interfaces';
import type { LocationEventBus } from './locationEvents';
import { logger } from '../utils/logger';

// Notifications carry only an invalidation. Receivers read the committed latest
// row rather than rebroadcasting an old GPS packet that arrived out of order.
export function createPostgresLocationRelay(
  pool: Pool, locations: CurrentLocationRepository, events: LocationEventBus,
  createClient: () => Client = () => new Client(pool.options),
) {
  const source = randomUUID();
  let client: Client | undefined;
  let stopping = false;
  let remotePublish = false;
  let retry: NodeJS.Timeout | undefined;
  let unsubscribe: (() => void) | undefined;
  const dirty = new Set<string>();
  const pending = new Map<string, Promise<void>>();
  const reads = new Set<Promise<void>>();

  const refresh = (busId: string) => {
    dirty.add(busId);
    if (pending.has(busId)) return;
    const read = (async () => {
      while (!stopping && dirty.delete(busId)) {
        const location = await locations.findByBusId(busId);
        if (location && !stopping) {
          remotePublish = true;
          try { events.publish(location); } finally { remotePublish = false; }
        }
      }
    })().catch(() => logger.warn('Shared location refresh failed'))
      .finally(() => { pending.delete(busId); reads.delete(read); });
    pending.set(busId, read);
    reads.add(read);
  };

  const connect = async () => {
    if (stopping) return;
    const connection = createClient();
    client = connection;
    const reconnect = () => {
      if (client !== connection) return;
      client = undefined;
      void connection.end().catch(() => {});
      if (!stopping && !retry) {
        retry = setTimeout(() => {
          retry = undefined;
          void connect().catch(() => logger.warn('Shared location listener reconnect failed'));
        }, 2000);
        retry.unref();
      }
    };
    connection.on('error', reconnect);
    connection.on('end', reconnect);
    connection.on('notification', (notification) => {
      if (notification.channel !== 'busbuddy_locations' || !notification.payload) return;
      try {
        const message = JSON.parse(notification.payload);
        if (message.source !== source && typeof message.busId === 'string' && /^bus_\d+$/.test(message.busId)) refresh(message.busId);
      } catch { /* Ignore malformed notifications; periodic status sweeps still run. */ }
    });
    try {
      await connection.connect();
      if (stopping) { await connection.end(); return; }
      await connection.query('LISTEN busbuddy_locations');
      // Recover changes missed during a listener disconnect.
      for (const location of await locations.list()) refresh(location.busId);
    } catch (error) { reconnect(); throw error; }
  };

  return {
    async start() {
      await connect();
      unsubscribe = events.subscribe((location) => {
        if (remotePublish || stopping) return;
        const send = pool.query('SELECT pg_notify($1, $2)', ['busbuddy_locations', JSON.stringify({ source, busId: location.busId })])
          .then(() => {}).catch(() => logger.warn('Shared location notification failed'))
          .finally(() => reads.delete(send));
        reads.add(send);
      });
    },
    async close() {
      stopping = true;
      unsubscribe?.();
      if (retry) clearTimeout(retry);
      const connection = client;
      client = undefined;
      await connection?.end().catch(() => {});
      await Promise.all([...reads]);
    },
  };
}
