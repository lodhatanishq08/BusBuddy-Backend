import { MongoClient, ObjectId } from 'mongodb';
import { getPostgresPool, withTransaction, closePostgresPool } from '../db/pool';

interface LegacyUser {
  _id: ObjectId;
  name?: string;
  email?: string;
  firebaseUid?: string;
  role?: string;
}

interface LegacyStudent {
  _id: ObjectId;
  userId?: ObjectId;
  name?: string;
  email?: string;
  studentCode?: string;
  busId?: string;
  routeId?: string;
  pinnedStopId?: string;
  stopAlias?: string;
  customPin?: {
    lat?: number;
    lng?: number;
  } | null;
}

interface MigrationReport {
  usersScanned: number;
  studentsScanned: number;
  migrated: number;
  alreadyMigrated: number;
  skipped: number;
  failed: number;
}

const mongoUri = process.env.MONGO_URI;
const mongoDbName = process.env.MONGO_DB_NAME ?? 'busbuddy_student';

async function main() {
  if (!mongoUri) {
    throw new Error('MONGO_URI is required for MongoDB to PostgreSQL migration.');
  }

  const report: MigrationReport = {
    usersScanned: 0,
    studentsScanned: 0,
    migrated: 0,
    alreadyMigrated: 0,
    skipped: 0,
    failed: 0,
  };

  const mongo = new MongoClient(mongoUri);
  await mongo.connect();

  try {
    const db = mongo.db(mongoDbName);
    const users = await db.collection<LegacyUser>('users').find({}).toArray();
    const students = await db.collection<LegacyStudent>('students').find({}).toArray();
    report.usersScanned = users.length;
    report.studentsScanned = students.length;
    const usersById = new Map(users.map((user) => [user._id.toString(), user]));

    for (const student of students) {
      try {
        const legacyUser = student.userId ? usersById.get(student.userId.toString()) : undefined;
        const email = student.email || legacyUser?.email;
        if (!email) {
          report.skipped += 1;
          continue;
        }

        const result = await upsertStudent(legacyUser, student, email);
        if (result === 'already') report.alreadyMigrated += 1;
        else report.migrated += 1;
      } catch {
        report.failed += 1;
      }
    }

    console.log(JSON.stringify(report, null, 2));
  } finally {
    await mongo.close();
  }
}

async function upsertStudent(legacyUser: LegacyUser | undefined, student: LegacyStudent, email: string): Promise<'migrated' | 'already'> {
  const userId = `user_legacy_${legacyUser?._id.toString() ?? student._id.toString()}`;
  const studentId = `student_legacy_${student._id.toString()}`;
  const existing = await getPostgresPool().query('SELECT student_id FROM students WHERE student_id = $1', [studentId]);
  const already = (existing.rowCount ?? 0) > 0;

  await withTransaction(async (client) => {
    await client.query(
      `
        INSERT INTO users(user_id, email, role, active, legacy_firebase_uid)
        VALUES ($1, $2, 'STUDENT', true, $3)
        ON CONFLICT (user_id) DO UPDATE
        SET email = EXCLUDED.email,
            role = 'STUDENT',
            active = true,
            legacy_firebase_uid = COALESCE(users.legacy_firebase_uid, EXCLUDED.legacy_firebase_uid),
            updated_at = now()
      `,
      [userId, email.toLowerCase(), legacyUser?.firebaseUid ?? null],
    );

    await client.query(
      `
        INSERT INTO students(student_id, user_id, name, student_code)
        VALUES ($1, $2, $3, $4)
        ON CONFLICT (student_id) DO UPDATE
        SET name = EXCLUDED.name,
            student_code = EXCLUDED.student_code,
            updated_at = now()
      `,
      [studentId, userId, student.name || legacyUser?.name || email, student.studentCode ?? null],
    );

    const busId = normalizeBusId(student.busId);
    await client.query(
      `
        INSERT INTO student_preferences(student_id, bus_id, route_id, pinned_stop_id, stop_alias)
        VALUES ($1, $2, $3, NULLIF($4, ''), $5)
        ON CONFLICT (student_id) DO UPDATE
        SET bus_id = EXCLUDED.bus_id,
            route_id = EXCLUDED.route_id,
            pinned_stop_id = EXCLUDED.pinned_stop_id,
            stop_alias = EXCLUDED.stop_alias,
            updated_at = now()
      `,
      [studentId, busId, student.routeId || 'ROUTE-CURRENT', student.pinnedStopId === 'custom' ? null : student.pinnedStopId || null, student.stopAlias || ''],
    );

    if (Number.isFinite(student.customPin?.lat) && Number.isFinite(student.customPin?.lng)) {
      await client.query(
        `
          INSERT INTO student_custom_pins(student_id, latitude, longitude)
          VALUES ($1, $2, $3)
          ON CONFLICT (student_id) DO UPDATE
          SET latitude = EXCLUDED.latitude,
              longitude = EXCLUDED.longitude,
              updated_at = now()
        `,
        [studentId, student.customPin?.lat, student.customPin?.lng],
      );
    }
  });

  return already ? 'already' : 'migrated';
}

export function normalizeBusId(value: unknown): string | null {
  if (value == null || value === '') return null;
  const raw = String(value).trim();
  if (/^bus_\d+$/i.test(raw)) return raw.toLowerCase();
  if (/^\d+$/.test(raw)) return `bus_${raw}`;
  return null;
}

main()
  .catch((error) => {
    console.error(error instanceof Error ? error.message : 'MongoDB migration failed.');
    process.exitCode = 1;
  })
  .finally(() => {
    void closePostgresPool();
  });
