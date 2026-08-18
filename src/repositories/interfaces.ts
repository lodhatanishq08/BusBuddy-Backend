import type {
  AuthCredential,
  AuthSession,
  Bus,
  BusRoute,
  CurrentBusLocation,
  Driver,
  DriverAssignment,
  LocationHistorySample,
  Stop,
  StudentProfile,
  Trip,
  User,
  UserRole,
} from '../domain/models';

export interface BusRepository {
  list(): Promise<Bus[]>;
  findById(busId: string): Promise<Bus | null>;
}

export interface DriverRepository {
  list(): Promise<Driver[]>;
  findById(driverId: string): Promise<Driver | null>;
  findByUserId(userId: string): Promise<Driver | null>;
}

export interface AssignmentRepository {
  list(): Promise<DriverAssignment[]>;
  findActiveByDriverId(driverId: string): Promise<DriverAssignment | null>;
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
  findById(userId: string): Promise<User | null>;
  findByEmail(email: string): Promise<User | null>;
  create(input: {
    userId: string;
    email: string;
    role: UserRole;
  }): Promise<User>;
}

export interface AuthCredentialRepository {
  findByUserId(userId: string): Promise<AuthCredential | null>;
  upsert(credential: AuthCredential): Promise<AuthCredential>;
}

export interface AuthSessionRepository {
  create(session: AuthSession): Promise<AuthSession>;
  findById(sessionId: string): Promise<AuthSession | null>;
  findByRefreshTokenHash(refreshTokenHash: string): Promise<AuthSession | null>;
  revoke(sessionId: string, revokedAt: string): Promise<AuthSession | null>;
  deleteExpired(nowIso: string): Promise<number>;
}

export interface StudentRepository {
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

export interface DomainRepositories {
  buses: BusRepository;
  drivers: DriverRepository;
  assignments: AssignmentRepository;
  routes: RouteRepository;
  stops: StopRepository;
  trips: TripRepository;
  currentLocations: CurrentLocationRepository;
  locationHistory: LocationHistoryRepository;
  users: UserRepository;
  authCredentials: AuthCredentialRepository;
  authSessions: AuthSessionRepository;
  students: StudentRepository;
}
