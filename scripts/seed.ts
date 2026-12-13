// Load the demo leagues into an empty database: npm run db:seed
import { sql } from 'drizzle-orm';
import { db, pool } from '@/db';
import { runMigrations } from '@/db/migrate';
import { leagues } from '@/db/schema';
import { seedDemo } from '@/server/demo/seed';

await runMigrations();
const [{ n }] = await db.select({ n: sql<number>`count(*)::int` }).from(leagues);
if (n > 0 && !process.argv.includes('--force')) {
  console.log(`The database already has ${n} league(s): nothing loaded. Run npm run db:reset first to start over.`);
} else {
  await seedDemo();
}
await pool.end();
