import type { Pool } from 'pg';
import { seedAssignments, seedBuses, seedDrivers, seedRoutes, seedStops, seedTrips } from '../domain/seedData';
import { getPostgresPool, withTransaction } from './pool';

export interface SeedResult {
  buses: number;
  drivers: number;
  assignments: number;
  routes: number;
  stops: number;
  trips: number;
}

export async function seedDevelopmentData(pool = getPostgresPool()): Promise<SeedResult> {
  const result: SeedResult = {
    buses: 0,
    drivers: 0,
    assignments: 0,
    routes: 0,
    stops: 0,
    trips: 0,
  };

  await withTransaction(async (client) => {
    for (const route of seedRoutes) {
      await client.query(
        `
          INSERT INTO routes(route_id, name, active)
          VALUES ($1, $2, $3)
          ON CONFLICT (route_id) DO UPDATE
          SET name = EXCLUDED.name,
              active = EXCLUDED.active,
              updated_at = now()
        `,
        [route.routeId, route.name, route.active],
      );
      result.routes += 1;
    }

    for (const bus of seedBuses) {
      await client.query(
        `
          INSERT INTO buses(bus_id, display_number, display_name, route_id, active)
          VALUES ($1, $2, $3, $4, $5)
          ON CONFLICT (bus_id) DO UPDATE
          SET display_number = EXCLUDED.display_number,
              display_name = EXCLUDED.display_name,
              route_id = EXCLUDED.route_id,
              active = EXCLUDED.active,
              updated_at = now()
        `,
        [bus.busId, bus.displayNumber, bus.displayName, 'ROUTE-CURRENT', bus.active],
      );
      result.buses += 1;
    }

    for (const driver of seedDrivers) {
      await client.query(
        `
          INSERT INTO drivers(driver_id, display_name, active)
          VALUES ($1, $2, $3)
          ON CONFLICT (driver_id) DO UPDATE
          SET display_name = EXCLUDED.display_name,
              active = EXCLUDED.active,
              updated_at = now()
        `,
        [driver.driverId, driver.displayName, driver.active],
      );
      result.drivers += 1;
    }

    for (const assignment of seedAssignments) {
      await client.query(
        `
          INSERT INTO driver_assignments(assignment_id, driver_id, bus_id, assigned_at, active)
          VALUES ($1, $2, $3, $4, $5)
          ON CONFLICT (assignment_id) DO UPDATE
          SET driver_id = EXCLUDED.driver_id,
              bus_id = EXCLUDED.bus_id,
              assigned_at = EXCLUDED.assigned_at,
              active = EXCLUDED.active,
              updated_at = now()
        `,
        [`assignment_${assignment.driverId}_${assignment.busId}`, assignment.driverId, assignment.busId, assignment.assignedAt, assignment.active],
      );
      result.assignments += 1;
    }

    for (const stop of seedStops) {
      await client.query(
        `
          INSERT INTO stops(stop_id, route_id, name, latitude, longitude, sequence, active)
          VALUES ($1, $2, $3, $4, $5, $6, $7)
          ON CONFLICT (stop_id) DO UPDATE
          SET route_id = EXCLUDED.route_id,
              name = EXCLUDED.name,
              latitude = EXCLUDED.latitude,
              longitude = EXCLUDED.longitude,
              sequence = EXCLUDED.sequence,
              active = EXCLUDED.active,
              updated_at = now()
        `,
        [stop.stopId, stop.routeId, stop.name, stop.latitude, stop.longitude, stop.sequence, stop.active],
      );
      result.stops += 1;
    }

    for (const trip of seedTrips) {
      await client.query(
        `
          INSERT INTO trips(trip_id, bus_id, driver_id, route_id, status, started_at, ended_at)
          VALUES ($1, $2, $3, $4, $5, $6, $7)
          ON CONFLICT (trip_id) DO UPDATE
          SET bus_id = EXCLUDED.bus_id,
              driver_id = EXCLUDED.driver_id,
              route_id = EXCLUDED.route_id,
              status = EXCLUDED.status,
              started_at = EXCLUDED.started_at,
              ended_at = EXCLUDED.ended_at,
              updated_at = now()
        `,
        [trip.tripId, trip.busId, trip.driverId, trip.routeId, trip.status, trip.startedAt, trip.endedAt],
      );
      result.trips += 1;
    }
  }, pool);

  return result;
}
