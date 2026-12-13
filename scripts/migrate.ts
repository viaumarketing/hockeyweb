// npm run db:migrate: bring the database at DATABASE_URL up to date.
import { runMigrations } from '../src/db/migrate';
import { pool } from '../src/db';

runMigrations()
  .then(() => console.log('Database is up to date.'))
  .catch(err => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => pool.end());
