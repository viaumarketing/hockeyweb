// Background jobs and game-event listeners of the scoring module (defineJob from @/lib/jobs,
// onGameEvent from @/lib/game-events). src/server/jobs.ts imports this file.
import { eq } from 'drizzle-orm';
import { db } from '@/db';
import { games, recaps } from '@/db/schema';
import { onGameEvent } from '@/lib/game-events';
import { defineJob, enqueue } from '@/lib/jobs';
import { runDemoSimulator } from '@/lib/scoring/demo';
import { writeRecap } from '@/lib/scoring/recap';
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

// ---- recaps ----

interface RecapJob {
  gameId: number;
  /** write one if the game has none (it just went final) */
  create?: boolean;
}

defineJob<RecapJob>({
  name: 'scoring.recap',
  retryLimit: 2,
  retryDelaySec: 60,
  concurrency: 2,
  expireInSec: 10 * 60,
  async run({ gameId, create }) {
    const outcome = await writeRecap(Number(gameId), { create: !!create });
    if (outcome === 'written' || outcome === 'updated' || outcome === 'withdrawn') console.log(`[recap] game ${gameId}: ${outcome}`);
  },
});

/** seconds after a change before the recap is written: the scorekeeper is still picking the stars */
const RECAP_DELAY_SEC = Math.max(0, Number(process.env.RECAP_DELAY_SEC ?? 20));

onGameEvent('scoring.recap', async e => {
  const later = (create: boolean) => enqueue<RecapJob>('scoring.recap', { gameId: e.gameId, create }, {
    delaySec: RECAP_DELAY_SEC, singletonKey: `recap:${e.gameId}:${create ? 'new' : 'keep'}`,
  });
  // reopened to fix the sheet: the story stays until the game is final again
  if (e.kind === 'unfinal' || e.kind === 'start' || e.kind === 'period_end') return;
  if (e.kind === 'final') return later(true);
  // a correction to a final game, or a game not played after all: keep the site's story right
  const [r] = await db.select({ gameId: recaps.gameId }).from(recaps).where(eq(recaps.gameId, e.gameId)).limit(1);
  if (!r) return;
  const [g] = await db.select({ status: games.status }).from(games).where(eq(games.id, e.gameId)).limit(1);
  if (g && g.status !== 'live') await later(false);
});
