// Empty the database and rebuild the schema (development only): npm run db:reset [-- --seed]
import { pool } from '@/db';
import { runMigrations } from '@/db/migrate';
import { env } from '@/lib/env';

if (env.isProd && !process.argv.includes('--yes-really')) {
  console.error('Refusing to reset a production database (pass --yes-really if you mean it).');
  process.exit(1);
}
await pool.query('drop schema if exists public cascade; drop schema if exists pgboss cascade; drop schema if exists drizzle cascade; create schema public;');
await runMigrations();
console.log('Database reset.');
if (process.argv.includes('--seed')) {
  const { seedDemo } = await import('@/server/demo/seed');
  await seedDemo();
}
await pool.end();
