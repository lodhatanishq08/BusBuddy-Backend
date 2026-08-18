import type { Bus, BusRoute, Driver, DriverAssignment, Stop, Trip } from './models';

const seedTimestamp = '2026-08-17T12:00:00.000Z';

// Development-only seed data for Phase 3 in-memory API testing.
export const seedBuses: Bus[] = ['9', '10', '11', '12', '13'].map((displayNumber) => ({
  busId: `bus_${displayNumber}`,
  displayNumber,
  displayName: `Bus ${displayNumber}`,
  active: true,
}));

export const seedDrivers: Driver[] = [
  {
    driverId: 'driver_demo_1',
    displayName: 'Demo Driver',
    active: true,
  },
];

export const seedAssignments: DriverAssignment[] = [
  {
    driverId: 'driver_demo_1',
    busId: 'bus_9',
    assignedAt: seedTimestamp,
    active: true,
  },
];

export const seedRoutes: BusRoute[] = [
  {
    routeId: 'route_demo_1',
    name: 'Demo Route',
    active: true,
  },
  {
    routeId: 'ROUTE-CURRENT',
    name: 'Current Student Route',
    active: true,
  },
];

export const seedStops: Stop[] = [
  {
    stopId: 'stop_demo_1',
    routeId: 'route_demo_1',
    name: 'Demo Stop',
    latitude: 24,
    longitude: 73,
    sequence: 1,
    active: true,
  },
  {
    stopId: 'stop_current_1',
    routeId: 'ROUTE-CURRENT',
    name: 'Current Route Stop',
    latitude: 24,
    longitude: 73,
    sequence: 1,
    active: true,
  },
];

export const seedTrips: Trip[] = [
  {
    tripId: 'trip_demo_1',
    busId: 'bus_9',
    driverId: 'driver_demo_1',
    routeId: 'route_demo_1',
    status: 'ACTIVE',
    startedAt: seedTimestamp,
    endedAt: null,
  },
];
