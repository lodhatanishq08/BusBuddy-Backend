import fs from 'node:fs/promises';
import path from 'node:path';
import type { Pool } from 'pg';
import { getPostgresPool, withTransaction } from './pool';

export interface MigrationStatus {
  version: string;
  applied: boolean;
  appliedAt: string | null;
}

const migrationsDir = path.resolve(process.cwd(), 'migrations');

export async function listMigrationFiles(): Promise<string[]> {
  const entries = await fs.readdir(migrationsDir);
  return entries.filter((entry) => /^\d+_.+\.sql$/.test(entry)).sort();
}

export async function ensureMigrationsTable(pool = getPostgresPool()): Promise<void> {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version text PRIMARY KEY,
      applied_at timestamptz NOT NULL DEFAULT now()
    )
  `);
}

export async function migrationStatus(pool = getPostgresPool()): Promise<MigrationStatus[]> {
  await ensureMigrationsTable(pool);
  const files = await listMigrationFiles();
  const applied = await pool.query<{ version: string; applied_at: Date }>(
    'SELECT version, applied_at FROM schema_migrations ORDER BY version',
  );
  const appliedMap = new Map(applied.rows.map((row) => [row.version, row.applied_at.toISOString()]));

  return files.map((file) => ({
    version: migrationVersion(file),
    applied: appliedMap.has(migrationVersion(file)),
    appliedAt: appliedMap.get(migrationVersion(file)) ?? null,
  }));
}

export async function migrate(pool = getPostgresPool()): Promise<string[]> {
  await ensureMigrationsTable(pool);
  const files = await listMigrationFiles();
  const applied = await pool.query<{ version: string }>('SELECT version FROM schema_migrations');
  const appliedVersions = new Set(applied.rows.map((row) => row.version));
  const migrated: string[] = [];

  for (const file of files) {
    const version = migrationVersion(file);
    if (appliedVersions.has(version)) continue;

    const sql = await fs.readFile(path.join(migrationsDir, file), 'utf8');
    await withTransaction(async (client) => {
      await client.query(sql);
      await client.query('INSERT INTO schema_migrations(version) VALUES ($1)', [version]);
    }, pool);
    migrated.push(version);
  }

  return migrated;
}

function migrationVersion(fileName: string): string {
  return fileName.replace(/\.sql$/, '');
}
