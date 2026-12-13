// Load a public demo league (no accounts, nothing for sale, free video) into this database:
//   npm run db:demo-league            the Great Lakes JHL
//   npm run db:demo-league -- pswl    another demo league (gljhl, pswl or coastal-u15)
// Loads nothing when a league already has the slug. On Railway, set DEMO_LEAGUE instead.
import { pool } from '@/db';
import { runMigrations } from '@/db/migrate';
import { DEMO_LEAGUE_SLUGS, seedShowcase } from '@/server/demo/seed';

await runMigrations();
const slugs = process.argv.slice(2).filter(a => !a.startsWith('-'));
for (const slug of slugs.length ? slugs : [DEMO_LEAGUE_SLUGS[0]]) {
  const { loaded } = await seedShowcase(slug);
  if (!loaded) console.log(`A league already uses /${slug}: nothing loaded.`);
}
await pool.end();
