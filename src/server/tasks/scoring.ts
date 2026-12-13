// Background jobs and game-event listeners of the scoring module (defineJob from @/lib/jobs,
// onGameEvent from @/lib/game-events). src/server/jobs.ts imports this file.
import { defineJob } from '@/lib/jobs';
import { runDemoSimulator } from '@/lib/scoring/demo';
import { pruneConsoleRequests } from '@/lib/scoring/server';

// the demo leagues' games play themselves: every minute, a runner steps them every 5 seconds
defineJob({
  name: 'scoring.simulate',
  cron: '* * * * *',
  retryLimit: 0,
  concurrency: 1,
  expireInSec: 120,
  run: () => runDemoSimulator({ forMs: 55_000, tickMs: 5_000 }),
});

// the console's request ids, kept two weeks for devices that come back online late
defineJob({
  name: 'scoring.prune',
  cron: '41 4 * * *',
  retryLimit: 0,
  run: () => pruneConsoleRequests(14),
});
