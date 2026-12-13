// A separate job runner, for deployments that run jobs on their own service
// (set RUN_WORKER=false on the web service, and start this one with `npm run worker`).
import { bus } from '@/lib/live/bus';
import { startJobs, stopJobs } from '@/lib/jobs';
import { runMigrations } from '@/db/migrate';
import { pool } from '@/db';
import '@/server/jobs';

await runMigrations();
await bus.start();
await startJobs({ worker: true });
console.log('[worker] running jobs');
const stop = async () => {
  await stopJobs();
  await pool.end().catch(() => {});
  process.exit(0);
};
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
