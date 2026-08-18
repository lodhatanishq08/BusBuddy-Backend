import type { Pool, PoolClient, QueryResult } from 'pg';
import type {
  AuthCredential,
  AuthSession,
  Bus,
  BusRealtimeStatus,
  BusRoute,
  CurrentBusLocation,
  Driver,
  DriverAssignment,
  LocationHistorySample,
  Stop,
  StudentProfile,
  Trip,
  TripStatus,
  User,
  UserRole,
} from '../../domain/models';
import type {
  AssignmentRepository,
  AuthCredentialRepository,
  AuthSessionRepository,
  BusRepository,
  CurrentLocationRepository,
  DomainRepositories,
  DriverRepository,
  LocationHistoryRepository,
  RouteRepository,
  StopRepository,
  StudentRepository,
  TripRepository,
  UserRepository,
} from '../interfaces';

type Queryable = Pool | PoolClient;

function iso(value: Date | string | null): string | null {
  if (value === null) return null;
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

function mapBus(row: Record<string, unknown>): Bus {
  return {
    busId: String(row.bus_id),
    displayNumber: String(row.display_number),
    displayName: String(row.display_name),
    routeId: row.route_id === null ? null : String(row.route_id),
    active: Boolean(row.active),
  };
}

function mapDriver(row: Record<string, unknown>): Driver {
  return {
    driverId: String(row.driver_id),
    userId: row.user_id === null ? null : String(row.user_id),
    displayName: String(row.display_name),
    active: Boolean(row.active),
  };
}

function mapAssignment(row: Record<string, unknown>): DriverAssignment {
  return {
    driverId: String(row.driver_id),
    busId: String(row.bus_id),
    assignedAt: iso(row.assigned_at as Date | string) ?? '',
    active: Boolean(row.active),
  };
}

function mapRoute(row: Record<string, unknown>): BusRoute {
  return {
    routeId: String(row.route_id),
    name: String(row.name),
    active: Boolean(row.active),
  };
}

function mapStop(row: Record<string, unknown>): Stop {
  return {
    stopId: String(row.stop_id),
    routeId: String(row.route_id),
    name: String(row.name),
    latitude: Number(row.latitude),
    longitude: Number(row.longitude),
    sequence: Number(row.sequence),
    active: Boolean(row.active),
  };
}

function mapTrip(row: Record<string, unknown>): Trip {
  return {
    tripId: String(row.trip_id),
    busId: String(row.bus_id),
    driverId: String(row.driver_id),
    routeId: String(row.route_id),
    status: String(row.status) as TripStatus,
    startedAt: iso(row.started_at as Date | string) ?? '',
    endedAt: iso(row.ended_at as Date | string | null),
    createdByDeviceId: row.created_by_device_id === null ? null : String(row.created_by_device_id),
  };
}

function mapLocation(row: Record<string, unknown>): CurrentBusLocation {
  return {
    busId: String(row.bus_id),
    tripId: String(row.trip_id),
    latitude: Number(row.latitude),
    longitude: Number(row.longitude),
    accuracyMeters: row.accuracy_meters === null ? null : Number(row.accuracy_meters),
    speedMetersPerSecond: row.speed_meters_per_second === null ? null : Number(row.speed_meters_per_second),
    headingDegrees: row.heading_degrees === null ? null : Number(row.heading_degrees),
    recordedAt: iso(row.recorded_at as Date | string) ?? '',
    receivedAt: iso(row.received_at as Date | string) ?? '',
    status: String(row.status) as BusRealtimeStatus,
  };
}

function mapHistory(row: Record<string, unknown>): LocationHistorySample {
  return {
    ...mapLocation(row),
    historyId: String(row.history_id),
  };
}

function mapUser(row: Record<string, unknown>): User {
  return {
    userId: String(row.user_id),
    email: String(row.email),
    role: String(row.role) as UserRole,
    active: Boolean(row.active),
    createdAt: iso(row.created_at as Date | string) ?? '',
    updatedAt: iso(row.updated_at as Date | string) ?? '',
  };
}

function mapCredential(row: Record<string, unknown>): AuthCredential {
  return {
    userId: String(row.user_id),
    passwordHash: String(row.password_hash),
    passwordSalt: String(row.password_salt),
    scryptN: Number(row.scrypt_n),
    scryptR: Number(row.scrypt_r),
    scryptP: Number(row.scrypt_p),
    keyLength: Number(row.key_length),
  };
}

function mapSession(row: Record<string, unknown>): AuthSession {
  return {
    sessionId: String(row.session_id),
    userId: String(row.user_id),
    refreshTokenHash: String(row.refresh_token_hash),
    expiresAt: iso(row.expires_at as Date | string) ?? '',
    revokedAt: iso(row.revoked_at as Date | string | null),
    createdAt: iso(row.created_at as Date | string) ?? '',
  };
}

function mapStudent(row: Record<string, unknown>): StudentProfile {
  const lat = row.custom_latitude === null ? null : Number(row.custom_latitude);
  const lng = row.custom_longitude === null ? null : Number(row.custom_longitude);

  return {
    studentId: String(row.student_id),
    userId: String(row.user_id),
    name: String(row.name),
    email: String(row.email),
    studentCode: row.student_code === null ? null : String(row.student_code),
    busId: row.bus_id === null ? null : String(row.bus_id),
    routeId: row.route_id === null ? null : String(row.route_id),
    pinnedStopId: row.pinned_stop_id === null ? null : String(row.pinned_stop_id),
    stopAlias: row.stop_alias === null ? '' : String(row.stop_alias),
    customPin: lat === null || lng === null ? null : { lat, lng },
  };
}

async function one<T>(result: QueryResult<Record<string, unknown>>, mapper: (row: Record<string, unknown>) => T) {
  return result.rows[0] ? mapper(result.rows[0]) : null;
}

export class PostgresBusRepository implements BusRepository {
  constructor(private readonly db: Queryable) {}

  async list(): Promise<Bus[]> {
    const result = await this.db.query('SELECT * FROM buses ORDER BY display_number::integer, bus_id');
    return result.rows.map(mapBus);
  }

  async findById(busId: string): Promise<Bus | null> {
    return one(await this.db.query('SELECT * FROM buses WHERE bus_id = $1', [busId]), mapBus);
  }
}

export class PostgresDriverRepository implements DriverRepository {
  constructor(private readonly db: Queryable) {}

  async list(): Promise<Driver[]> {
    const result = await this.db.query('SELECT * FROM drivers ORDER BY driver_id');
    return result.rows.map(mapDriver);
  }

  async findById(driverId: string): Promise<Driver | null> {
    return one(await this.db.query('SELECT * FROM drivers WHERE driver_id = $1', [driverId]), mapDriver);
  }

  async findByUserId(userId: string): Promise<Driver | null> {
    return one(await this.db.query('SELECT * FROM drivers WHERE user_id = $1', [userId]), mapDriver);
  }
}

export class PostgresAssignmentRepository implements AssignmentRepository {
  constructor(private readonly db: Queryable) {}

  async list(): Promise<DriverAssignment[]> {
    const result = await this.db.query('SELECT * FROM driver_assignments ORDER BY assigned_at DESC, driver_id');
    return result.rows.map(mapAssignment);
  }

  async findActiveByDriverId(driverId: string): Promise<DriverAssignment | null> {
    return one(
      await this.db.query('SELECT * FROM driver_assignments WHERE driver_id = $1 AND active = true', [driverId]),
      mapAssignment,
    );
  }
}

export class PostgresRouteRepository implements RouteRepository {
  constructor(private readonly db: Queryable) {}

  async list(): Promise<BusRoute[]> {
    const result = await this.db.query('SELECT * FROM routes ORDER BY route_id');
    return result.rows.map(mapRoute);
  }

  async findById(routeId: string): Promise<BusRoute | null> {
    return one(await this.db.query('SELECT * FROM routes WHERE route_id = $1', [routeId]), mapRoute);
  }
}

export class PostgresStopRepository implements StopRepository {
  constructor(private readonly db: Queryable) {}

  async list(filter: { routeId?: string } = {}): Promise<Stop[]> {
    const result = filter.routeId
      ? await this.db.query('SELECT * FROM stops WHERE route_id = $1 ORDER BY sequence, stop_id', [filter.routeId])
      : await this.db.query('SELECT * FROM stops ORDER BY route_id, sequence, stop_id');
    return result.rows.map(mapStop);
  }

  async findById(stopId: string): Promise<Stop | null> {
    return one(await this.db.query('SELECT * FROM stops WHERE stop_id = $1', [stopId]), mapStop);
  }
}

export class PostgresTripRepository implements TripRepository {
  constructor(private readonly db: Queryable) {}

  async list(): Promise<Trip[]> {
    const result = await this.db.query('SELECT * FROM trips ORDER BY started_at DESC, trip_id');
    return result.rows.map(mapTrip);
  }

  async findById(tripId: string): Promise<Trip | null> {
    return one(await this.db.query('SELECT * FROM trips WHERE trip_id = $1', [tripId]), mapTrip);
  }

  async findActiveByBusId(busId: string): Promise<Trip | null> {
    return one(await this.db.query("SELECT * FROM trips WHERE bus_id = $1 AND status = 'ACTIVE'", [busId]), mapTrip);
  }

  async create(trip: Trip): Promise<Trip> {
    const result = await this.db.query(
      `
        INSERT INTO trips(trip_id, bus_id, driver_id, route_id, status, started_at, ended_at, created_by_device_id)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
        RETURNING *
      `,
      [
        trip.tripId,
        trip.busId,
        trip.driverId,
        trip.routeId,
        trip.status,
        trip.startedAt,
        trip.endedAt,
        trip.createdByDeviceId ?? null,
      ],
    );
    return mapTrip(result.rows[0]);
  }

  async complete(tripId: string, endedAt: string): Promise<Trip | null> {
    return one(
      await this.db.query(
        `
          UPDATE trips
          SET status = 'COMPLETED',
              ended_at = $2,
              updated_at = now()
          WHERE trip_id = $1
          RETURNING *
        `,
        [tripId, endedAt],
      ),
      mapTrip,
    );
  }
}

export class PostgresCurrentLocationRepository implements CurrentLocationRepository {
  constructor(private readonly db: Queryable) {}

  async list(): Promise<CurrentBusLocation[]> {
    const result = await this.db.query('SELECT * FROM current_bus_locations ORDER BY bus_id');
    return result.rows.map(mapLocation);
  }

  async findByBusId(busId: string): Promise<CurrentBusLocation | null> {
    return one(await this.db.query('SELECT * FROM current_bus_locations WHERE bus_id = $1', [busId]), mapLocation);
  }

  async upsert(location: CurrentBusLocation): Promise<CurrentBusLocation> {
    const result = await this.db.query(
      `
        INSERT INTO current_bus_locations(
          bus_id, trip_id, latitude, longitude, accuracy_meters,
          speed_meters_per_second, heading_degrees, recorded_at, received_at, status
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
        ON CONFLICT (bus_id) DO UPDATE
        SET trip_id = EXCLUDED.trip_id,
            latitude = EXCLUDED.latitude,
            longitude = EXCLUDED.longitude,
            accuracy_meters = EXCLUDED.accuracy_meters,
            speed_meters_per_second = EXCLUDED.speed_meters_per_second,
            heading_degrees = EXCLUDED.heading_degrees,
            recorded_at = EXCLUDED.recorded_at,
            received_at = EXCLUDED.received_at,
            status = EXCLUDED.status,
            updated_at = now()
        RETURNING *
      `,
      [
        location.busId,
        location.tripId,
        location.latitude,
        location.longitude,
        location.accuracyMeters,
        location.speedMetersPerSecond,
        location.headingDegrees,
        location.recordedAt,
        location.receivedAt,
        location.status,
      ],
    );
    return mapLocation(result.rows[0]);
  }
}

export class PostgresLocationHistoryRepository implements LocationHistoryRepository {
  constructor(private readonly db: Queryable) {}

  async findLatestByBusId(busId: string): Promise<LocationHistorySample | null> {
    return one(
      await this.db.query('SELECT * FROM location_history WHERE bus_id = $1 ORDER BY recorded_at DESC LIMIT 1', [busId]),
      mapHistory,
    );
  }

  async insert(location: LocationHistorySample): Promise<LocationHistorySample> {
    const result = await this.db.query(
      `
        INSERT INTO location_history(
          history_id, bus_id, trip_id, latitude, longitude, accuracy_meters,
          speed_meters_per_second, heading_degrees, recorded_at, received_at
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
        RETURNING *
      `,
      [
        location.historyId,
        location.busId,
        location.tripId,
        location.latitude,
        location.longitude,
        location.accuracyMeters,
        location.speedMetersPerSecond,
        location.headingDegrees,
        location.recordedAt,
        location.receivedAt,
      ],
    );
    return mapHistory(result.rows[0]);
  }
}

export class PostgresUserRepository implements UserRepository {
  constructor(private readonly db: Queryable) {}

  async findById(userId: string): Promise<User | null> {
    return one(await this.db.query('SELECT * FROM users WHERE user_id = $1', [userId]), mapUser);
  }

  async findByEmail(email: string): Promise<User | null> {
    return one(await this.db.query('SELECT * FROM users WHERE lower(email) = lower($1)', [email]), mapUser);
  }

  async create(input: {
    userId: string;
    email: string;
    role: UserRole;
  }): Promise<User> {
    const result = await this.db.query(
      `
        INSERT INTO users(user_id, email, role)
        VALUES ($1, lower($2), $3)
        RETURNING *
      `,
      [input.userId, input.email, input.role],
    );
    return mapUser(result.rows[0]);
  }
}

export class PostgresAuthCredentialRepository implements AuthCredentialRepository {
  constructor(private readonly db: Queryable) {}

  async findByUserId(userId: string): Promise<AuthCredential | null> {
    return one(await this.db.query('SELECT * FROM auth_credentials WHERE user_id = $1', [userId]), mapCredential);
  }

  async upsert(credential: AuthCredential): Promise<AuthCredential> {
    const result = await this.db.query(
      `
        INSERT INTO auth_credentials(
          user_id, password_hash, password_salt, scrypt_n, scrypt_r, scrypt_p, key_length
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7)
        ON CONFLICT (user_id) DO UPDATE
        SET password_hash = EXCLUDED.password_hash,
            password_salt = EXCLUDED.password_salt,
            scrypt_n = EXCLUDED.scrypt_n,
            scrypt_r = EXCLUDED.scrypt_r,
            scrypt_p = EXCLUDED.scrypt_p,
            key_length = EXCLUDED.key_length,
            updated_at = now()
        RETURNING *
      `,
      [
        credential.userId,
        credential.passwordHash,
        credential.passwordSalt,
        credential.scryptN,
        credential.scryptR,
        credential.scryptP,
        credential.keyLength,
      ],
    );
    return mapCredential(result.rows[0]);
  }
}

export class PostgresAuthSessionRepository implements AuthSessionRepository {
  constructor(private readonly db: Queryable) {}

  async create(session: AuthSession): Promise<AuthSession> {
    const result = await this.db.query(
      `
        INSERT INTO auth_sessions(session_id, user_id, refresh_token_hash, expires_at, revoked_at, created_at)
        VALUES ($1, $2, $3, $4, $5, $6)
        RETURNING *
      `,
      [session.sessionId, session.userId, session.refreshTokenHash, session.expiresAt, session.revokedAt, session.createdAt],
    );
    return mapSession(result.rows[0]);
  }

  async findById(sessionId: string): Promise<AuthSession | null> {
    return one(await this.db.query('SELECT * FROM auth_sessions WHERE session_id = $1', [sessionId]), mapSession);
  }

  async findByRefreshTokenHash(refreshTokenHash: string): Promise<AuthSession | null> {
    return one(
      await this.db.query('SELECT * FROM auth_sessions WHERE refresh_token_hash = $1', [refreshTokenHash]),
      mapSession,
    );
  }

  async revoke(sessionId: string, revokedAt: string): Promise<AuthSession | null> {
    return one(
      await this.db.query('UPDATE auth_sessions SET revoked_at = $2 WHERE session_id = $1 RETURNING *', [
        sessionId,
        revokedAt,
      ]),
      mapSession,
    );
  }

  async deleteExpired(nowIso: string): Promise<number> {
    const result = await this.db.query('DELETE FROM auth_sessions WHERE expires_at < $1', [nowIso]);
    return result.rowCount ?? 0;
  }
}

const studentSelect = `
  SELECT
    students.student_id,
    students.user_id,
    students.name,
    students.student_code,
    users.email,
    student_preferences.bus_id,
    student_preferences.route_id,
    student_preferences.pinned_stop_id,
    student_preferences.stop_alias,
    student_custom_pins.latitude AS custom_latitude,
    student_custom_pins.longitude AS custom_longitude
  FROM students
  JOIN users ON users.user_id = students.user_id
  LEFT JOIN student_preferences ON student_preferences.student_id = students.student_id
  LEFT JOIN student_custom_pins ON student_custom_pins.student_id = students.student_id
`;

export class PostgresStudentRepository implements StudentRepository {
  constructor(private readonly pool: Pool) {}

  async findById(studentId: string): Promise<StudentProfile | null> {
    return one(await this.pool.query(`${studentSelect} WHERE students.student_id = $1`, [studentId]), mapStudent);
  }

  async findByUserId(userId: string): Promise<StudentProfile | null> {
    return one(await this.pool.query(`${studentSelect} WHERE students.user_id = $1`, [userId]), mapStudent);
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
    await this.inTransaction(async (client) => {
      await client.query(
        `
          INSERT INTO students(student_id, user_id, name, student_code)
          VALUES ($1, $2, $3, $4)
        `,
        [input.studentId, input.userId, input.name, input.studentCode ?? null],
      );
      await client.query(
        `
          INSERT INTO student_preferences(student_id, bus_id, route_id, pinned_stop_id, stop_alias)
          VALUES ($1, $2, $3, $4, $5)
        `,
        [input.studentId, input.busId ?? null, input.routeId ?? null, input.pinnedStopId ?? null, input.stopAlias ?? 'Home'],
      );
      if (input.customPin) {
        await client.query(
          `
            INSERT INTO student_custom_pins(student_id, latitude, longitude)
            VALUES ($1, $2, $3)
          `,
          [input.studentId, input.customPin.lat, input.customPin.lng],
        );
      }
    });

    const student = await this.findByUserId(input.userId);
    if (!student) throw new Error('Student profile creation did not return a profile.');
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
    if (!student) throw new Error('Student profile was not found.');

    await this.inTransaction(async (client) => {
      await client.query(
        `
          INSERT INTO student_preferences(student_id, bus_id, route_id, pinned_stop_id, stop_alias)
          VALUES ($1, $2, $3, $4, $5)
          ON CONFLICT (student_id) DO UPDATE
          SET bus_id = EXCLUDED.bus_id,
              route_id = EXCLUDED.route_id,
              pinned_stop_id = EXCLUDED.pinned_stop_id,
              stop_alias = EXCLUDED.stop_alias,
              updated_at = now()
        `,
        [
          student.studentId,
          preferences.busId === undefined ? student.busId : preferences.busId,
          preferences.routeId === undefined ? student.routeId : preferences.routeId,
          preferences.pinnedStopId === undefined ? student.pinnedStopId : preferences.pinnedStopId,
          preferences.stopAlias === undefined ? student.stopAlias : preferences.stopAlias,
        ],
      );

      if (preferences.customPin === null) {
        await client.query('DELETE FROM student_custom_pins WHERE student_id = $1', [student.studentId]);
      } else if (preferences.customPin) {
        await client.query(
          `
            INSERT INTO student_custom_pins(student_id, latitude, longitude)
            VALUES ($1, $2, $3)
            ON CONFLICT (student_id) DO UPDATE
            SET latitude = EXCLUDED.latitude,
                longitude = EXCLUDED.longitude,
                updated_at = now()
          `,
          [student.studentId, preferences.customPin.lat, preferences.customPin.lng],
        );
      }
    });

    const updated = await this.findByUserId(userId);
    if (!updated) throw new Error('Student profile update did not return a profile.');
    return updated;
  }

  private async inTransaction(callback: (client: PoolClient) => Promise<void>) {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await callback(client);
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }
}

export function createPostgresRepositories(pool: Pool): DomainRepositories {
  return {
    buses: new PostgresBusRepository(pool),
    drivers: new PostgresDriverRepository(pool),
    assignments: new PostgresAssignmentRepository(pool),
    routes: new PostgresRouteRepository(pool),
    stops: new PostgresStopRepository(pool),
    trips: new PostgresTripRepository(pool),
    currentLocations: new PostgresCurrentLocationRepository(pool),
    locationHistory: new PostgresLocationHistoryRepository(pool),
    users: new PostgresUserRepository(pool),
    authCredentials: new PostgresAuthCredentialRepository(pool),
    authSessions: new PostgresAuthSessionRepository(pool),
    students: new PostgresStudentRepository(pool),
  };
}
