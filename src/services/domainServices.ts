import { randomUUID } from 'crypto';
import { AppError, badRequest, notFound } from '../domain/errors';
import type { BusRealtimeStatus, CurrentBusLocation, DevelopmentLocationInput } from '../domain/models';
import {
  assertCanonicalBusId,
  parseDevelopmentLocationInput,
  parseRealtimeLocationUpdateInput,
  type RealtimeLocationUpdateInput,
} from '../domain/validation';
import { env } from '../config/env';
import { createInMemoryRepositories } from '../repositories/inMemoryRepositories';
import type {
  AssignmentRepository,
  BusRepository,
  CurrentLocationRepository,
  DriverRepository,
  DomainRepositories,
  LocationHistoryRepository,
  RouteRepository,
  StopRepository,
  StudentRepository,
  TripRepository,
} from '../repositories/interfaces';
import { nowIso } from '../websocket/protocol';
import { locationEventBus, type LocationEventBus } from './locationEvents';

class BusService {
  constructor(private readonly buses: BusRepository) {}

  list() {
    return this.buses.list();
  }

  async get(busId: string) {
    assertCanonicalBusId(busId);
    const bus = await this.buses.findById(busId);
    if (!bus) throw notFound('BUS_NOT_FOUND', 'Bus was not found.');
    return bus;
  }
}

class DriverService {
  constructor(private readonly drivers: DriverRepository) {}

  list() {
    return this.drivers.list();
  }

  async get(driverId: string) {
    const driver = await this.drivers.findById(driverId);
    if (!driver) throw notFound('DRIVER_NOT_FOUND', 'Driver was not found.');
    return driver;
  }

  async getForUser(userId: string) {
    const driver = await this.drivers.findByUserId(userId);
    if (!driver) throw notFound('DRIVER_NOT_FOUND', 'Driver was not found.');
    return driver;
  }
}

class AssignmentService {
  constructor(
    private readonly assignments: AssignmentRepository,
    private readonly drivers: DriverRepository,
    private readonly buses: BusRepository,
  ) {}

  list() {
    return this.assignments.list();
  }

  async getActiveForDriver(driverId: string) {
    const driver = await this.drivers.findById(driverId);
    if (!driver) throw notFound('DRIVER_NOT_FOUND', 'Driver was not found.');

    const assignment = await this.assignments.findActiveByDriverId(driverId);
    if (!assignment) throw notFound('ASSIGNMENT_NOT_FOUND', 'Active driver assignment was not found.');

    return assignment;
  }

  async getSelectionForDriver(driverId: string) {
    const driver = await this.drivers.findById(driverId);
    if (!driver) throw notFound('DRIVER_NOT_FOUND', 'Driver was not found.');

    const assignment = await this.assignments.findActiveByDriverId(driverId);
    if (assignment) return assignment;

    const activeBuses = (await this.buses.list()).filter((bus) => bus.active);
    const defaultBus = activeBuses[0];
    if (!defaultBus) throw notFound('BUS_NOT_FOUND', 'No active buses are available.');

    return {
      driverId,
      busId: defaultBus.busId,
      assignedAt: nowIso(),
      active: true,
      mode: 'OPEN_SELECTION',
      allowedBusIds: activeBuses.map((bus) => bus.busId),
    };
  }

  async validateDriverBusAssignment(driverId: string, busId: string) {
    const assignment = await this.assignments.findActiveByDriverId(driverId);

    if (!assignment) {
      return { checked: false as const };
    }

    if (assignment.busId !== busId) {
      throw new AppError(403, 'BUS_NOT_ASSIGNED', 'Driver is not assigned to this bus.');
    }

    return { checked: true as const, assignment };
  }
}

class RouteService {
  constructor(private readonly routes: RouteRepository) {}

  list() {
    return this.routes.list();
  }

  async get(routeId: string) {
    const route = await this.routes.findById(routeId);
    if (!route) throw notFound('ROUTE_NOT_FOUND', 'Route was not found.');
    return route;
  }
}

class StopService {
  constructor(private readonly stops: StopRepository) {}

  list(filter: { routeId?: string }) {
    return this.stops.list(filter);
  }

  async get(stopId: string) {
    const stop = await this.stops.findById(stopId);
    if (!stop) throw notFound('STOP_NOT_FOUND', 'Stop was not found.');
    return stop;
  }
}

class TripService {
  constructor(
    private readonly trips: TripRepository,
    private readonly buses: BusRepository,
    private readonly drivers: DriverRepository,
  ) {}

  list() {
    return this.trips.list();
  }

  async get(tripId: string) {
    const trip = await this.trips.findById(tripId);
    if (!trip) throw notFound('TRIP_NOT_FOUND', 'Trip was not found.');
    return trip;
  }

  async getActiveForBus(busId: string) {
    assertCanonicalBusId(busId);
    const bus = await this.buses.findById(busId);
    if (!bus) throw notFound('BUS_NOT_FOUND', 'Bus was not found.');

    const trip = await this.trips.findActiveByBusId(busId);
    if (!trip) throw notFound('TRIP_NOT_FOUND', 'Active trip was not found for this bus.');

    return trip;
  }

  async startForDriver(userId: string, rawPayload: unknown) {
    const payload = rawPayload && typeof rawPayload === 'object' ? (rawPayload as Record<string, unknown>) : {};
    const busId = typeof payload.busId === 'string' ? payload.busId : '';
    const deviceId = typeof payload.deviceId === 'string' ? payload.deviceId : null;
    assertCanonicalBusId(busId);

    const [driver, bus] = await Promise.all([this.drivers.findByUserId(userId), this.buses.findById(busId)]);
    if (!driver) throw notFound('DRIVER_NOT_FOUND', 'Driver was not found.');
    if (!driver.active) throw new AppError(403, 'DRIVER_DISABLED', 'Driver account is disabled.');
    if (!bus) throw notFound('BUS_NOT_FOUND', 'Bus was not found.');

    const existing = await this.trips.findActiveByBusId(busId);
    if (existing) {
      if (existing.driverId === driver.driverId) return existing;
      throw new AppError(409, 'BUS_ALREADY_ACTIVE', 'Bus already has an active trip.');
    }

    return this.trips.create({
      tripId: `trip_${randomUUID()}`,
      busId,
      driverId: driver.driverId,
      routeId: bus.routeId ?? 'ROUTE-CURRENT',
      status: 'ACTIVE',
      startedAt: nowIso(),
      endedAt: null,
      createdByDeviceId: deviceId,
    });
  }

  async stopForDriver(userId: string, tripId: string) {
    if (!tripId.startsWith('trip_')) throw badRequest('INVALID_TRIP_ID', 'Trip ID is invalid.');
    const driver = await this.drivers.findByUserId(userId);
    if (!driver) throw notFound('DRIVER_NOT_FOUND', 'Driver was not found.');

    const trip = await this.trips.findById(tripId);
    if (!trip) throw notFound('TRIP_NOT_FOUND', 'Trip was not found.');
    if (trip.driverId !== driver.driverId) throw new AppError(403, 'FORBIDDEN', 'Driver cannot stop this trip.');
    if (trip.status !== 'ACTIVE') return trip;

    const completed = await this.trips.complete(tripId, nowIso());
    if (!completed) throw notFound('TRIP_NOT_FOUND', 'Trip was not found.');
    return completed;
  }
}

class LocationService {
  constructor(
    private readonly buses: BusRepository,
    private readonly trips: TripRepository,
    private readonly currentLocations: CurrentLocationRepository,
    private readonly locationHistory: LocationHistoryRepository,
    private readonly events: LocationEventBus,
  ) {}

  async getCurrentForBus(busId: string) {
    assertCanonicalBusId(busId);
    const bus = await this.buses.findById(busId);
    if (!bus) throw notFound('BUS_NOT_FOUND', 'Bus was not found.');

    const location = await this.currentLocations.findByBusId(busId);
    if (!location) throw notFound('LOCATION_NOT_FOUND', 'Current location was not found for this bus.');

    return this.updateStatusIfNeeded(location);
  }

  async updateFromDevelopmentInjection(busId: string, rawPayload: unknown) {
    assertCanonicalBusId(busId);
    const input = parseDevelopmentLocationInput(rawPayload);
    return this.updateCurrentLocation(busId, input, { requireKnownTrip: true });
  }

  async updateFromDriverRealtime(rawPayload: unknown) {
    const input = parseRealtimeLocationUpdateInput(rawPayload);
    return this.updateCurrentLocation(input.busId, input, { requireKnownTrip: false });
  }

  async refreshStatuses(nowMs = Date.now()) {
    const changed: CurrentBusLocation[] = [];
    const locations = await this.currentLocations.list();

    for (const location of locations) {
      const nextStatus = computeBusRealtimeStatus(location.receivedAt, nowMs);
      if (nextStatus !== location.status) {
        const updated = await this.currentLocations.upsert({ ...location, status: nextStatus });
        this.events.publish(updated);
        changed.push(updated);
      }
    }

    return changed;
  }

  private async updateCurrentLocation(
    busId: string,
    input: DevelopmentLocationInput | RealtimeLocationUpdateInput,
    options: { requireKnownTrip: boolean },
  ) {
    const bus = await this.buses.findById(busId);
    if (!bus) throw notFound('BUS_NOT_FOUND', 'Bus was not found.');

    const trip = await this.trips.findById(input.tripId);
    if (options.requireKnownTrip && !trip) throw notFound('TRIP_NOT_FOUND', 'Trip was not found.');
    if (trip && trip.busId !== busId) throw new AppError(409, 'TRIP_NOT_ACTIVE', 'Trip is not active for this bus.');

    const location = await this.currentLocations.upsert({
      busId,
      tripId: input.tripId,
      latitude: input.latitude,
      longitude: input.longitude,
      accuracyMeters: input.accuracyMeters ?? null,
      speedMetersPerSecond: input.speedMetersPerSecond ?? null,
      headingDegrees: input.headingDegrees ?? null,
      recordedAt: input.recordedAt,
      receivedAt: nowIso(),
      status: 'LIVE',
    });

    await this.recordHistorySampleIfDue(location);
    this.events.publish(location);
    return location;
  }

  private async updateStatusIfNeeded(location: CurrentBusLocation) {
    const nextStatus = computeBusRealtimeStatus(location.receivedAt);

    if (nextStatus === location.status) {
      return location;
    }

    const updated = await this.currentLocations.upsert({ ...location, status: nextStatus });
    this.events.publish(updated);
    return updated;
  }

  private async recordHistorySampleIfDue(location: CurrentBusLocation) {
    const latest = await this.locationHistory.findLatestByBusId(location.busId);
    const sampleEveryMs = env.locationHistorySampleSeconds * 1000;

    if (latest && Date.parse(location.recordedAt) - Date.parse(latest.recordedAt) < sampleEveryMs) {
      return;
    }

    await this.locationHistory.insert({
      ...location,
      historyId: randomUUID(),
    });
  }
}

class StudentService {
  constructor(private readonly students: StudentRepository) {}

  async getForUser(userId: string) {
    const student = await this.students.findByUserId(userId);
    if (!student) throw notFound('STUDENT_NOT_FOUND', 'Student profile was not found.');
    return student;
  }

  async updatePreferences(
    userId: string,
    preferences: {
      busId?: string | null;
      routeId?: string | null;
      pinnedStopId?: string | null;
      stopAlias?: string;
      customPin?: { lat: number; lng: number } | null;
    },
  ) {
    const student = await this.students.findByUserId(userId);
    if (!student) throw notFound('STUDENT_NOT_FOUND', 'Student profile was not found.');
    return this.students.updatePreferences(userId, preferences);
  }
}

export function computeBusRealtimeStatus(receivedAt: string, nowMs = Date.now()): BusRealtimeStatus {
  const receivedAtMs = Date.parse(receivedAt);

  if (Number.isNaN(receivedAtMs)) {
    return 'OFFLINE';
  }

  const ageSeconds = Math.max(0, (nowMs - receivedAtMs) / 1000);

  if (ageSeconds > env.busOfflineAfterSeconds) {
    return 'OFFLINE';
  }

  if (ageSeconds > env.busStaleAfterSeconds) {
    return 'STALE';
  }

  return 'LIVE';
}

export function createDomainServices(repositories: DomainRepositories, events: LocationEventBus = locationEventBus) {
  return {
    buses: new BusService(repositories.buses),
    drivers: new DriverService(repositories.drivers),
    assignments: new AssignmentService(repositories.assignments, repositories.drivers, repositories.buses),
    routes: new RouteService(repositories.routes),
    stops: new StopService(repositories.stops),
    trips: new TripService(repositories.trips, repositories.buses, repositories.drivers),
    locations: new LocationService(
      repositories.buses,
      repositories.trips,
      repositories.currentLocations,
      repositories.locationHistory,
      events,
    ),
    students: new StudentService(repositories.students),
  };
}

export type DomainServices = ReturnType<typeof createDomainServices>;

export const domainServices = createDomainServices(createInMemoryRepositories());
