import type { Bus, BusRoute, Driver, DriverAssignment, Stop, Trip } from './models';

// Baseline catalog data used by in-memory mode and PostgreSQL seeding.
export const seedBuses: Bus[] = ['9', '10', '11', '12', '13'].map((displayNumber) => ({
  busId: `bus_${displayNumber}`,
  displayNumber,
  displayName: `Bus ${displayNumber}`,
  active: true,
}));

export const seedDrivers: Driver[] = [
  {
    driverId: 'driver_1',
    displayName: 'Driver 1',
    active: true,
  },
  {
    driverId: 'driver_2',
    displayName: 'Driver 2',
    active: true,
  },
];

export const seedAssignments: DriverAssignment[] = [];

export const seedRoutes: BusRoute[] = [
  {
    routeId: 'ROUTE-CURRENT',
    name: 'Current Student Route',
    active: true,
  },
];

export const seedStops: Stop[] = [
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

export const seedTrips: Trip[] = [];
