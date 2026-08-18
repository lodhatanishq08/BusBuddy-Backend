import { seedDevelopmentData } from '../db/seed';
import { closePostgresPool } from '../db/pool';

async function main() {
  const result = await seedDevelopmentData();
  console.log(`Seeded development data: ${JSON.stringify(result)}`);
}

main()
  .catch((error) => {
    console.error(error instanceof Error ? error.message : 'Database seed failed.');
    process.exitCode = 1;
  })
  .finally(() => {
    void closePostgresPool();
  });
