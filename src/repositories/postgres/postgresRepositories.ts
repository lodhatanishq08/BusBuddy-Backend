import { transaction, type Database } from './transaction';
import { PostgresRateLimitRepository } from './rateLimits';
import type { Pool, PoolClient, QueryResult } from 'pg';
import type {
  AuthCredential,
  AuthSession,
  AssignmentPreset,
  BusBuddyNotification,
  Bus,
  BusRealtimeStatus,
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
  TripStatus,
  User,
  UserRole,
  AccountStatus,
} from '../../domain/models';
import type {
  AssignmentRepository,
  AssignmentPresetRepository,
  AuthCredentialRepository,
  AuthSessionRepository,
  BusRepository,
  ScheduleRepository,
  CurrentLocationRepository,
  DomainRepositories,
  DriverRepository,
  LocationHistoryRepository,
  NotificationRepository,
  RouteRepository,
  StopRepository,
  StudentWhitelistRepository,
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
    shift: row.shift === null || row.shift === undefined ? null : (String(row.shift) as BusShift),
    assignedAt: iso(row.assigned_at as Date | string) ?? '',
    active: Boolean(row.active),
  };
}

function mapSchedule(row: Record<string, unknown>): BusSchedule {
  return {
    busId: String(row.bus_id),
    shift: String(row.shift) as BusShift,
    startTime: row.start_time === null ? null : String(row.start_time).slice(0, 5),
    endTime: row.end_time === null || row.end_time === undefined ? null : String(row.end_time).slice(0, 5),
    active: Boolean(row.active),
    updatedAt: iso(row.updated_at as Date | string) ?? '',
  };
}

function mapPreset(row: Record<string, unknown>): AssignmentPreset {
  const rawMatches = Array.isArray(row.matches) ? row.matches : [];
  return {
    presetId: String(row.preset_id),
    name: String(row.name),
    shift: String(row.shift) as BusShift,
    active: Boolean(row.active),
    matches: rawMatches.map((match) => {
      const value = match as Record<string, unknown>;
      return {
        busId: String(value.busId ?? value.bus_id),
        driverId: String(value.driverId ?? value.driver_id),
      };
    }),
    createdAt: iso(row.created_at as Date | string) ?? '',
    updatedAt: iso(row.updated_at as Date | string) ?? '',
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
  const status = (row.status === undefined || row.status === null ? (Boolean(row.active) ? 'ACTIVE' : 'SUSPENDED') : String(row.status)) as AccountStatus;
  return {
    userId: String(row.user_id),
    email: row.email == null ? null : String(row.email),
    username: row.username == null ? null : String(row.username),
    role: String(row.role) as UserRole,
    active: Boolean(row.active),
    status,
    mustChangePassword: Boolean(row.must_change_password),
    createdAt: iso(row.created_at as Date | string) ?? '',
    updatedAt: iso(row.updated_at as Date | string) ?? '',
  };
}

function mapWhitelistEntry(row: Record<string, unknown>): StudentEmailWhitelistEntry {
  return {
    email: String(row.email),
    createdAt: iso(row.created_at as Date | string) ?? '',
    createdByUserId: row.created_by_user_id === null ? null : String(row.created_by_user_id),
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

function mapNotification(row: Record<string, unknown>): BusBuddyNotification {
  return {
    notificationId: String(row.notification_id),
    type: String(row.type) as BusBuddyNotification['type'],
    audience: String(row.audience) as BusBuddyNotification['audience'],
    userId: String(row.user_id),
    busId: row.bus_id === null ? null : String(row.bus_id),
    tripId: row.trip_id === null ? null : String(row.trip_id),
    title: String(row.title),
    body: String(row.body),
    priority: String(row.priority) as BusBuddyNotification['priority'],
    actionUrl: row.action_url === null ? null : String(row.action_url),
    dedupeKey: String(row.dedupe_key),
    readAt: iso(row.read_at as Date | string | null),
    createdAt: iso(row.created_at as Date | string) ?? '',
    sentAt: iso(row.sent_at as Date | string | null),
  };
}

function mapStudent(row: Record<string, unknown>): StudentProfile {
  const lat = row.custom_latitude === null ? null : Number(row.custom_latitude);
  const lng = row.custom_longitude === null ? null : Number(row.custom_longitude);

  return {
    studentId: String(row.student_id),
    userId: String(row.user_id),
    name: String(row.name),
    email: row.email == null ? null : String(row.email),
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

  async create(input: {
    busId: string;
    displayNumber: string;
    displayName: string;
    routeId?: string | null;
    active?: boolean;
  }): Promise<Bus> {
    const result = await this.db.query(
      `
        INSERT INTO buses(bus_id, display_number, display_name, route_id, active)
        VALUES ($1, $2, $3, $4, $5)
        RETURNING *
      `,
      [input.busId, input.displayNumber, input.displayName, input.routeId ?? null, input.active ?? true],
    );
    return mapBus(result.rows[0]);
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

  async create(input: {
    driverId: string;
    userId?: string | null;
    displayName: string;
    active?: boolean;
  }): Promise<Driver> {
    const result = await this.db.query(
      `
        INSERT INTO drivers(driver_id, user_id, display_name, active)
        VALUES ($1, $2, $3, $4)
        RETURNING *
      `,
      [input.driverId, input.userId ?? null, input.displayName, input.active ?? true],
    );
    return mapDriver(result.rows[0]);
  }

  async deleteByUserId(userId: string): Promise<Driver | null> {
    return one(await this.db.query('DELETE FROM drivers WHERE user_id = $1 RETURNING *', [userId]), mapDriver);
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
      await this.db.query('SELECT * FROM driver_assignments WHERE driver_id = $1 AND active = true ORDER BY assigned_at DESC LIMIT 1', [driverId]),
      mapAssignment,
    );
  }

  async listActiveByDriverId(driverId: string): Promise<DriverAssignment[]> {
    const result = await this.db.query('SELECT * FROM driver_assignments WHERE driver_id = $1 AND active = true ORDER BY shift, assigned_at DESC', [driverId]);
    return result.rows.map(mapAssignment);
  }

  async replaceActiveForShift(
    shift: BusShift,
    matches: Array<{ driverId: string; busId: string }>,
    updatedByUserId: string,
  ): Promise<DriverAssignment[]> {
    await this.db.query('UPDATE driver_assignments SET active = false, updated_at = now() WHERE shift = $1 AND active = true', [shift]);

    for (const match of matches) {
      await this.db.query(
        `
          INSERT INTO driver_assignments(assignment_id, driver_id, bus_id, shift, assigned_at, active, updated_by_user_id)
          VALUES ($1, $2, $3, $4, now(), true, $5)
          ON CONFLICT (assignment_id) DO UPDATE
          SET driver_id = EXCLUDED.driver_id,
              bus_id = EXCLUDED.bus_id,
              shift = EXCLUDED.shift,
              assigned_at = EXCLUDED.assigned_at,
              active = true,
              updated_by_user_id = EXCLUDED.updated_by_user_id,
              updated_at = now()
        `,
        [`assignment_${shift.toLowerCase()}_${match.driverId}_${match.busId}`, match.driverId, match.busId, shift, updatedByUserId],
      );
    }

    const result = await this.db.query('SELECT * FROM driver_assignments WHERE shift = $1 AND active = true ORDER BY bus_id', [shift]);
    return result.rows.map(mapAssignment);
  }
}

export class PostgresScheduleRepository implements ScheduleRepository {
  constructor(private readonly db: Queryable) {}

  async list(): Promise<BusSchedule[]> {
    const result = await this.db.query('SELECT * FROM bus_schedules ORDER BY shift, bus_id');
    return result.rows.map(mapSchedule);
  }

  async findByBusAndShift(busId: string, shift: BusShift): Promise<BusSchedule | null> {
    return one(await this.db.query('SELECT * FROM bus_schedules WHERE bus_id = $1 AND shift = $2', [busId, shift]), mapSchedule);
  }

  async upsertMany(
    shift: BusShift,
    schedules: Array<{ busId: string; startTime: string | null; endTime?: string | null }>,
  ): Promise<BusSchedule[]> {
    for (const schedule of schedules) {
      await this.db.query(
        `
          INSERT INTO bus_schedules(bus_id, shift, start_time, end_time, active)
          VALUES ($1, $2, $3, $4, $5)
          ON CONFLICT (bus_id, shift) DO UPDATE
          SET start_time = EXCLUDED.start_time,
              end_time = EXCLUDED.end_time,
              active = EXCLUDED.active,
              updated_at = now()
        `,
        [schedule.busId, shift, schedule.startTime, schedule.endTime ?? null, schedule.startTime !== null && (schedule.endTime ?? null) !== null],
      );
    }

    const result = await this.db.query('SELECT * FROM bus_schedules WHERE shift = $1 ORDER BY bus_id', [shift]);
    return result.rows.map(mapSchedule);
  }

  async clearMissingForShift(shift: BusShift, activeBusIds: string[]): Promise<BusSchedule[]> {
    await this.db.query(
      `
        UPDATE bus_schedules
        SET start_time = NULL,
            end_time = NULL,
            active = false,
            updated_at = now()
        WHERE shift = $1
          AND NOT (bus_id = ANY($2::text[]))
      `,
      [shift, activeBusIds],
    );
    const result = await this.db.query('SELECT * FROM bus_schedules WHERE shift = $1 ORDER BY bus_id', [shift]);
    return result.rows.map(mapSchedule);
  }
}

export class PostgresAssignmentPresetRepository implements AssignmentPresetRepository {
  constructor(private readonly pool: Database) {}

  async list(): Promise<AssignmentPreset[]> {
    const result = await this.pool.query(`${presetSelect('')} ORDER BY assignment_presets.shift, assignment_presets.created_at DESC`);
    return result.rows.map(mapPreset);
  }

  async findById(presetId: string): Promise<AssignmentPreset | null> {
    return one(await this.pool.query(presetSelect('WHERE assignment_presets.preset_id = $1'), [presetId]), mapPreset);
  }

  async create(input: {
    presetId: string;
    name: string;
    shift: BusShift;
    matches: Array<{ driverId: string; busId: string }>;
  }): Promise<AssignmentPreset> {
    await transaction(this.pool, async (client) => {
      await client.query(
        `
          INSERT INTO assignment_presets(preset_id, name, shift, active)
          VALUES ($1, $2, $3, false)
        `,
        [input.presetId, input.name, input.shift],
      );
      for (const match of input.matches) {
        await client.query(
          `
            INSERT INTO assignment_preset_matches(preset_id, bus_id, driver_id)
            VALUES ($1, $2, $3)
          `,
          [input.presetId, match.busId, match.driverId],
        );
      }
    });

    const preset = await this.findById(input.presetId);
    if (!preset) throw new Error('Assignment preset creation did not return a preset.');
    return preset;
  }

  async activate(presetId: string): Promise<AssignmentPreset | null> {
    const preset = await this.findById(presetId);
    if (!preset) return null;

    await this.pool.query('UPDATE assignment_presets SET active = false, updated_at = now() WHERE shift = $1', [preset.shift]);
    await this.pool.query('UPDATE assignment_presets SET active = true, updated_at = now() WHERE preset_id = $1', [presetId]);
    return this.findById(presetId);
  }

  async update(
    presetId: string,
    input: {
      name: string;
      shift: BusShift;
      matches: Array<{ driverId: string; busId: string }>;
    },
  ): Promise<AssignmentPreset | null> {
    const existing = await this.findById(presetId);
    if (!existing) return null;

    await transaction(this.pool, async (client) => {
      await client.query(
        `
          UPDATE assignment_presets
          SET name = $2,
              shift = $3,
              active = CASE WHEN shift = $3 THEN active ELSE false END,
              updated_at = now()
          WHERE preset_id = $1
        `,
        [presetId, input.name, input.shift],
      );
      await client.query('DELETE FROM assignment_preset_matches WHERE preset_id = $1', [presetId]);
      for (const match of input.matches) {
        await client.query(
          `
            INSERT INTO assignment_preset_matches(preset_id, bus_id, driver_id)
            VALUES ($1, $2, $3)
          `,
          [presetId, match.busId, match.driverId],
        );
      }
    });

    return this.findById(presetId);
  }

  async delete(presetId: string): Promise<AssignmentPreset | null> {
    return one(await this.pool.query('DELETE FROM assignment_presets WHERE preset_id = $1 RETURNING *', [presetId]), mapPreset);
  }
}

function presetSelect(suffix: string) {
  return `
    SELECT
      assignment_presets.*,
      COALESCE(
        json_agg(
          json_build_object(
            'busId', assignment_preset_matches.bus_id,
            'driverId', assignment_preset_matches.driver_id
          )
          ORDER BY assignment_preset_matches.bus_id
        ) FILTER (WHERE assignment_preset_matches.bus_id IS NOT NULL),
        '[]'
      ) AS matches
    FROM assignment_presets
    LEFT JOIN assignment_preset_matches ON assignment_preset_matches.preset_id = assignment_presets.preset_id
    ${suffix}
    GROUP BY assignment_presets.preset_id
  `;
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

  async findLatestByBusId(busId: string): Promise<Trip | null> {
    return one(await this.db.query('SELECT * FROM trips WHERE bus_id = $1 ORDER BY started_at DESC LIMIT 1', [busId]), mapTrip);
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
        WHERE (current_bus_locations.trip_id = EXCLUDED.trip_id AND EXCLUDED.recorded_at >= current_bus_locations.recorded_at)
           OR (current_bus_locations.trip_id <> EXCLUDED.trip_id AND EXISTS (
             SELECT 1 FROM trips WHERE trips.trip_id = EXCLUDED.trip_id AND trips.bus_id = EXCLUDED.bus_id AND trips.status = 'ACTIVE'
           ))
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
    if (result.rows[0]) return mapLocation(result.rows[0]);
    const current = await this.findByBusId(location.busId);
    if (!current) throw new Error('Current location write did not return a location.');
    return current;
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

  async list(filter: { role?: UserRole } = {}): Promise<User[]> {
    const result = filter.role
      ? await this.db.query('SELECT * FROM users WHERE role = $1 ORDER BY created_at DESC, email', [filter.role])
      : await this.db.query('SELECT * FROM users ORDER BY created_at DESC, email');
    return result.rows.map(mapUser);
  }

  async findById(userId: string): Promise<User | null> {
    return one(await this.db.query('SELECT * FROM users WHERE user_id = $1', [userId]), mapUser);
  }

  async findByEmail(email: string): Promise<User | null> {
    return one(await this.db.query('SELECT * FROM users WHERE lower(email) = lower($1)', [email]), mapUser);
  }

  async findByUsername(username: string): Promise<User | null> {
    return one(await this.db.query('SELECT * FROM users WHERE lower(username) = lower($1)', [username]), mapUser);
  }

  async create(input: {
    userId: string;
    email: string | null;
    username?: string | null;
    role: UserRole;
    mustChangePassword?: boolean;
  }): Promise<User> {
    const result = await this.db.query(
      `
        INSERT INTO users(user_id, email, role, must_change_password, username)
        VALUES ($1, lower($2), $3, $4, lower($5))
        RETURNING *
      `,
      [input.userId, input.email, input.role, input.mustChangePassword ?? false, input.username ?? null],
    );
    return mapUser(result.rows[0]);
  }

  async updateAccount(
    userId: string,
    input: { status?: AccountStatus; active?: boolean; mustChangePassword?: boolean },
  ): Promise<User | null> {
    return one(
      await this.db.query(
        `
          UPDATE users
          SET status = COALESCE($2, status),
              active = COALESCE($3, CASE WHEN COALESCE($2, status) = 'ACTIVE' THEN true ELSE false END),
              must_change_password = COALESCE($4, must_change_password),
              updated_at = now()
          WHERE user_id = $1
          RETURNING *
        `,
        [userId, input.status ?? null, input.active ?? null, input.mustChangePassword ?? null],
      ),
      mapUser,
    );
  }

  async deleteById(userId: string): Promise<User | null> {
    return one(await this.db.query('DELETE FROM users WHERE user_id = $1 RETURNING *', [userId]), mapUser);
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

  async revokeAllForUser(userId: string, revokedAt: string): Promise<void> {
    await this.db.query('UPDATE auth_sessions SET revoked_at = $2 WHERE user_id = $1 AND revoked_at IS NULL', [userId, revokedAt]);
  }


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
  constructor(private readonly pool: Database) {}

  async list(filter: { busId?: string } = {}): Promise<StudentProfile[]> {
    const result = filter.busId
      ? await this.pool.query(`${studentSelect} WHERE student_preferences.bus_id = $1 ORDER BY students.name`, [filter.busId])
      : await this.pool.query(`${studentSelect} ORDER BY students.name`);
    return result.rows.map(mapStudent);
  }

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
    await transaction(this.pool, async (client) => {
      await callback(client);
    });
  }
}

export class PostgresStudentWhitelistRepository implements StudentWhitelistRepository {
  constructor(private readonly db: Queryable) {}

  async list(): Promise<StudentEmailWhitelistEntry[]> {
    const result = await this.db.query('SELECT * FROM student_email_whitelist ORDER BY email');
    return result.rows.map(mapWhitelistEntry);
  }

  async findByEmail(email: string): Promise<StudentEmailWhitelistEntry | null> {
    return one(await this.db.query('SELECT * FROM student_email_whitelist WHERE lower(email) = lower($1)', [email]), mapWhitelistEntry);
  }

  async upsertMany(emails: string[], createdByUserId: string): Promise<StudentEmailWhitelistEntry[]> {
    for (const email of emails) {
      await this.db.query(
        `
          INSERT INTO student_email_whitelist(email, created_by_user_id)
          VALUES (lower($1), $2)
          ON CONFLICT (email) DO UPDATE
          SET created_by_user_id = EXCLUDED.created_by_user_id
        `,
        [email, createdByUserId],
      );
    }
    return this.list();
  }
}

export class PostgresNotificationRepository implements NotificationRepository {
  constructor(private readonly db: Queryable) {}

  async listForUser(userId: string, limit = 50): Promise<BusBuddyNotification[]> {
    const result = await this.db.query(
      'SELECT * FROM notifications WHERE user_id = $1 ORDER BY created_at DESC LIMIT $2',
      [userId, limit],
    );
    return result.rows.map(mapNotification);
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
    const result = await this.db.query(
      `
        INSERT INTO notifications(
          notification_id, type, audience, user_id, bus_id, trip_id,
          title, body, priority, action_url, dedupe_key, sent_at
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, COALESCE($12::timestamptz, now()))
        ON CONFLICT (dedupe_key) DO UPDATE
        SET dedupe_key = EXCLUDED.dedupe_key
        RETURNING *
      `,
      [
        input.notificationId,
        input.type,
        input.audience,
        input.userId,
        input.busId ?? null,
        input.tripId ?? null,
        input.title,
        input.body,
        input.priority ?? 'NORMAL',
        input.actionUrl ?? null,
        input.dedupeKey,
        input.sentAt ?? null,
      ],
    );
    return mapNotification(result.rows[0]);
  }

  async markRead(notificationId: string, userId: string, readAt: string): Promise<BusBuddyNotification | null> {
    return one(
      await this.db.query(
        `
          UPDATE notifications
          SET read_at = $3
          WHERE notification_id = $1 AND user_id = $2
          RETURNING *
        `,
        [notificationId, userId, readAt],
      ),
      mapNotification,
    );
  }
}

export function createPostgresRepositories(pool: Database): DomainRepositories {
  const repositories: DomainRepositories = {
    rateLimits: new PostgresRateLimitRepository(pool),
    buses: new PostgresBusRepository(pool),
    drivers: new PostgresDriverRepository(pool),
    assignments: new PostgresAssignmentRepository(pool),
    schedules: new PostgresScheduleRepository(pool),
    assignmentPresets: new PostgresAssignmentPresetRepository(pool),
    routes: new PostgresRouteRepository(pool),
    stops: new PostgresStopRepository(pool),
    trips: new PostgresTripRepository(pool),
    currentLocations: new PostgresCurrentLocationRepository(pool),
    locationHistory: new PostgresLocationHistoryRepository(pool),
    users: new PostgresUserRepository(pool),
    authCredentials: new PostgresAuthCredentialRepository(pool),
    authSessions: new PostgresAuthSessionRepository(pool),
    students: new PostgresStudentRepository(pool),
    studentWhitelist: new PostgresStudentWhitelistRepository(pool),
    notifications: new PostgresNotificationRepository(pool),
  };
  if (!('release' in pool)) {
    repositories.withTransaction = (key, work) => transaction(pool, (client) => work(createPostgresRepositories(client)), key);
  }
  return repositories;
}
