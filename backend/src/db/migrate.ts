import { pool } from './pool';
import { runMigrations } from './runMigrations';

runMigrations()
  .catch((err) => {
    console.error('[Migrate] Error:', err);
    process.exitCode = 1;
  })
  .finally(() => pool.end());
