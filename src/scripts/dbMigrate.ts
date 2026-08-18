import { migrate } from '../db/migrations';
import { closePostgresPool } from '../db/pool';

async function main() {
  const migrated = await migrate();
  if (migrated.length === 0) {
    console.log('Database is already up to date.');
    return;
  }

  console.log(`Applied migrations: ${migrated.join(', ')}`);
}

main()
  .catch((error) => {
    console.error(error instanceof Error ? error.message : 'Migration failed.');
    process.exitCode = 1;
  })
  .finally(() => {
    void closePostgresPool();
  });
