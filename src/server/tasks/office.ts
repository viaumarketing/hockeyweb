// Background jobs and game-event listeners of the office module (defineJob from @/lib/jobs,
// onGameEvent from @/lib/game-events). src/server/jobs.ts imports this file.
import { onGameEvent } from '@/lib/game-events';
import { syncAfterResult } from '@/lib/office/playoffs';

// A playoff game made final (or reopened, or corrected): the series' games it no longer needs are
// cancelled, and come back when the series is open again.
onGameEvent('office.playoff-series', async e => {
  if (e.kind === 'final' || e.kind === 'unfinal' || e.kind === 'edit') await syncAfterResult(e.gameId);
});
