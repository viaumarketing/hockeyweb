// npm run import:v1 -- --db path/to/league.db --slug tjhl [options]
//
// Moves a V1 league (its SQLite database and uploads folder) onto the platform as one league.
// See docs/MIGRATING-FROM-V1.md.

// node:sqlite still prints an "experimental" notice on Node 22: not news to anyone running this
const emitWarning = process.emitWarning.bind(process);
process.emitWarning = ((warning: string | Error, ...rest: unknown[]) => {
  if (String((warning as Error)?.message ?? warning).includes('SQLite')) return;
  return (emitWarning as (...a: unknown[]) => void)(warning, ...rest);
}) as typeof process.emitWarning;

import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';

const HELP = `Import a V1 league into this platform.

  npm run import:v1 -- --db <league.db> --slug <slug> [options]

  --db <file>            V1's database (league.db). Required.
  --slug <slug>          The league's address on the platform (/<slug>). Required.
  --uploads <folder>     V1's uploads folder (default: "uploads" next to the database, if there is one).
  --v1-url <url>         The live V1 site (https://…): copies uploads the folder doesn't have, and
                         the game graphics V1 drew for its news stories.
  --fetch-remote         Also copy images V1 linked from other websites.
  --name "<name>"        The league's name (default: the name in V1's settings).
  --owner-email <email>  Make this person an admin of the league (an account is made if needed).
  --hidden               Import the league hidden (only its staff see it) until you open it.
  --dry-run              Do everything, then roll back: shows what would be imported, changes nothing.
  --replace              The slug is taken by an earlier import: delete that league and import again.
  --json <file>          Also write the report (counts and warnings) to a JSON file.
  --help                 This help.

DATABASE_URL says which database to write to (it must have this version's schema: the platform
updates its database when it starts, "npm run db:migrate" does it by hand). The storage bucket
(S3_* / BUCKET_* variables, or DATA_DIR for files on disk) says where images go.`;

let args;
try {
  args = parseArgs({
    options: {
      db: { type: 'string' },
      slug: { type: 'string' },
      uploads: { type: 'string' },
      'v1-url': { type: 'string' },
      'fetch-remote': { type: 'boolean' },
      name: { type: 'string' },
      'owner-email': { type: 'string' },
      hidden: { type: 'boolean' },
      'dry-run': { type: 'boolean' },
      replace: { type: 'boolean' },
      json: { type: 'string' },
      help: { type: 'boolean', short: 'h' },
    },
    strict: true,
  }).values;
} catch (err) {
  console.error(`${(err as Error).message}\n\n${HELP}`);
  process.exit(2);
}

if (args.help) {
  console.log(HELP);
  process.exit(0);
}
if (!args.db || !args.slug) {
  console.error(`--db and --slug are required.\n\n${HELP}`);
  process.exit(2);
}
let v1Url: string | null = null;
if (args['v1-url']) {
  try {
    const u = new URL(args['v1-url']);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new Error();
    v1Url = u.origin;
  } catch {
    console.error(`--v1-url ${args['v1-url']}: use the V1 site's address, like https://tjhl.ca`);
    process.exit(2);
  }
}

const dbPath = path.resolve(args.db);
let uploadsDir: string | null = args.uploads ? path.resolve(args.uploads) : null;
if (uploadsDir && !fs.existsSync(uploadsDir)) {
  console.error(`--uploads ${uploadsDir}: no such folder.`);
  process.exit(2);
}
if (!uploadsDir) {
  const beside = path.join(path.dirname(dbPath), 'uploads');
  if (fs.existsSync(beside) && fs.statSync(beside).isDirectory()) uploadsDir = beside;
}

const { migrationsFolder } = await import('../src/db/migrate');
const { pool } = await import('../src/db');
const { importV1, ImportError } = await import('../src/lib/import-v1/importer');
const { ImportReport, fmtMs } = await import('../src/lib/import-v1/report');
const { storageKind } = await import('../src/lib/storage');

/**
 * The database must have this version's schema: the importer writes exactly the tables it knows.
 * It doesn't migrate the database itself (a dry run changes nothing, and a checkout newer than the
 * deployed platform must not change the schema under it): the platform migrates when it starts.
 */
async function schemaProblem(): Promise<string | null> {
  const journal = JSON.parse(fs.readFileSync(path.join(migrationsFolder(), 'meta', '_journal.json'), 'utf8')) as { entries: { when: number }[] };
  const known = journal.entries.map(e => Number(e.when));
  let applied: number[] = [];
  try {
    applied = (await pool.query<{ created_at: string | number }>('select created_at from drizzle.__drizzle_migrations')).rows.map(r => Number(r.created_at));
  } catch {
    // no migrations table: a new, empty database
  }
  const last = applied.length ? Math.max(...applied) : 0;
  const pending = known.filter(w => w > last).length;
  const newer = applied.filter(a => a > Math.max(...known)).length;
  if (pending) {
    return `The database is ${pending} migration(s) behind this version of the platform. Deploy this version first (the platform `
      + 'updates its database when it starts), or run "npm run db:migrate" for a database of your own, then import again.';
  }
  if (newer) {
    return `The database was updated by a newer version of the platform (${newer} migration(s) this copy doesn't have). `
      + 'Run the importer from the same version as the deployed platform.';
  }
  return null;
}

const t0 = performance.now();
const report = new ImportReport(line => console.log(line));
let code = 0;
try {
  const problem = await schemaProblem();
  if (problem) throw new ImportError(problem);
  console.log(`Images: ${uploadsDir ? `from ${uploadsDir}` : 'no uploads folder'}${v1Url ? `, else from ${v1Url}` : ''} → ${storageKind() === 'bucket' ? 'the storage bucket' : 'files on disk (DATA_DIR/media)'}`);
  const res = await importV1({
    dbPath, uploadsDir, v1Url, fetchRemote: !!args['fetch-remote'], slug: args.slug, name: args.name ?? null,
    dryRun: !!args['dry-run'], replace: !!args.replace, ownerEmail: args['owner-email'] ?? null, hidden: !!args.hidden,
  }, report);
  console.log('');
  console.log(report.summary());
  console.log('');
  if (res.dryRun) console.log(`Dry run: nothing was changed (${fmtMs(Math.round(performance.now() - t0))}). Run again without --dry-run to import.`);
  else console.log(`Done in ${fmtMs(Math.round(performance.now() - t0))}: the league is at /${res.slug} (league ${res.leagueId})${res.replaced ? ', replacing the earlier import' : ''}.`);
  if (args.json) fs.writeFileSync(path.resolve(args.json), JSON.stringify({ ...res, report: report.toJSON() }, null, 2));
} catch (err) {
  code = 1;
  console.log('');
  if (err instanceof ImportError) console.error(err.message);
  else {
    console.error('The import failed, and nothing was changed in the database:');
    console.error(err);
  }
} finally {
  await pool.end().catch(() => {});
}
process.exit(code);
