import { EventEmitter } from 'node:events';
import type { Client, Pool } from 'pg';
import { describe, expect, it, vi } from 'vitest';
import { createPostgresLocationRelay } from '../src/services/postgresRealtime';
import { LocationEventBus } from '../src/services/locationEvents';
import type { CurrentBusLocation } from '../src/domain/models';

class Listener extends EventEmitter {
  connect = vi.fn(async () => {});
  query = vi.fn(async () => ({ rows: [] }));
  end = vi.fn(async () => { this.emit('end'); });
}
const location: CurrentBusLocation = {
  busId:'bus_9', tripId:'trip_test', latitude:24, longitude:73, accuracyMeters:5,
  speedMetersPerSecond:null, headingDegrees:null, recordedAt:new Date().toISOString(),
  receivedAt:new Date().toISOString(), status:'LIVE',
};

describe('PostgreSQL realtime relay', () => {
  it('notifies other instances and rereads committed remote locations without an echo loop', async () => {
    const listener = new Listener();
    const pool = { query: vi.fn(async () => ({rows:[]})) } as unknown as Pool;
    const locations = {list:vi.fn(async()=>[]),findByBusId:vi.fn(async()=>location),upsert:vi.fn()};
    const events = new LocationEventBus();
    const observed: CurrentBusLocation[] = [];
    events.subscribe(value=>observed.push(value));
    const relay = createPostgresLocationRelay(pool, locations, events, ()=>listener as unknown as Client);
    try {
      await relay.start();
      expect(listener.query).toHaveBeenCalledWith('LISTEN busbuddy_locations');
      events.publish(location);
      expect(pool.query).toHaveBeenCalledTimes(1);
      listener.emit('notification',{channel:'busbuddy_locations',payload:JSON.stringify({source:'other-instance',busId:'bus_9'})});
      await vi.waitFor(()=>expect(observed).toHaveLength(2));
      expect(locations.findByBusId).toHaveBeenCalledWith('bus_9');
      expect(pool.query).toHaveBeenCalledTimes(1);
      listener.emit('notification',{channel:'busbuddy_locations',payload:'invalid json'});
      listener.emit('notification',{channel:'busbuddy_locations',payload:JSON.stringify({source:'other',busId:'invalid'})});
      expect(locations.findByBusId).toHaveBeenCalledTimes(1);
    } finally { await relay.close(); }
    events.publish(location);
    expect(pool.query).toHaveBeenCalledTimes(1);
    expect(listener.end).toHaveBeenCalledTimes(1);
  });

  it('reconnects a lost listener and reloads locations changed while disconnected', async () => {
    vi.useFakeTimers();
    const listeners: Listener[] = [];
    const pool = {query:vi.fn(async()=>({rows:[]}))} as unknown as Pool;
    const locations = {list:vi.fn(async()=>[location]),findByBusId:vi.fn(async()=>location),upsert:vi.fn()};
    const events = new LocationEventBus();
    const relay = createPostgresLocationRelay(pool, locations, events, ()=>{
      const listener = new Listener(); listeners.push(listener); return listener as unknown as Client;
    });
    try {
      await relay.start();
      listeners[0].emit('error',new Error('disconnected'));
      await vi.advanceTimersByTimeAsync(2000);
      expect(listeners).toHaveLength(2);
      expect(listeners[1].query).toHaveBeenCalledWith('LISTEN busbuddy_locations');
      expect(locations.list).toHaveBeenCalledTimes(2);
    } finally { await relay.close(); vi.useRealTimers(); }
  });
});
