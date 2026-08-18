import { migrationStatus } from '../db/migrations';
import { closePostgresPool } from '../db/pool';

async function main() {
  const statuses = await migrationStatus();
  for (const status of statuses) {
    console.log(`${status.applied ? 'applied' : 'pending'} ${status.version}${status.appliedAt ? ` ${status.appliedAt}` : ''}`);
  }
}

main()
  .catch((error) => {
    console.error(error instanceof Error ? error.message : 'Could not read migration status.');
    process.exitCode = 1;
  })
  .finally(() => {
    void closePostgresPool();
  });
