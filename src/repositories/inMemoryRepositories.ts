import { scryptSync } from 'crypto';
import { AppError } from '../domain/errors';
import type {
  AuthCredential,
  AuthSession,
  AssignmentPreset,
  BusBuddyNotification,
  Bus,
  BusRoute,
  BusSchedule,
  BusShift,
  CurrentBusLocation,
  Driver,
  DriverAssignment,
  LocationHistorySample,
  Stop,
  StudentEmailWhitelistEntry,
  StudentProfile,
  Trip,
  User,
  UserRole,
  AccountStatus,
} from '../domain/models';
import {
  seedAssignments,
  seedBuses,
  seedDrivers,
  seedRoutes,
  seedStops,
  seedTrips,
} from '../domain/seedData';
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
  NotificationRepository,
  RouteRepository,
  StopRepository,
  StudentRepository,
  StudentWhitelistRepository,
  TripRepository,
  UserRepository,
} from './interfaces';

export class InMemoryBusRepository implements BusRepository {
  private readonly buses = new Map(seedBuses.map((bus) => [bus.busId, bus]));

  async list(): Promise<Bus[]> {
    return [...this.buses.values()];
  }

  async findById(busId: string): Promise<Bus | null> {
    return this.buses.get(busId) ?? null;
  }

  async create(input: {
    busId: string;
    displayNumber: string;
    displayName: string;
    routeId?: string | null;
    active?: boolean;
  }): Promise<Bus> {
    const bus: Bus = {
      busId: input.busId,
      displayNumber: input.displayNumber,
      displayName: input.displayName,
      routeId: input.routeId ?? null,
      active: input.active ?? true,
    };
    this.buses.set(bus.busId, bus);
    return bus;
  }
}

export class InMemoryDriverRepository implements DriverRepository {
  private readonly drivers: Map<string, Driver>;

  constructor(drivers: Driver[] = seedDrivers) {
    this.drivers = new Map(drivers.map((driver) => [driver.driverId, driver]));
  }

  async list(): Promise<Driver[]> {
    return [...this.drivers.values()];
  }

  async findById(driverId: string): Promise<Driver | null> {
    return this.drivers.get(driverId) ?? null;
  }

  async findByUserId(userId: string): Promise<Driver | null> {
    return [...this.drivers.values()].find((driver) => driver.userId === userId) ?? null;
  }

  async create(input: {
    driverId: string;
    userId?: string | null;
    displayName: string;
    active?: boolean;
  }): Promise<Driver> {
    const driver: Driver = {
      driverId: input.driverId,
      userId: input.userId ?? null,
      displayName: input.displayName,
      active: input.active ?? true,
    };
    this.drivers.set(driver.driverId, driver);
    return driver;
  }

  async deleteByUserId(userId: string): Promise<Driver | null> {
    const driver = [...this.drivers.values()].find((candidate) => candidate.userId === userId);
    if (!driver) return null;
    this.drivers.delete(driver.driverId);
    return driver;
  }
}

export class InMemoryAssignmentRepository implements AssignmentRepository {
  private readonly assignments: DriverAssignment[];

  constructor(assignments: DriverAssignment[] = seedAssignments) {
    this.assignments = [...assignments];
  }

  async list(): Promise<DriverAssignment[]> {
    return [...this.assignments];
  }

  async findActiveByDriverId(driverId: string): Promise<DriverAssignment | null> {
    return this.assignments.find((assignment) => assignment.driverId === driverId && assignment.active) ?? null;
  }

  async listActiveByDriverId(driverId: string): Promise<DriverAssignment[]> {
    return this.assignments.filter((assignment) => assignment.driverId === driverId && assignment.active);
  }

  async replaceActiveForShift(
    shift: BusShift,
    matches: Array<{ driverId: string; busId: string }>,
    _updatedByUserId: string,
  ): Promise<DriverAssignment[]> {
    const now = new Date().toISOString();
    for (const assignment of this.assignments) {
      if ((assignment.shift ?? 'MORNING') === shift) {
        assignment.active = false;
      }
    }

    const nextAssignments = matches.map((match) => ({
      driverId: match.driverId,
      busId: match.busId,
      shift,
      assignedAt: now,
      active: true,
    }));
    this.assignments.push(...nextAssignments);
    return nextAssignments;
  }
}

export class InMemoryScheduleRepository implements ScheduleRepository {
  private readonly schedules = new Map<string, BusSchedule>();

  constructor(schedules: BusSchedule[] = []) {
    for (const schedule of schedules) {
      this.schedules.set(`${schedule.shift}:${schedule.busId}`, schedule);
    }
  }

  async list(): Promise<BusSchedule[]> {
    return [...this.schedules.values()];
  }

  async findByBusAndShift(busId: string, shift: BusShift): Promise<BusSchedule | null> {
    return this.schedules.get(`${shift}:${busId}`) ?? null;
  }

  async upsertMany(
    shift: BusShift,
    schedules: Array<{ busId: string; startTime: string | null; endTime?: string | null }>,
  ): Promise<BusSchedule[]> {
    const now = new Date().toISOString();
    for (const schedule of schedules) {
      const next: BusSchedule = {
        busId: schedule.busId,
        shift,
        startTime: schedule.startTime,
        endTime: schedule.endTime ?? null,
        active: schedule.startTime !== null && (schedule.endTime ?? null) !== null,
        updatedAt: now,
      };
      this.schedules.set(`${shift}:${schedule.busId}`, next);
    }
    return [...this.schedules.values()].filter((schedule) => schedule.shift === shift);
  }

  async clearMissingForShift(shift: BusShift, activeBusIds: string[]): Promise<BusSchedule[]> {
    const now = new Date().toISOString();
    const activeBusSet = new Set(activeBusIds);
    for (const [key, schedule] of this.schedules) {
      if (schedule.shift === shift && !activeBusSet.has(schedule.busId)) {
        this.schedules.set(key, { ...schedule, startTime: null, endTime: null, active: false, updatedAt: now });
      }
    }
    return [...this.schedules.values()].filter((schedule) => schedule.shift === shift);
  }
}

export class InMemoryAssignmentPresetRepository implements AssignmentPresetRepository {
  private readonly presets = new Map<string, AssignmentPreset>();

  async list(): Promise<AssignmentPreset[]> {
    return [...this.presets.values()];
  }

  async findById(presetId: string): Promise<AssignmentPreset | null> {
    return this.presets.get(presetId) ?? null;
  }

  async create(input: {
    presetId: string;
    name: string;
    shift: BusShift;
    matches: Array<{ driverId: string; busId: string }>;
  }): Promise<AssignmentPreset> {
    const now = new Date().toISOString();
    const preset: AssignmentPreset = {
      presetId: input.presetId,
      name: input.name,
      shift: input.shift,
      active: false,
      matches: [...input.matches],
      createdAt: now,
      updatedAt: now,
    };
    this.presets.set(preset.presetId, preset);
    return preset;
  }

  async activate(presetId: string): Promise<AssignmentPreset | null> {
    const preset = this.presets.get(presetId);
    if (!preset) return null;
    const now = new Date().toISOString();
    for (const [id, existing] of this.presets) {
      if (existing.shift === preset.shift) {
        this.presets.set(id, { ...existing, active: id === presetId, updatedAt: now });
      }
    }
    return this.presets.get(presetId) ?? null;
  }

  async update(
    presetId: string,
    input: {
      name: string;
      shift: BusShift;
      matches: Array<{ driverId: string; busId: string }>;
    },
  ): Promise<AssignmentPreset | null> {
    const preset = this.presets.get(presetId);
    if (!preset) return null;
    const updated = {
      ...preset,
      name: input.name,
      shift: input.shift,
      matches: [...input.matches],
      active: input.shift === preset.shift ? preset.active : false,
      updatedAt: new Date().toISOString(),
    };
    this.presets.set(presetId, updated);
    return updated;
  }

  async delete(presetId: string): Promise<AssignmentPreset | null> {
    const preset = this.presets.get(presetId);
    if (!preset) return null;
    this.presets.delete(presetId);
    return preset;
  }
}

export class InMemoryRouteRepository implements RouteRepository {
  private readonly routes = new Map(seedRoutes.map((route) => [route.routeId, route]));

  async list(): Promise<BusRoute[]> {
    return [...this.routes.values()];
  }

  async findById(routeId: string): Promise<BusRoute | null> {
    return this.routes.get(routeId) ?? null;
  }
}

export class InMemoryStopRepository implements StopRepository {
  private readonly stops = new Map(seedStops.map((stop) => [stop.stopId, stop]));

  async list(filter: { routeId?: string } = {}): Promise<Stop[]> {
    const stops = [...this.stops.values()];

    if (!filter.routeId) {
      return stops;
    }

    return stops.filter((stop) => stop.routeId === filter.routeId);
  }

  async findById(stopId: string): Promise<Stop | null> {
    return this.stops.get(stopId) ?? null;
  }
}

export class InMemoryTripRepository implements TripRepository {
  private readonly trips = new Map(seedTrips.map((trip) => [trip.tripId, trip]));

  async list(): Promise<Trip[]> {
    return [...this.trips.values()];
  }

  async findById(tripId: string): Promise<Trip | null> {
    return this.trips.get(tripId) ?? null;
  }

  async findActiveByBusId(busId: string): Promise<Trip | null> {
    return [...this.trips.values()].find((trip) => trip.busId === busId && trip.status === 'ACTIVE') ?? null;
  }

  async findLatestByBusId(busId: string): Promise<Trip | null> {
    return [...this.trips.values()]
      .filter((trip) => trip.busId === busId)
      .sort((left, right) => Date.parse(right.startedAt) - Date.parse(left.startedAt))[0] ?? null;
  }

  async create(trip: Trip): Promise<Trip> {
    if (trip.status === 'ACTIVE') {
      const active = [...this.trips.values()].find((t) => t.busId === trip.busId && t.status === 'ACTIVE');
      if (active) {
        throw new AppError(409, 'BUS_ALREADY_ACTIVE', 'Bus already has an active trip.');
      }
    }
    this.trips.set(trip.tripId, trip);
    return trip;
  }

  async complete(tripId: string, endedAt: string): Promise<Trip | null> {
    const trip = this.trips.get(tripId);
    if (!trip) return null;
    const completed: Trip = { ...trip, status: 'COMPLETED', endedAt };
    this.trips.set(tripId, completed);
    return completed;
  }
}

export class InMemoryCurrentLocationRepository implements CurrentLocationRepository {
  private readonly locations = new Map<string, CurrentBusLocation>();

  async list(): Promise<CurrentBusLocation[]> {
    return [...this.locations.values()];
  }

  async findByBusId(busId: string): Promise<CurrentBusLocation | null> {
    return this.locations.get(busId) ?? null;
  }

  async upsert(location: CurrentBusLocation): Promise<CurrentBusLocation> {
    this.locations.set(location.busId, location);
    return location;
  }
}

export class InMemoryLocationHistoryRepository implements LocationHistoryRepository {
  private readonly locations: LocationHistorySample[] = [];

  async findLatestByBusId(busId: string): Promise<LocationHistorySample | null> {
    return (
      this.locations
        .filter((location) => location.busId === busId)
        .sort((a, b) => Date.parse(b.recordedAt) - Date.parse(a.recordedAt))[0] ?? null
    );
  }

  async insert(location: LocationHistorySample): Promise<LocationHistorySample> {
    this.locations.push(location);
    return location;
  }
}

export class InMemoryUserRepository implements UserRepository {
  private readonly users: Map<string, User>;

  constructor(users: User[] = []) {
    this.users = new Map(users.map((user) => [user.userId, user]));
  }

  async list(filter: { role?: UserRole } = {}): Promise<User[]> {
    const users = [...this.users.values()];
    return filter.role ? users.filter((user) => user.role === filter.role) : users;
  }

  async findById(userId: string): Promise<User | null> {
    return this.users.get(userId) ?? null;
  }

  async findByEmail(email: string): Promise<User | null> {
    const normalizedEmail = email.toLowerCase();
    return [...this.users.values()].find((user) => user.email?.toLowerCase() === normalizedEmail) ?? null;
  }

  async findByUsername(username: string): Promise<User | null> {
    return [...this.users.values()].find((user) => user.username?.toLowerCase() === username.toLowerCase()) ?? null;
  }

  async create(input: {
    userId: string;
    email: string | null;
    username?: string | null;
    role: User['role'];
    mustChangePassword?: boolean;
  }): Promise<User> {
    const normalizedEmail = input.email?.toLowerCase() ?? null;
    const username = input.username?.toLowerCase() ?? null;
    const existing = normalizedEmail && await this.findByEmail(normalizedEmail);
    if (existing) {
      throw new AppError(409, 'EMAIL_ALREADY_REGISTERED', 'Email is already registered.');
    }
    if (username && await this.findByUsername(username)) {
      throw new AppError(409, 'USERNAME_ALREADY_REGISTERED', 'This username is taken. Choose another one.');
    }

    const now = new Date().toISOString();
    const user: User = {
      userId: input.userId,
      email: normalizedEmail,
      username,
      role: input.role,
      active: true,
      status: 'ACTIVE',
      mustChangePassword: input.mustChangePassword ?? false,
      createdAt: now,
      updatedAt: now,
    };
    this.users.set(user.userId, user);
    return user;
  }

  async updateAccount(
    userId: string,
    input: { status?: AccountStatus; active?: boolean; mustChangePassword?: boolean },
  ): Promise<User | null> {
    const user = this.users.get(userId);
    if (!user) return null;
    const status = input.status ?? user.status;
    const updated: User = {
      ...user,
      status,
      active: input.active ?? status === 'ACTIVE',
      mustChangePassword: input.mustChangePassword ?? user.mustChangePassword,
      updatedAt: new Date().toISOString(),
    };
    this.users.set(userId, updated);
    return updated;
  }

  async deleteById(userId: string): Promise<User | null> {
    const user = this.users.get(userId);
    if (!user) return null;
    this.users.delete(userId);
    return user;
  }
}

export class InMemoryAuthCredentialRepository implements AuthCredentialRepository {
  private readonly credentials: Map<string, AuthCredential>;

  constructor(credentials: AuthCredential[] = []) {
    this.credentials = new Map(credentials.map((credential) => [credential.userId, credential]));
  }

  async findByUserId(userId: string): Promise<AuthCredential | null> {
    return this.credentials.get(userId) ?? null;
  }

  async upsert(credential: AuthCredential): Promise<AuthCredential> {
    this.credentials.set(credential.userId, credential);
    return credential;
  }
}

export class InMemoryAuthSessionRepository implements AuthSessionRepository {
  private readonly sessions = new Map<string, AuthSession>();

  async revokeAllForUser(userId: string, revokedAt: string): Promise<void> {
    for (const [id, session] of this.sessions) {
      if (session.userId === userId && !session.revokedAt) this.sessions.set(id, { ...session, revokedAt });
    }
  }

  async create(session: AuthSession): Promise<AuthSession> {
    this.sessions.set(session.sessionId, session);
    return session;
  }

  async findById(sessionId: string): Promise<AuthSession | null> {
    return this.sessions.get(sessionId) ?? null;
  }

  async findByRefreshTokenHash(refreshTokenHash: string): Promise<AuthSession | null> {
    return [...this.sessions.values()].find((session) => session.refreshTokenHash === refreshTokenHash) ?? null;
  }

  async revoke(sessionId: string, revokedAt: string): Promise<AuthSession | null> {
    const session = this.sessions.get(sessionId);
    if (!session) return null;
    const revoked = { ...session, revokedAt };
    this.sessions.set(sessionId, revoked);
    return revoked;
  }

  async deleteExpired(nowIso: string): Promise<number> {
    const nowMs = Date.parse(nowIso);
    let deleted = 0;

    for (const session of this.sessions.values()) {
      if (Date.parse(session.expiresAt) < nowMs) {
        this.sessions.delete(session.sessionId);
        deleted += 1;
      }
    }

    return deleted;
  }
}

export class InMemoryStudentRepository implements StudentRepository {
  private readonly students = new Map<string, StudentProfile>();

  constructor(private readonly users: UserRepository) {}

  async list(filter: { busId?: string } = {}): Promise<StudentProfile[]> {
    const students = [...this.students.values()];
    return filter.busId ? students.filter((student) => student.busId === filter.busId) : students;
  }

  async findById(studentId: string): Promise<StudentProfile | null> {
    return this.students.get(studentId) ?? null;
  }

  async findByUserId(userId: string): Promise<StudentProfile | null> {
    return [...this.students.values()].find((student) => student.userId === userId) ?? null;
  }

  async create(input: {
    studentId: string;
    userId: string;
    name: string;
    studentCode?: string | null;
    busId?: string | null;
    routeId?: string | null;
    pinnedStopId?: string | null;
    stopAlias?: string;
    customPin?: { lat: number; lng: number } | null;
  }): Promise<StudentProfile> {
    const user = await this.users.findById(input.userId);
    const student: StudentProfile = {
      studentId: input.studentId,
      userId: input.userId,
      name: input.name,
      email: user?.email ?? null,
      studentCode: input.studentCode ?? null,
      busId: input.busId ?? null,
      routeId: input.routeId ?? null,
      pinnedStopId: input.pinnedStopId ?? null,
      stopAlias: input.stopAlias ?? 'Home',
      customPin: input.customPin ?? null,
    };
    this.students.set(student.studentId, student);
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
  ): Promise<StudentProfile> {
    const student = await this.findByUserId(userId);
    if (!student) {
      throw new Error('Student profile was not found.');
    }

    const updated: StudentProfile = {
      ...student,
      ...preferences,
      stopAlias: preferences.stopAlias ?? student.stopAlias,
    };
    this.students.set(updated.studentId, updated);
    return updated;
  }
}

export class InMemoryStudentWhitelistRepository implements StudentWhitelistRepository {
  private readonly entries = new Map<string, StudentEmailWhitelistEntry>();

  async list(): Promise<StudentEmailWhitelistEntry[]> {
    return [...this.entries.values()].sort((left, right) => left.email.localeCompare(right.email));
  }

  async findByEmail(email: string): Promise<StudentEmailWhitelistEntry | null> {
    return this.entries.get(email.toLowerCase()) ?? null;
  }

  async upsertMany(emails: string[], createdByUserId: string): Promise<StudentEmailWhitelistEntry[]> {
    const now = new Date().toISOString();
    for (const email of emails) {
      this.entries.set(email.toLowerCase(), {
        email: email.toLowerCase(),
        createdAt: now,
        createdByUserId,
      });
    }
    return this.list();
  }
}

export class InMemoryNotificationRepository implements NotificationRepository {
  private readonly notifications = new Map<string, BusBuddyNotification>();
  private readonly dedupeKeys = new Map<string, string>();

  async listForUser(userId: string, limit = 50): Promise<BusBuddyNotification[]> {
    return [...this.notifications.values()]
      .filter((notification) => notification.userId === userId)
      .sort((left, right) => Date.parse(right.createdAt) - Date.parse(left.createdAt))
      .slice(0, limit);
  }

  async create(input: {
    notificationId: string;
    type: BusBuddyNotification['type'];
    audience: BusBuddyNotification['audience'];
    userId: string;
    busId?: string | null;
    tripId?: string | null;
    title: string;
    body: string;
    priority?: BusBuddyNotification['priority'];
    actionUrl?: string | null;
    dedupeKey: string;
    sentAt?: string | null;
  }): Promise<BusBuddyNotification> {
    const existingId = this.dedupeKeys.get(input.dedupeKey);
    if (existingId) {
      const existing = this.notifications.get(existingId);
      if (existing) return existing;
    }

    const now = new Date().toISOString();
    const notification: BusBuddyNotification = {
      notificationId: input.notificationId,
      type: input.type,
      audience: input.audience,
      userId: input.userId,
      busId: input.busId ?? null,
      tripId: input.tripId ?? null,
      title: input.title,
      body: input.body,
      priority: input.priority ?? 'NORMAL',
      actionUrl: input.actionUrl ?? null,
      dedupeKey: input.dedupeKey,
      readAt: null,
      createdAt: now,
      sentAt: input.sentAt ?? now,
    };
    this.notifications.set(notification.notificationId, notification);
    this.dedupeKeys.set(notification.dedupeKey, notification.notificationId);
    return notification;
  }

  async markRead(notificationId: string, userId: string, readAt: string): Promise<BusBuddyNotification | null> {
    const notification = this.notifications.get(notificationId);
    if (!notification || notification.userId !== userId) return null;
    const updated = { ...notification, readAt };
    this.notifications.set(notificationId, updated);
    return updated;
  }
}

export function createInMemoryRepositories(options: { assignments?: DriverAssignment[]; schedules?: BusSchedule[] } = {}): DomainRepositories {
  const driverOneUserId = 'user_driver_1';
  const driverTwoUserId = 'user_driver_2';
  const users = new InMemoryUserRepository([
    {
      userId: driverOneUserId,
      email: 'driver1@busbuddy.local',
      role: 'DRIVER',
      active: true,
      status: 'ACTIVE',
      mustChangePassword: false,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    },
    {
      userId: driverTwoUserId,
      email: 'driver2@busbuddy.local',
      role: 'DRIVER',
      active: true,
      status: 'ACTIVE',
      mustChangePassword: false,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    },
  ]);
  const driverOnePasswordSalt = 'busbuddy-driver-1-salt';
  const driverTwoPasswordSalt = 'busbuddy-driver-2-salt';

  return {
    buses: new InMemoryBusRepository(),
    drivers: new InMemoryDriverRepository([
      { ...seedDrivers[0], userId: driverOneUserId },
      { ...seedDrivers[1], userId: driverTwoUserId },
    ]),
    assignments: new InMemoryAssignmentRepository(options.assignments),
    schedules: new InMemoryScheduleRepository(options.schedules),
    assignmentPresets: new InMemoryAssignmentPresetRepository(),
    routes: new InMemoryRouteRepository(),
    stops: new InMemoryStopRepository(),
    trips: new InMemoryTripRepository(),
    currentLocations: new InMemoryCurrentLocationRepository(),
    locationHistory: new InMemoryLocationHistoryRepository(),
    users,
    authCredentials: new InMemoryAuthCredentialRepository([
      {
        userId: driverOneUserId,
        passwordSalt: driverOnePasswordSalt,
        passwordHash: scryptSync('ChangeMeDriver1!', driverOnePasswordSalt, 64, { N: 16384, r: 8, p: 1 }).toString('base64url'),
        scryptN: 16384,
        scryptR: 8,
        scryptP: 1,
        keyLength: 64,
      },
      {
        userId: driverTwoUserId,
        passwordSalt: driverTwoPasswordSalt,
        passwordHash: scryptSync('ChangeMeDriver2!', driverTwoPasswordSalt, 64, { N: 16384, r: 8, p: 1 }).toString('base64url'),
        scryptN: 16384,
        scryptR: 8,
        scryptP: 1,
        keyLength: 64,
      },
    ]),
    authSessions: new InMemoryAuthSessionRepository(),
    students: new InMemoryStudentRepository(users),
    studentWhitelist: new InMemoryStudentWhitelistRepository(),
    notifications: new InMemoryNotificationRepository(),
  };
}
