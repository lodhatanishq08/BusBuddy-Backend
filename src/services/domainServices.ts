import { randomUUID } from 'crypto';
import { hashPassword } from '../auth/native/password';
import { AppError, badRequest, notFound } from '../domain/errors';
import type { AssignmentPresetMatch, BusRealtimeStatus, BusShift, CurrentBusLocation, DevelopmentLocationInput } from '../domain/models';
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
  AssignmentPresetRepository,
  AuthCredentialRepository,
  BusRepository,
  ScheduleRepository,
  CurrentLocationRepository,
  DriverRepository,
  DomainRepositories,
  LocationHistoryRepository,
  RouteRepository,
  StopRepository,
  StudentRepository,
  TripRepository,
  UserRepository,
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

  async create(rawInput: unknown) {
    const input = parseObject(rawInput);
    const displayNumber = parseDisplayNumber(input.displayNumber ?? input.busNumber ?? input.number);
    const busId = `bus_${displayNumber}`;
    const existing = await this.buses.findById(busId);
    if (existing) throw new AppError(409, 'BUS_ALREADY_EXISTS', 'Bus already exists.');

    return this.buses.create({
      busId,
      displayNumber,
      displayName: parseOptionalText(input.displayName) ?? `Bus ${displayNumber}`,
      routeId: parseOptionalText(input.routeId) ?? 'ROUTE-CURRENT',
      active: parseOptionalBoolean(input.active) ?? true,
    });
  }
}

class DriverService {
  constructor(
    private readonly drivers: DriverRepository,
    private readonly users: UserRepository,
    private readonly credentials: AuthCredentialRepository,
  ) {}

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

  async create(rawInput: unknown) {
    const input = parseObject(rawInput);
    const displayName = parseRequiredText(input.displayName ?? input.name, 'Driver name');
    const email = parseEmail(input.email);
    const password = parsePassword(input.password);

    const existingUser = await this.users.findByEmail(email);
    if (existingUser) throw new AppError(409, 'EMAIL_ALREADY_REGISTERED', 'Email is already registered.');

    const userId = `user_driver_${randomUUID()}`;
    const driverId = `driver_${randomUUID()}`;
    const user = await this.users.create({ userId, email, role: 'DRIVER' });
    await this.credentials.upsert(await hashPassword(user.userId, password));

    return this.drivers.create({
      driverId,
      userId,
      displayName,
      active: true,
    });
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
    throw notFound('ASSIGNMENT_NOT_FOUND', 'No active driver assignment was found.');
  }

  async validateDriverBusAssignment(driverId: string, busId: string) {
    const assignment = await this.assignments.findActiveByDriverId(driverId);

    if (!assignment) {
      throw new AppError(403, 'BUS_NOT_ASSIGNED', 'Driver is not assigned to a bus for the active Admin preset.');
    }

    if (assignment.busId !== busId) {
      throw new AppError(403, 'BUS_NOT_ASSIGNED', 'Driver is not assigned to this bus.');
    }

    return { checked: true as const, assignment };
  }
}

class AdminService {
  constructor(
    private readonly buses: BusService,
    private readonly drivers: DriverService,
    private readonly assignments: AssignmentRepository,
    private readonly schedules: ScheduleRepository,
    private readonly presets: AssignmentPresetRepository,
    private readonly busRepository: BusRepository,
    private readonly driverRepository: DriverRepository,
    private readonly trips: TripRepository,
    private readonly currentLocations: CurrentLocationRepository,
    private readonly routes: RouteRepository,
    private readonly stops: StopRepository,
  ) {}

  async dashboard() {
    return {
      buses: await this.busRepository.list(),
      drivers: await this.driverRepository.list(),
      assignments: await this.assignments.list(),
      schedules: await this.schedules.list(),
      presets: await this.presets.list(),
      routes: await this.routes.list(),
      stops: await this.stops.list(),
      trips: await this.trips.list(),
      locations: await this.currentLocations.list(),
    };
  }

  createBus(input: unknown) {
    return this.buses.create(input);
  }

  createDriver(input: unknown) {
    return this.drivers.create(input);
  }

  saveSchedules(input: unknown) {
    const body = parseObject(input);
    const shift = parseShift(body.shift);
    const schedules = parseArray(body.schedules, 'schedules').map((schedule) => {
      const record = parseObject(schedule);
      const busId = parseRequiredText(record.busId, 'busId');
      assertCanonicalBusId(busId);
      return {
        busId,
        startTime: parseNullableTime(record.startTime),
      };
    });
    return this.schedules.upsertMany(shift, schedules);
  }

  async createPreset(input: unknown) {
    const body = parseObject(input);
    const shift = parseShift(body.shift);
    const matches = parseMatches(body.matches);

    await this.assertMatchesExist(matches);
    return this.presets.create({
      presetId: `preset_${randomUUID()}`,
      name: parseRequiredText(body.name, 'Preset name'),
      shift,
      matches,
    });
  }

  async activatePreset(adminUserId: string, presetId: string) {
    const preset = await this.presets.activate(presetId);
    if (!preset) throw notFound('PRESET_NOT_FOUND', 'Assignment preset was not found.');

    await this.assignments.replaceActiveForShift(preset.shift, preset.matches, adminUserId);
    const assignedBusIds = preset.matches.map((match) => match.busId);
    const assignedBusSet = new Set(assignedBusIds);
    const unassignedBuses = (await this.busRepository.list()).filter((bus) => !assignedBusSet.has(bus.busId));
    if (unassignedBuses.length > 0) {
      await this.schedules.upsertMany(
        preset.shift,
        unassignedBuses.map((bus) => ({ busId: bus.busId, startTime: null })),
      );
    }
    await this.schedules.clearMissingForShift(preset.shift, assignedBusIds);

    return preset;
  }

  private async assertMatchesExist(matches: AssignmentPresetMatch[]) {
    for (const match of matches) {
      assertCanonicalBusId(match.busId);
      const [bus, driver] = await Promise.all([
        this.busRepository.findById(match.busId),
        this.driverRepository.findById(match.driverId),
      ]);
      if (!bus) throw notFound('BUS_NOT_FOUND', `Bus ${match.busId} was not found.`);
      if (!driver) throw notFound('DRIVER_NOT_FOUND', `Driver ${match.driverId} was not found.`);
    }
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
    private readonly assignments: AssignmentRepository,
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

    const assignment = await this.assignments.findActiveByDriverId(driver.driverId);
    if (!assignment) {
      throw new AppError(403, 'BUS_NOT_ASSIGNED', 'Driver is not assigned to a bus for the active Admin preset.');
    }
    if (assignment.busId !== busId) {
      throw new AppError(403, 'BUS_NOT_ASSIGNED', 'Driver is not assigned to this bus.');
    }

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
  const buses = new BusService(repositories.buses);
  const drivers = new DriverService(repositories.drivers, repositories.users, repositories.authCredentials);

  return {
    buses,
    drivers,
    assignments: new AssignmentService(repositories.assignments, repositories.drivers, repositories.buses),
    routes: new RouteService(repositories.routes),
    stops: new StopService(repositories.stops),
    trips: new TripService(repositories.trips, repositories.buses, repositories.drivers, repositories.assignments),
    locations: new LocationService(
      repositories.buses,
      repositories.trips,
      repositories.currentLocations,
      repositories.locationHistory,
      events,
    ),
    students: new StudentService(repositories.students),
    admin: new AdminService(
      buses,
      drivers,
      repositories.assignments,
      repositories.schedules,
      repositories.assignmentPresets,
      repositories.buses,
      repositories.drivers,
      repositories.trips,
      repositories.currentLocations,
      repositories.routes,
      repositories.stops,
    ),
  };
}

function parseObject(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw badRequest('INVALID_INPUT', 'Expected a JSON object.');
  }
  return value as Record<string, unknown>;
}

function parseArray(value: unknown, fieldName: string): unknown[] {
  if (!Array.isArray(value)) throw badRequest('INVALID_INPUT', `${fieldName} must be an array.`);
  return value;
}

function parseRequiredText(value: unknown, fieldName: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw badRequest('INVALID_INPUT', `${fieldName} is required.`);
  }
  return value.trim();
}

function parseOptionalText(value: unknown): string | null {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string') throw badRequest('INVALID_INPUT', 'Expected a string value.');
  return value.trim() || null;
}

function parseOptionalBoolean(value: unknown): boolean | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'boolean') throw badRequest('INVALID_INPUT', 'Expected a boolean value.');
  return value;
}

function parseEmail(value: unknown): string {
  const email = parseRequiredText(value, 'Email').toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw badRequest('INVALID_EMAIL', 'A valid email is required.');
  }
  return email;
}

function parsePassword(value: unknown): string {
  if (typeof value !== 'string' || value.length < 8) {
    throw badRequest('INVALID_PASSWORD', 'Password must be at least 8 characters.');
  }
  return value;
}

function parseDisplayNumber(value: unknown): string {
  const displayNumber = parseRequiredText(value, 'Bus number');
  if (!/^\d+$/.test(displayNumber)) {
    throw badRequest('INVALID_BUS_NUMBER', 'Bus number must contain only digits.');
  }
  return displayNumber;
}

function parseShift(value: unknown): BusShift {
  if (value === 'MORNING' || value === 'EVENING') return value;
  throw badRequest('INVALID_SHIFT', 'Shift must be MORNING or EVENING.');
}

function parseNullableTime(value: unknown): string | null {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value !== 'string' || !/^\d{2}:\d{2}$/.test(value)) {
    throw badRequest('INVALID_TIME', 'Time must be HH:mm or null.');
  }
  const [hours, minutes] = value.split(':').map(Number);
  if (hours > 23 || minutes > 59) throw badRequest('INVALID_TIME', 'Time must be HH:mm or null.');
  return value;
}

function parseMatches(value: unknown): AssignmentPresetMatch[] {
  const matches = parseArray(value, 'matches').map((match) => {
    const record = parseObject(match);
    return {
      busId: parseRequiredText(record.busId, 'busId'),
      driverId: parseRequiredText(record.driverId, 'driverId'),
    };
  });

  if (matches.length === 0) {
    throw badRequest('INVALID_MATCHES', 'At least one bus and driver match is required.');
  }

  const busIds = new Set(matches.map((match) => match.busId));
  const driverIds = new Set(matches.map((match) => match.driverId));
  if (busIds.size !== matches.length || driverIds.size !== matches.length) {
    throw badRequest('INVALID_MATCHES', 'Each bus and driver can appear only once in a preset.');
  }

  return matches;
}

export type DomainServices = ReturnType<typeof createDomainServices>;

export const domainServices = createDomainServices(createInMemoryRepositories());
