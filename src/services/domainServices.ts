import { randomUUID } from 'crypto';
import { hashPassword, verifyPassword } from '../auth/native/password';
import { validateStudentReferences } from '../domain/studentReferences';
import { AppError, badRequest, notFound } from '../domain/errors';
import type {
  AssignmentPresetMatch,
  AccountStatus,
  BusLiveState,
  BusBuddyNotification,
  BusRealtimeStatus,
  BusSchedule,
  BusShift,
  CurrentBusLocation,
  DevelopmentLocationInput,
  DriverAssignment,
  UserRole,
} from '../domain/models';
import {
  assertCanonicalBusId,
  parseCustomPin,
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
  AuthSessionRepository,
  BusRepository,
  ScheduleRepository,
  CurrentLocationRepository,
  DriverRepository,
  DomainRepositories,
  LocationHistoryRepository,
  RouteRepository,
  StopRepository,
  StudentRepository,
  StudentWhitelistRepository,
  TripRepository,
  UserRepository,
  NotificationRepository,
} from '../repositories/interfaces';
import { nowIso } from '../websocket/protocol';
import { locationEventBus, LocationEventBus } from './locationEvents';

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
    const user = await this.users.create({ userId, email, role: 'DRIVER', mustChangePassword: true });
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
    private readonly schedules: ScheduleRepository,
  ) {}

  list() {
    return this.assignments.list();
  }

  async getActiveForDriver(driverId: string) {
    const driver = await this.drivers.findById(driverId);
    if (!driver) throw notFound('DRIVER_NOT_FOUND', 'Driver was not found.');

    const assignment = await this.getOperationalAssignment(driverId);
    if (!assignment) throw notFound('ASSIGNMENT_NOT_FOUND', 'Active driver assignment was not found.');

    return assignment;
  }

  async getSelectionForDriver(driverId: string) {
    const driver = await this.drivers.findById(driverId);
    if (!driver) throw notFound('DRIVER_NOT_FOUND', 'Driver was not found.');

    const assignment = await this.getOperationalAssignment(driverId);
    if (assignment) return assignment;
    if ((await this.assignments.listActiveByDriverId(driverId)).length > 0) {
      throw new AppError(409, 'SHIFT_SCHEDULE_INACTIVE', 'A bus is assigned, but its shift schedule is disabled or incomplete.');
    }
    throw notFound('ASSIGNMENT_NOT_FOUND', 'No active driver assignment was found.');
  }

  async validateDriverBusAssignment(driverId: string, busId: string) {
    const assignment = await this.getOperationalAssignment(driverId);

    if (!assignment) {
      throw new AppError(403, 'BUS_NOT_ASSIGNED', 'Driver is not assigned to a bus for the active Admin preset.');
    }

    if (assignment.busId !== busId) {
      throw new AppError(403, 'BUS_NOT_ASSIGNED', 'Driver is not assigned to this bus.');
    }

    if (assignment.trackingWindowActive !== true) {
      throw new AppError(403, 'BUS_NOT_ASSIGNED', 'Driver tracking is outside the active shift window.');
    }

    return { checked: true as const, assignment };
  }

  private async getOperationalAssignment(driverId: string): Promise<DriverAssignment | null> {
    const assignments = await this.assignments.listActiveByDriverId(driverId);
    if (assignments.length === 0) return null;

    const enriched = await Promise.all(assignments.map((assignment) => this.withScheduleState(assignment)));
    const usable = enriched.filter((assignment) => assignment.scheduleActive !== false);
    if (usable.length === 0) return null;

    const due = usable.filter((assignment) => assignment.autoStartDue && assignment.scheduleStartTime);
    if (due.length > 0) {
      return due.sort((left, right) => minutesFromTime(right.scheduleStartTime) - minutesFromTime(left.scheduleStartTime))[0] ?? null;
    }

    const upcoming = usable.filter((assignment) => assignment.scheduleStartTime && !assignment.autoStartDue);
    if (upcoming.length > 0) {
      const now = currentMinutesInScheduleTimeZone();
      const minutesUntilStart = (assignment: DriverAssignment) =>
        (minutesFromTime(assignment.scheduleStartTime) - now + 1440) % 1440;
      return upcoming.sort((left, right) => minutesUntilStart(left) - minutesUntilStart(right))[0] ?? null;
    }

    return usable[0] ?? null;
  }

  private async withScheduleState(assignment: DriverAssignment): Promise<DriverAssignment> {
    const shift = assignment.shift ?? 'MORNING';
    const schedule = await this.schedules.findByBusAndShift(assignment.busId, shift);
    const serverTime = nowIso();
    const scheduleStartTime = schedule?.startTime ?? null;
    const scheduleEndTime = schedule?.endTime ?? null;
    const scheduleActive = Boolean(schedule?.active && scheduleStartTime !== null && scheduleEndTime !== null);
    const trackingWindowActive = schedule !== null && scheduleActive && isScheduleWindowActive(schedule);

    return {
      ...assignment,
      shift,
      scheduleStartTime,
      scheduleEndTime,
      scheduleActive,
      autoStartDue: trackingWindowActive,
      trackingWindowActive,
      serverTime,
      scheduleTimeZone: env.busScheduleTimeZone,
    };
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
    private readonly users: UserRepository,
    private readonly credentials: AuthCredentialRepository,
    private readonly students: StudentRepository,
    private readonly studentWhitelist: StudentWhitelistRepository,
    private readonly sessions: AuthSessionRepository,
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

  async usersList(input: unknown) {
    const query = input && typeof input === 'object' ? (input as Record<string, unknown>) : {};
    const role = query.role === undefined ? undefined : parseUserRole(query.role);
    return this.users.list({ role });
  }

  async createAdminUser(input: unknown) {
    const body = parseObject(input);
    const role = parseAdminRole(body.role ?? 'SUB_ADMIN');
    const email = parseEmail(body.email);
    const password = parsePassword(body.password);

    const existingUser = await this.users.findByEmail(email);
    if (existingUser) throw new AppError(409, 'EMAIL_ALREADY_REGISTERED', 'Email is already registered.');

    const user = await this.users.create({
      userId: `user_admin_${randomUUID()}`,
      email,
      role,
      mustChangePassword: true,
    });
    await this.credentials.upsert(await hashPassword(user.userId, password));
    return user;
  }

  async createStudentUser(adminUserId: string, input: unknown) {
    const body = parseObject(input);
    const email = parseEmail(body.email);
    const password = parsePassword(body.password);
    const name = parseRequiredText(body.name, 'Student name');
    const busId = parseOptionalText(body.busId);
    const routeId = parseOptionalText(body.routeId) ?? 'ROUTE-CURRENT';
    const studentCode = parseOptionalText(body.studentCode);
    const pinnedStopId = parseOptionalText(body.pinnedStopId);
    const stopAlias = parseOptionalText(body.stopAlias) ?? 'Home';
    await validateStudentReferences({ busId, routeId, pinnedStopId }, { buses: this.busRepository, routes: this.routes, stops: this.stops });

    if (busId) {
      assertCanonicalBusId(busId);
      const bus = await this.busRepository.findById(busId);
      if (!bus) throw notFound('BUS_NOT_FOUND', 'Bus was not found.');
    }

    const existingUser = await this.users.findByEmail(email);
    if (existingUser) throw new AppError(409, 'EMAIL_ALREADY_REGISTERED', 'Email is already registered.');

    const user = await this.users.create({
      userId: `user_student_${randomUUID()}`,
      email,
      role: 'STUDENT',
      mustChangePassword: true,
    });
    await this.credentials.upsert(await hashPassword(user.userId, password));
    await this.studentWhitelist.upsertMany([email], adminUserId);
    const student = await this.students.create({
      studentId: `student_${randomUUID()}`,
      userId: user.userId,
      name,
      studentCode,
      busId,
      routeId,
      pinnedStopId,
      stopAlias,
      customPin: null,
    });

    return { user, student };
  }

  async updateUserStatus(userId: string, input: unknown) {
    const body = parseObject(input);
    const status = parseAccountStatus(body.status);
    const updated = await this.users.updateAccount(userId, { status });
    if (!updated) throw notFound('USER_NOT_FOUND', 'User was not found.');
    if (status !== 'ACTIVE') await this.sessions.revokeAllForUser(userId, nowIso());
    return updated;
  }

  async resetUserPassword(userId: string, input: unknown) {
    const body = parseObject(input);
    const password = parsePassword(body.password);
    const user = await this.users.findById(userId);
    if (!user) throw notFound('USER_NOT_FOUND', 'User was not found.');
    await this.credentials.upsert(await hashPassword(user.userId, password));
    await this.sessions.revokeAllForUser(userId, nowIso());
    const updated = await this.users.updateAccount(userId, { mustChangePassword: true, status: 'ACTIVE', active: true });
    if (!updated) throw notFound('USER_NOT_FOUND', 'User was not found.');
    return updated;
  }

  async deleteUser(userId: string) {
    const user = await this.users.findById(userId);
    if (!user) throw notFound('USER_NOT_FOUND', 'User was not found.');
    if (user.role === 'DRIVER') {
      const driver = await this.driverRepository.findByUserId(userId);
      const hasTripHistory = driver ? (await this.trips.list()).some((trip) => trip.driverId === driver.driverId) : false;
      if (!hasTripHistory) {
        await this.driverRepository.deleteByUserId(userId);
      }
    }
    const deleted = await this.users.deleteById(userId);
    if (!deleted) throw notFound('USER_NOT_FOUND', 'User was not found.');
    return deleted;
  }

  async studentWhitelistList() {
    return this.studentWhitelist.list();
  }

  async upsertStudentWhitelist(adminUserId: string, input: unknown) {
    const body = parseObject(input);
    const emails = parseEmailList(body.emails);
    return this.studentWhitelist.upsertMany(emails, adminUserId);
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
        endTime: parseNullableTime(record.endTime),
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

  async updatePreset(presetId: string, input: unknown) {
    const existing = await this.presets.findById(presetId);
    if (!existing) throw notFound('PRESET_NOT_FOUND', 'Assignment preset was not found.');
    if (existing.active) {
      throw new AppError(409, 'ACTIVE_PRESET_LOCKED', 'Activate another preset before editing this active preset.');
    }

    const body = parseObject(input);
    const shift = parseShift(body.shift);
    const matches = parseMatches(body.matches);

    await this.assertMatchesExist(matches);
    const updated = await this.presets.update(presetId, {
      name: parseRequiredText(body.name, 'Preset name'),
      shift,
      matches,
    });
    if (!updated) throw notFound('PRESET_NOT_FOUND', 'Assignment preset was not found.');
    return updated;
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
        unassignedBuses.map((bus) => ({ busId: bus.busId, startTime: null, endTime: null })),
      );
    }
    await this.schedules.clearMissingForShift(preset.shift, assignedBusIds);

    return preset;
  }

  async deletePreset(presetId: string) {
    const existing = await this.presets.findById(presetId);
    if (!existing) throw notFound('PRESET_NOT_FOUND', 'Assignment preset was not found.');
    if (existing.active) {
      throw new AppError(409, 'ACTIVE_PRESET_LOCKED', 'Activate another preset before deleting this active preset.');
    }

    const deleted = await this.presets.delete(presetId);
    if (!deleted) throw notFound('PRESET_NOT_FOUND', 'Assignment preset was not found.');
    return deleted;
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
  private readonly pendingTripOps = new Map<string, Promise<unknown>>();

  private serialize<T>(busId: string, work: () => Promise<T>): Promise<T> {
    const previous = this.pendingTripOps.get(busId) ?? Promise.resolve();
    const next = previous.catch(() => {}).then(work);
    this.pendingTripOps.set(busId, next);
    return next.finally(() => {
      if (this.pendingTripOps.get(busId) === next) this.pendingTripOps.delete(busId);
    });
  }

  constructor(
    private readonly trips: TripRepository,
    private readonly buses: BusRepository,
    private readonly drivers: DriverRepository,
    private readonly assignments: AssignmentService,
    private readonly notifications?: NotificationService,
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

    return this.serialize(busId, async () => {
      const [driver, bus] = await Promise.all([this.drivers.findByUserId(userId), this.buses.findById(busId)]);
      if (!driver) throw notFound('DRIVER_NOT_FOUND', 'Driver was not found.');
      if (!driver.active) throw new AppError(403, 'DRIVER_DISABLED', 'Driver account is disabled.');
      if (!bus) throw notFound('BUS_NOT_FOUND', 'Bus was not found.');

      const { assignment } = await this.assignments.validateDriverBusAssignment(driver.driverId, busId);

      let existing = await this.trips.findActiveByBusId(busId);
      if (existing && assignment.scheduleStartTime && Date.parse(existing.startedAt) < currentWindowStart({ startTime: assignment.scheduleStartTime })) {
        await this.trips.complete(existing.tripId, nowIso());
        existing = null;
      }
      if (existing) {
        if (existing.driverId === driver.driverId) return existing;
        throw new AppError(409, 'BUS_ALREADY_ACTIVE', 'Bus already has an active trip.');
      }

      const trip = await this.trips.create({
        tripId: `trip_${randomUUID()}`,
        busId,
        driverId: driver.driverId,
        routeId: bus.routeId ?? 'ROUTE-CURRENT',
        status: 'ACTIVE',
        startedAt: nowIso(),
        endedAt: null,
        createdByDeviceId: deviceId,
      });
      await this.notifications?.notifyTripStarted(trip);
      return trip;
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

    return this.serialize(trip.busId, async () => {
      const current = await this.trips.findById(tripId);
      if (!current || current.status !== 'ACTIVE') return current ?? trip;
      const completed = await this.trips.complete(tripId, nowIso());
      if (!completed) throw notFound('TRIP_NOT_FOUND', 'Trip was not found.');
      return completed;
    });
  }
}

class LocationService {
  private readonly pendingWrites = new Map<string, Promise<unknown>>();

  private serialize<T>(busId: string, work: () => Promise<T>): Promise<T> {
    const previous = this.pendingWrites.get(busId) ?? Promise.resolve();
    const next = previous.catch(() => {}).then(work);
    this.pendingWrites.set(busId, next);
    return next.finally(() => { if (this.pendingWrites.get(busId) === next) this.pendingWrites.delete(busId); });
  }
  constructor(
    private readonly buses: BusRepository,
    private readonly trips: TripRepository,
    private readonly currentLocations: CurrentLocationRepository,
    private readonly locationHistory: LocationHistoryRepository,
    private readonly events: LocationEventBus,
    private readonly notifications?: NotificationService,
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
    return this.updateCurrentLocation(input.busId, input, { requireKnownTrip: true });
  }

  async refreshStatuses(nowMs = Date.now()) {
    const changed: CurrentBusLocation[] = [];
    const locations = await this.currentLocations.list();

    for (const location of locations) {
      const updated = await this.updateStatusIfNeeded(location, nowMs);
      if (updated.status !== location.status) changed.push(updated);
    }

    return changed;
  }

  private async updateCurrentLocation(
    busId: string,
    input: DevelopmentLocationInput | RealtimeLocationUpdateInput,
    options: { requireKnownTrip: boolean },
  ) {
    return this.serialize(busId, () => this.persistCurrentLocation(busId, input, options));
  }

  private async persistCurrentLocation(
    busId: string,
    input: DevelopmentLocationInput | RealtimeLocationUpdateInput,
    options: { requireKnownTrip: boolean },
  ) {
    const bus = await this.buses.findById(busId);
    if (!bus) throw notFound('BUS_NOT_FOUND', 'Bus was not found.');

    const trip = await this.trips.findById(input.tripId);
    if (options.requireKnownTrip && !trip) throw notFound('TRIP_NOT_FOUND', 'Trip was not found.');
    if (trip && (trip.busId !== busId || trip.status !== 'ACTIVE' || ('driverId' in input && trip.driverId !== input.driverId))) {
      throw new AppError(409, 'TRIP_NOT_ACTIVE', 'Trip is not active for this driver and bus.');
    }
    const previous = await this.currentLocations.findByBusId(busId);
    if (previous?.tripId === input.tripId && Date.parse(input.recordedAt) <= Date.parse(previous.recordedAt)) {
      return previous;
    }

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
    await this.notifications?.evaluateLocation(location);
    return location;
  }

  async refreshOneStatus(snapshot: CurrentBusLocation, nowMs = Date.now()) {
    return this.updateStatusIfNeeded(snapshot, nowMs);
  }

  private async updateStatusIfNeeded(snapshot: CurrentBusLocation, nowMs = Date.now()) {
    return this.serialize(snapshot.busId, async () => {
    // Re-read under the same lock as GPS writes so a sweep cannot restore old coordinates.
    const location = await this.currentLocations.findByBusId(snapshot.busId) ?? snapshot;
    const nextStatus = computeBusRealtimeStatus(location.receivedAt, nowMs);

    if (nextStatus === location.status) {
      return location;
    }

    const updated = await this.currentLocations.upsert({ ...location, status: nextStatus });
    this.events.publish(updated);
    if (nextStatus !== 'LIVE') await this.notifications?.notifyLocationUnavailable(updated);
    return updated;
    });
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

class BusLiveStateService {
  constructor(
    private readonly buses: BusRepository,
    private readonly schedules: ScheduleRepository,
    private readonly trips: TripRepository,
    private readonly currentLocations: CurrentLocationRepository,
  ) {}

  async getForBus(busId: string): Promise<BusLiveState> {
    assertCanonicalBusId(busId);
    const bus = await this.buses.findById(busId);
    if (!bus) throw notFound('BUS_NOT_FOUND', 'Bus was not found.');

    const [schedules, activeTrip, latestTrip, currentLocation] = await Promise.all([
      this.schedules.list(),
      this.trips.findActiveByBusId(busId),
      this.trips.findLatestByBusId(busId),
      this.currentLocations.findByBusId(busId),
    ]);
    const activeSchedules = schedules.filter((schedule) => (
      schedule.busId === busId &&
      schedule.active &&
      schedule.startTime &&
      schedule.endTime
    ));
    const schedule = activeSchedules.find(isScheduleWindowActive) ?? null;

    if (!schedule) {
      const tripState = scheduleStateOutsideWindow(activeSchedules);
      return {
        busId,
        tripState,
        locationState: 'HIDDEN',
        withinShiftWindow: false,
        shift: null,
        scheduleStartTime: null,
        scheduleEndTime: null,
        activeTripId: null,
        lastTripId: latestTrip?.tripId ?? null,
        location: null,
        lastUpdatedAt: null,
        message: messageForTripState(tripState),
      };
    }

    if (!activeTrip || Date.parse(activeTrip.startedAt) < currentWindowStart(schedule)) {
      const tripState = latestTrip?.status === 'COMPLETED' && Date.parse(latestTrip.endedAt ?? '') >= currentWindowStart(schedule) ? 'TRIP_COMPLETED' : 'WAITING_FOR_DRIVER';
      return {
        busId,
        tripState,
        locationState: 'NO_LOCATION_YET',
        withinShiftWindow: true,
        shift: schedule.shift,
        scheduleStartTime: schedule.startTime,
        scheduleEndTime: schedule.endTime,
        activeTripId: null,
        lastTripId: latestTrip?.tripId ?? null,
        location: null,
        lastUpdatedAt: null,
        message: messageForTripState(tripState),
      };
    }

    const location =
      currentLocation?.tripId === activeTrip.tripId && isLocationVisible(currentLocation)
        ? { ...currentLocation, status: computeBusRealtimeStatus(currentLocation.receivedAt) }
        : null;
    const locationState = location ? location.status : 'NO_LOCATION_YET';

    return {
      busId,
      tripState: 'TRIP_ACTIVE',
      locationState,
      withinShiftWindow: true,
      shift: schedule.shift,
      scheduleStartTime: schedule.startTime,
      scheduleEndTime: schedule.endTime,
      activeTripId: activeTrip.tripId,
      lastTripId: latestTrip?.tripId ?? activeTrip.tripId,
      location,
      lastUpdatedAt: location?.receivedAt ?? null,
      message: messageForLocationState(locationState),
    };
  }
}

class NotificationService {
  constructor(
    private readonly notifications: NotificationRepository,
    private readonly students: StudentRepository,
    private readonly trips: TripRepository,
  ) {}

  listForUser(userId: string) {
    return this.notifications.listForUser(userId);
  }

  async markRead(userId: string, notificationId: string) {
    const notification = await this.notifications.markRead(notificationId, userId, nowIso());
    if (!notification) throw notFound('NOTIFICATION_NOT_FOUND', 'Notification was not found.');
    return notification;
  }

  async notifyTripStarted(trip: { busId: string; tripId: string }) {
    const students = await this.students.list({ busId: trip.busId });
    await Promise.all(students.map((student) => this.createStudentNotification({
      type: 'BUS_STARTED',
      userId: student.userId,
      busId: trip.busId,
      tripId: trip.tripId,
      title: `Bus ${displayBusId(trip.busId)} has started`,
      body: 'Your assigned bus has started sharing location.',
      priority: 'NORMAL',
      dedupeKey: `BUS_STARTED:${trip.tripId}:${student.userId}`,
    })));
  }

  async evaluateLocation(location: CurrentBusLocation) {
    const trip = await this.trips.findById(location.tripId);
    if (!trip || trip.status !== 'ACTIVE') return;
    const students = await this.students.list({ busId: location.busId });
    await Promise.all(students.map(async (student) => {
      if (!student.customPin) return;
      const distanceMeters = haversineMeters(location.latitude, location.longitude, student.customPin.lat, student.customPin.lng);
      const speed = Number(location.speedMetersPerSecond || 0);
      const etaMinutes = speed >= 2 ? distanceMeters / speed / 60 : null;

      if (etaMinutes !== null && etaMinutes <= env.notificationArrivingSoonMinutes) {
        await this.createStudentNotification({
          type: 'BUS_ARRIVING_SOON',
          userId: student.userId,
          busId: location.busId,
          tripId: location.tripId,
          title: `Bus arrives in about ${env.notificationArrivingSoonMinutes} minutes`,
          body: 'Please start moving toward your marked stop.',
          priority: 'HIGH',
          dedupeKey: `BUS_ARRIVING_SOON:${location.tripId}:${student.userId}`,
        });
      }

      if (distanceMeters <= env.notificationNearStopMeters) {
        await this.createStudentNotification({
          type: 'BUS_NEAR_STOP',
          userId: student.userId,
          busId: location.busId,
          tripId: location.tripId,
          title: `Bus ${displayBusId(location.busId)} is near your stop`,
          body: 'Your bus is close to your marked location.',
          priority: 'HIGH',
          dedupeKey: `BUS_NEAR_STOP:${location.tripId}:${student.userId}`,
        });
      }
    }));
  }

  async notifyLocationUnavailable(location: CurrentBusLocation) {
    const trip = await this.trips.findById(location.tripId);
    if (!trip || trip.status !== 'ACTIVE') return;
    const students = await this.students.list({ busId: location.busId });
    await Promise.all(students.map((student) => this.createStudentNotification({
      type: 'BUS_LOCATION_UNAVAILABLE',
      userId: student.userId,
      busId: location.busId,
      tripId: location.tripId,
      title: `Bus ${displayBusId(location.busId)} location is delayed`,
      body: 'The bus trip is active, but location updates are delayed right now.',
      priority: 'NORMAL',
      dedupeKey: `BUS_LOCATION_UNAVAILABLE:${location.status}:${location.tripId}:${student.userId}`,
    })));
  }

  private createStudentNotification(input: {
    type: BusBuddyNotification['type'];
    userId: string;
    busId: string;
    tripId: string;
    title: string;
    body: string;
    priority: BusBuddyNotification['priority'];
    dedupeKey: string;
  }) {
    return this.notifications.create({
      notificationId: `notification_${randomUUID()}`,
      audience: 'STUDENT',
      ...input,
    });
  }
}

class StudentService {
  constructor(
    private readonly students: StudentRepository,
    private readonly buses: BusRepository,
    private readonly routes: RouteRepository,
    private readonly stops: StopRepository,
  ) {}

  async getForUser(userId: string) {
    const student = await this.students.findByUserId(userId);
    if (!student) throw notFound('STUDENT_NOT_FOUND', 'Student profile was not found.');
    return student;
  }

  async updatePreferences(userId: string, rawPreferences: unknown) {
    const student = await this.students.findByUserId(userId);
    if (!student) throw notFound('STUDENT_NOT_FOUND', 'Student profile was not found.');
    const input = parseObject(rawPreferences);

    let busId: string | null | undefined = undefined;
    if (input.busId !== undefined) {
      busId = parseOptionalText(input.busId);
      if (busId) {
        assertCanonicalBusId(busId);
        const bus = await this.buses.findById(busId);
        if (!bus) throw notFound('BUS_NOT_FOUND', 'Bus was not found.');
      }
    }

    const routeId = input.routeId !== undefined ? parseOptionalText(input.routeId) : undefined;
    const pinnedStopId = input.pinnedStopId !== undefined ? parseOptionalText(input.pinnedStopId) : undefined;
    const stopAlias = input.stopAlias !== undefined ? (parseOptionalText(input.stopAlias) ?? 'Home') : undefined;
    const customPin = input.customPin !== undefined ? parseCustomPin(input.customPin) : undefined;

    await validateStudentReferences({
      busId: busId === undefined ? student.busId : busId,
      routeId: routeId === undefined ? student.routeId : routeId,
      pinnedStopId: pinnedStopId === undefined ? student.pinnedStopId : pinnedStopId,
    }, { buses: this.buses, routes: this.routes, stops: this.stops });

    return this.students.updatePreferences(userId, {
      ...(busId !== undefined ? { busId } : {}),
      ...(routeId !== undefined ? { routeId } : {}),
      ...(pinnedStopId !== undefined ? { pinnedStopId } : {}),
      ...(stopAlias !== undefined ? { stopAlias } : {}),
      ...(customPin !== undefined ? { customPin } : {}),
    });
  }
}

class PasswordService {
  constructor(
    private readonly users: UserRepository,
    private readonly credentials: AuthCredentialRepository,
    private readonly sessions: AuthSessionRepository,
  ) {}

  async changePassword(userId: string, input: unknown) {
    const body = parseObject(input);
    const password = parsePassword(body.password);
    const user = await this.users.findById(userId);
    if (!user) throw notFound('USER_NOT_FOUND', 'User was not found.');
    const current = await this.credentials.findByUserId(userId);
    if (typeof body.currentPassword !== 'string' || !body.currentPassword) {
      throw badRequest('CURRENT_PASSWORD_REQUIRED', 'Current password is required.');
    }
    if (!current || !(await verifyPassword(body.currentPassword, current))) {
      throw new AppError(401, 'AUTH_INVALID', 'Current password is incorrect.');
    }
    await this.credentials.upsert(await hashPassword(user.userId, password));
    await this.sessions.revokeAllForUser(userId, nowIso());
    const updated = await this.users.updateAccount(userId, { mustChangePassword: false });
    if (!updated) throw notFound('USER_NOT_FOUND', 'User was not found.');
    return updated;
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

function createScopedDomainServices(repositories: DomainRepositories, events: LocationEventBus) {
  const buses = new BusService(repositories.buses);
  const drivers = new DriverService(repositories.drivers, repositories.users, repositories.authCredentials);
  const assignments = new AssignmentService(repositories.assignments, repositories.drivers, repositories.buses, repositories.schedules);
  const notifications = new NotificationService(repositories.notifications, repositories.students, repositories.trips);
  const liveStates = new BusLiveStateService(
    repositories.buses,
    repositories.schedules,
    repositories.trips,
    repositories.currentLocations,
  );

  return {
    buses,
    drivers,
    assignments,
    routes: new RouteService(repositories.routes),
    stops: new StopService(repositories.stops),
    trips: new TripService(repositories.trips, repositories.buses, repositories.drivers, assignments, notifications),
    locations: new LocationService(
      repositories.buses,
      repositories.trips,
      repositories.currentLocations,
      repositories.locationHistory,
      events,
      notifications,
    ),
    liveStates,
    notifications,
    students: new StudentService(repositories.students, repositories.buses, repositories.routes, repositories.stops),
    passwords: new PasswordService(repositories.users, repositories.authCredentials, repositories.authSessions),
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
      repositories.users,
      repositories.authCredentials,
      repositories.students,
      repositories.studentWhitelist,
      repositories.authSessions,
    ),
  };
}

function isScheduleWindowActive(schedule: BusSchedule): boolean {
  if (!schedule.active || !schedule.startTime || !schedule.endTime) return false;
  const current = currentMinutesInScheduleTimeZone();
  const start = minutesFromTime(schedule.startTime);
  const end = minutesFromTime(schedule.endTime);
  if (start === end) return false;
  if (start < end) return current >= start && current < end;
  return current >= start || current < end;
}

function currentMinutesInScheduleTimeZone(now = new Date()): number {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: env.busScheduleTimeZone,
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(now);
  const hour = Number(parts.find((part) => part.type === 'hour')?.value ?? 0);
  const minute = Number(parts.find((part) => part.type === 'minute')?.value ?? 0);
  return hour * 60 + minute;
}

function currentWindowStart(schedule: Pick<BusSchedule, 'startTime'>): number {
  const now = new Date();
  const elapsedMinutes = (currentMinutesInScheduleTimeZone(now) - minutesFromTime(schedule.startTime) + 1440) % 1440;
  return now.getTime() - elapsedMinutes * 60000 - now.getSeconds() * 1000 - now.getMilliseconds();
}

function scheduleStateOutsideWindow(schedules: BusSchedule[]): BusLiveState['tripState'] {
  if (schedules.length === 0) return 'NO_TRIP_SCHEDULED_NOW';
  const current = currentMinutesInScheduleTimeZone();
  const hasUpcomingToday = schedules.some((schedule) => {
    const start = minutesFromTime(schedule.startTime);
    const end = minutesFromTime(schedule.endTime);
    if (start === end) return false;
    if (start < end) return current < start;
    return current < start && current >= end;
  });
  return hasUpcomingToday ? 'WAITING_FOR_SHIFT' : 'SHIFT_ENDED';
}

function isLocationVisible(location: CurrentBusLocation): boolean {
  const receivedAtMs = Date.parse(location.receivedAt);
  if (Number.isNaN(receivedAtMs)) return false;
  return Date.now() - receivedAtMs <= env.lastLocationVisibleMinutes * 60 * 1000;
}

function messageForTripState(state: BusLiveState['tripState']): string {
  if (state === 'NO_TRIP_SCHEDULED_NOW' || state === 'SHIFT_ENDED') return 'No trip is active for this bus at this hour.';
  if (state === 'WAITING_FOR_SHIFT') return 'This bus is scheduled for a later shift.';
  if (state === 'WAITING_FOR_DRIVER') return 'The bus has not started yet.';
  if (state === 'TRIP_COMPLETED') return 'The latest trip for this shift has been completed.';
  return 'Bus location is updating now.';
}

function messageForLocationState(state: BusLiveState['locationState']): string {
  if (state === 'LIVE') return 'Bus location is updating now.';
  if (state === 'STALE') return 'The trip is active, but the latest location update is delayed.';
  if (state === 'OFFLINE') return 'The trip is active, but location updates are unavailable right now.';
  if (state === 'NO_LOCATION_YET') return 'The trip is active, but no location has been received yet.';
  return 'No trip is active for this bus at this hour.';
}

function haversineMeters(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const radiusMeters = 6371000;
  const toRadians = (value: number) => (value * Math.PI) / 180;
  const dLat = toRadians(lat2 - lat1);
  const dLon = toRadians(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRadians(lat1)) * Math.cos(toRadians(lat2)) * Math.sin(dLon / 2) ** 2;
  return radiusMeters * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function displayBusId(busId: string): string {
  return busId.replace(/^bus[_-]/i, '');
}

function minutesFromTime(value: string | null | undefined): number {
  if (!value) return Number.MAX_SAFE_INTEGER;
  const [hour = '0', minute = '0'] = value.split(':');
  return Number(hour) * 60 + Number(minute);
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

function parseUserRole(value: unknown): UserRole {
  if (value === 'STUDENT' || value === 'DRIVER' || value === 'SUPER_ADMIN' || value === 'SUB_ADMIN' || value === 'ADMIN') return value;
  throw badRequest('INVALID_ROLE', 'Role must be SUPER_ADMIN, SUB_ADMIN, DRIVER, or STUDENT.');
}

function parseAdminRole(value: unknown): UserRole {
  if (value === 'SUPER_ADMIN' || value === 'SUB_ADMIN') return value;
  throw badRequest('INVALID_ROLE', 'Admin role must be SUPER_ADMIN or SUB_ADMIN.');
}

function parseAccountStatus(value: unknown): AccountStatus {
  if (value === 'ACTIVE' || value === 'SUSPENDED' || value === 'BANNED' || value === 'REVOKED') return value;
  throw badRequest('INVALID_STATUS', 'Status must be ACTIVE, SUSPENDED, BANNED, or REVOKED.');
}

function parseEmailList(value: unknown): string[] {
  const emails = parseArray(value, 'emails').map(parseEmail);
  if (emails.length === 0) throw badRequest('INVALID_EMAIL_LIST', 'At least one student email is required.');
  return [...new Set(emails)];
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

export type DomainServices = ReturnType<typeof createScopedDomainServices>;

export function createDomainServices(repositories: DomainRepositories, events: LocationEventBus = locationEventBus): DomainServices {
  const services = createScopedDomainServices(repositories, events);
  if (!repositories.withTransaction) return services;

  const run = async <T>(key: string, work: (scoped: DomainServices) => Promise<T>): Promise<T> => {
    const pending: CurrentBusLocation[] = [];
    const buffered = new LocationEventBus();
    buffered.subscribe((location) => pending.push(location));
    const result = await repositories.withTransaction!(key, (scoped) => work(createScopedDomainServices(scoped, buffered)));
    // Never broadcast changes from a transaction that later rolls back.
    for (const location of pending) events.publish(location);
    return result;
  };
  services.trips.startForDriver = async (userId, input) => {
    const body = parseObject(input);
    const busId = parseRequiredText(body.busId, 'busId');
    assertCanonicalBusId(busId);
    return run(`bus:${busId}`, (scoped) => scoped.trips.startForDriver(userId, body));
  };
  services.trips.stopForDriver = async (userId, tripId) => {
    const trip = await repositories.trips.findById(tripId);
    if (!trip) throw notFound('TRIP_NOT_FOUND', 'Trip was not found.');
    return run(`bus:${trip.busId}`, (scoped) => scoped.trips.stopForDriver(userId, tripId));
  };
  services.locations.updateFromDriverRealtime = async (payload) => {
    const parsed = parseRealtimeLocationUpdateInput(payload);
    return run(`bus:${parsed.busId}`, (scoped) => scoped.locations.updateFromDriverRealtime(payload));
  };
  services.locations.updateFromDevelopmentInjection = async (busId, payload) => {
    assertCanonicalBusId(busId);
    return run(`bus:${busId}`, (scoped) => scoped.locations.updateFromDevelopmentInjection(busId, payload));
  };
  services.locations.getCurrentForBus = async (busId) => {
    assertCanonicalBusId(busId);
    return run(`bus:${busId}`, (scoped) => scoped.locations.getCurrentForBus(busId));
  };
  services.locations.refreshStatuses = async (nowMs = Date.now()) => {
    const changed: CurrentBusLocation[] = [];
    for (const snapshot of await repositories.currentLocations.list()) {
      const location = await run(`bus:${snapshot.busId}`, (scoped) => scoped.locations.refreshOneStatus(snapshot, nowMs));
      if (location.status !== snapshot.status) changed.push(location);
    }
    return changed;
  };
  services.students.updatePreferences = (userId, input) => run(`student:${userId}`, (scoped) => scoped.students.updatePreferences(userId, input));
  services.passwords.changePassword = (userId, input) => run(`auth:${userId}`, (scoped) => scoped.passwords.changePassword(userId, input));
  services.admin.resetUserPassword = (userId, input) => run(`auth:${userId}`, (scoped) => scoped.admin.resetUserPassword(userId, input));
  services.admin.updateUserStatus = (userId, input) => run(`auth:${userId}`, (scoped) => scoped.admin.updateUserStatus(userId, input));
  services.admin.deleteUser = (userId) => run(`auth:${userId}`, (scoped) => scoped.admin.deleteUser(userId));
  // Preset flags, operational assignments, and disabled-bus schedules commit together.
  services.admin.activatePreset = (adminId, presetId) => run('admin:scheduling', (scoped) => scoped.admin.activatePreset(adminId, presetId));
  services.admin.saveSchedules = (input) => run('admin:scheduling', (scoped) => scoped.admin.saveSchedules(input));
  services.admin.updatePreset = (presetId, input) => run('admin:scheduling', (scoped) => scoped.admin.updatePreset(presetId, input));
  services.admin.deletePreset = (presetId) => run('admin:scheduling', (scoped) => scoped.admin.deletePreset(presetId));
  services.admin.createAdminUser = async (input) => {
    const email = parseEmail(parseObject(input).email);
    return run(`register:${email}`, (scoped) => scoped.admin.createAdminUser(input));
  };
  services.admin.createStudentUser = async (adminId, input) => {
    const email = parseEmail(parseObject(input).email);
    return run(`register:${email}`, (scoped) => scoped.admin.createStudentUser(adminId, input));
  };
  services.drivers.create = async (input) => {
    const email = parseEmail(parseObject(input).email);
    return run(`register:${email}`, (scoped) => scoped.drivers.create(input));
  };
  return services;
}

export const domainServices = createDomainServices(createInMemoryRepositories());
