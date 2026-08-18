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
  AuthCredentialRepository,
  AuthSessionRepository,
  BusRepository,
  CurrentLocationRepository,
  DriverRepository,
  DomainRepositories,
  LocationHistoryRepository,
  RouteRepository,
  StopRepository,
  StudentRepository,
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
}

export class InMemoryDriverRepository implements DriverRepository {
  private readonly drivers = new Map(seedDrivers.map((driver) => [driver.driverId, driver]));

  async list(): Promise<Driver[]> {
    return [...this.drivers.values()];
  }

  async findById(driverId: string): Promise<Driver | null> {
    return this.drivers.get(driverId) ?? null;
  }
}

export class InMemoryAssignmentRepository implements AssignmentRepository {
  private readonly assignments = [...seedAssignments];

  async list(): Promise<DriverAssignment[]> {
    return [...this.assignments];
  }

  async findActiveByDriverId(driverId: string): Promise<DriverAssignment | null> {
    return this.assignments.find((assignment) => assignment.driverId === driverId && assignment.active) ?? null;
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
  private readonly users = new Map<string, User>();

  async findById(userId: string): Promise<User | null> {
    return this.users.get(userId) ?? null;
  }

  async findByEmail(email: string): Promise<User | null> {
    const normalizedEmail = email.toLowerCase();
    return [...this.users.values()].find((user) => user.email.toLowerCase() === normalizedEmail) ?? null;
  }

  async create(input: {
    userId: string;
    email: string;
    role: User['role'];
    legacyFirebaseUid?: string | null;
  }): Promise<User> {
    const now = new Date().toISOString();
    const user: User = {
      userId: input.userId,
      email: input.email.toLowerCase(),
      role: input.role,
      active: true,
      legacyFirebaseUid: input.legacyFirebaseUid ?? null,
      createdAt: now,
      updatedAt: now,
    };
    this.users.set(user.userId, user);
    return user;
  }
}

export class InMemoryAuthCredentialRepository implements AuthCredentialRepository {
  private readonly credentials = new Map<string, AuthCredential>();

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
      email: user?.email ?? '',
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

export function createInMemoryRepositories(): DomainRepositories {
  const users = new InMemoryUserRepository();

  return {
    buses: new InMemoryBusRepository(),
    drivers: new InMemoryDriverRepository(),
    assignments: new InMemoryAssignmentRepository(),
    routes: new InMemoryRouteRepository(),
    stops: new InMemoryStopRepository(),
    trips: new InMemoryTripRepository(),
    currentLocations: new InMemoryCurrentLocationRepository(),
    locationHistory: new InMemoryLocationHistoryRepository(),
    users,
    authCredentials: new InMemoryAuthCredentialRepository(),
    authSessions: new InMemoryAuthSessionRepository(),
    students: new InMemoryStudentRepository(users),
  };
}
