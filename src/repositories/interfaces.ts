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
  StudentProfile,
  StudentEmailWhitelistEntry,
  Trip,
  User,
  AccountStatus,
  UserRole,
} from '../domain/models';

export interface BusRepository {
  list(): Promise<Bus[]>;
  findById(busId: string): Promise<Bus | null>;
  create(input: {
    busId: string;
    displayNumber: string;
    displayName: string;
    routeId?: string | null;
    active?: boolean;
  }): Promise<Bus>;
}

export interface DriverRepository {
  list(): Promise<Driver[]>;
  findById(driverId: string): Promise<Driver | null>;
  findByUserId(userId: string): Promise<Driver | null>;
  create(input: {
    driverId: string;
    userId?: string | null;
    displayName: string;
    active?: boolean;
  }): Promise<Driver>;
  deleteByUserId(userId: string): Promise<Driver | null>;
}

export interface AssignmentRepository {
  list(): Promise<DriverAssignment[]>;
  findActiveByDriverId(driverId: string): Promise<DriverAssignment | null>;
  listActiveByDriverId(driverId: string): Promise<DriverAssignment[]>;
  replaceActiveForShift(shift: BusShift, matches: Array<{ driverId: string; busId: string }>, updatedByUserId: string): Promise<DriverAssignment[]>;
}

export interface ScheduleRepository {
  list(): Promise<BusSchedule[]>;
  findByBusAndShift(busId: string, shift: BusShift): Promise<BusSchedule | null>;
  upsertMany(shift: BusShift, schedules: Array<{ busId: string; startTime: string | null; endTime?: string | null }>): Promise<BusSchedule[]>;
  clearMissingForShift(shift: BusShift, activeBusIds: string[]): Promise<BusSchedule[]>;
}

export interface AssignmentPresetRepository {
  list(): Promise<AssignmentPreset[]>;
  findById(presetId: string): Promise<AssignmentPreset | null>;
  create(input: {
    presetId: string;
    name: string;
    shift: BusShift;
    matches: Array<{ driverId: string; busId: string }>;
  }): Promise<AssignmentPreset>;
  update(
    presetId: string,
    input: {
      name: string;
      shift: BusShift;
      matches: Array<{ driverId: string; busId: string }>;
    },
  ): Promise<AssignmentPreset | null>;
  activate(presetId: string): Promise<AssignmentPreset | null>;
  delete(presetId: string): Promise<AssignmentPreset | null>;
}

export interface RouteRepository {
  list(): Promise<BusRoute[]>;
  findById(routeId: string): Promise<BusRoute | null>;
}

export interface StopRepository {
  list(filter?: { routeId?: string }): Promise<Stop[]>;
  findById(stopId: string): Promise<Stop | null>;
}

export interface TripRepository {
  list(): Promise<Trip[]>;
  findById(tripId: string): Promise<Trip | null>;
  findActiveByBusId(busId: string): Promise<Trip | null>;
  findLatestByBusId(busId: string): Promise<Trip | null>;
  create(trip: Trip): Promise<Trip>;
  complete(tripId: string, endedAt: string): Promise<Trip | null>;
}

export interface CurrentLocationRepository {
  list(): Promise<CurrentBusLocation[]>;
  findByBusId(busId: string): Promise<CurrentBusLocation | null>;
  upsert(location: CurrentBusLocation): Promise<CurrentBusLocation>;
}

export interface LocationHistoryRepository {
  findLatestByBusId(busId: string): Promise<LocationHistorySample | null>;
  insert(location: LocationHistorySample): Promise<LocationHistorySample>;
}

export interface UserRepository {
  list(filter?: { role?: UserRole }): Promise<User[]>;
  findById(userId: string): Promise<User | null>;
  findByEmail(email: string): Promise<User | null>;
  findByUsername(username: string): Promise<User | null>;
  create(input: {
    userId: string;
    email: string | null;
    username?: string | null;
    role: UserRole;
    mustChangePassword?: boolean;
  }): Promise<User>;
  updateAccount(userId: string, input: { status?: AccountStatus; active?: boolean; mustChangePassword?: boolean }): Promise<User | null>;
  deleteById(userId: string): Promise<User | null>;
}

export interface AuthCredentialRepository {
  findByUserId(userId: string): Promise<AuthCredential | null>;
  upsert(credential: AuthCredential): Promise<AuthCredential>;
}

export interface AuthSessionRepository {
  revokeAllForUser(userId: string, revokedAt: string): Promise<void>;
  create(session: AuthSession): Promise<AuthSession>;
  findById(sessionId: string): Promise<AuthSession | null>;
  findByRefreshTokenHash(refreshTokenHash: string): Promise<AuthSession | null>;
  revoke(sessionId: string, revokedAt: string): Promise<AuthSession | null>;
  deleteExpired(nowIso: string): Promise<number>;
}

export interface StudentRepository {
  list(filter?: { busId?: string }): Promise<StudentProfile[]>;
  findById(studentId: string): Promise<StudentProfile | null>;
  findByUserId(userId: string): Promise<StudentProfile | null>;
  create(input: {
    studentId: string;
    userId: string;
    name: string;
    studentCode?: string | null;
    busId?: string | null;
    routeId?: string | null;
    pinnedStopId?: string | null;
    stopAlias?: string;
    customPin?: { lat: number; lng: number } | null;
  }): Promise<StudentProfile>;
  updatePreferences(
    userId: string,
    preferences: {
      busId?: string | null;
      routeId?: string | null;
      pinnedStopId?: string | null;
      stopAlias?: string;
      customPin?: { lat: number; lng: number } | null;
    },
  ): Promise<StudentProfile>;
}

export interface StudentWhitelistRepository {
  list(): Promise<StudentEmailWhitelistEntry[]>;
  findByEmail(email: string): Promise<StudentEmailWhitelistEntry | null>;
  upsertMany(emails: string[], createdByUserId: string): Promise<StudentEmailWhitelistEntry[]>;
}

export interface NotificationRepository {
  listForUser(userId: string, limit?: number): Promise<BusBuddyNotification[]>;
  create(input: {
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
  }): Promise<BusBuddyNotification>;
  markRead(notificationId: string, userId: string, readAt: string): Promise<BusBuddyNotification | null>;
}

export interface DomainRepositories {
  rateLimits?: RateLimitRepository;
  // Callback repositories share one database transaction and a cross-process lock.
  withTransaction?<T>(lockKey: string, work: (repositories: DomainRepositories) => Promise<T>): Promise<T>;
  buses: BusRepository;
  drivers: DriverRepository;
  assignments: AssignmentRepository;
  schedules: ScheduleRepository;
  assignmentPresets: AssignmentPresetRepository;
  routes: RouteRepository;
  stops: StopRepository;
  trips: TripRepository;
  currentLocations: CurrentLocationRepository;
  locationHistory: LocationHistoryRepository;
  users: UserRepository;
  authCredentials: AuthCredentialRepository;
  authSessions: AuthSessionRepository;
  students: StudentRepository;
  studentWhitelist: StudentWhitelistRepository;
  notifications: NotificationRepository;
}

export interface RateLimitRepository {
  increment(key: string, windowMs: number): Promise<{ totalHits: number; resetTime: Date }>;
  decrement(key: string): Promise<void>;
  reset(key: string): Promise<void>;
}
