// Background jobs and game-event listeners of the accounts module: fans' alert emails (final
// scores, postponed and cancelled games, the morning game-day email) and their cleanup.
// src/server/jobs.ts imports this file.
import { pruneAlerts, sendChangeEmails, sendFinalEmails, sendGameDayEmails } from '@/lib/accounts/alerts';
import { onGameEvent } from '@/lib/game-events';
import { defineJob, enqueue } from '@/lib/jobs';

defineJob<{ gameId: number }>({
  name: 'accounts.final-email',
  retryLimit: 3,
  retryDelaySec: 60,
  async run({ gameId }) {
    await sendFinalEmails(gameId);
  },
});

defineJob<{ gameId: number; status: 'postponed' | 'cancelled' }>({
  name: 'accounts.change-email',
  retryLimit: 3,
  retryDelaySec: 60,
  async run({ gameId, status }) {
    await sendChangeEmails(gameId, status);
  },
});

defineJob({
  name: 'accounts.game-day',
  cron: '*/15 * * * *',
  retryLimit: 0,
  async run() {
    await sendGameDayEmails();
  },
});

defineJob({
  name: 'accounts.prune-alerts',
  cron: '41 4 * * *',
  retryLimit: 0,
  async run() {
    await pruneAlerts();
  },
});

// The game event job doesn't retry, so each email goes through a job of its own. A short wait
// lets a scorekeeper who made a game final by mistake reopen it before anyone is told.
onGameEvent('accounts.alert-emails', async e => {
  if (e.kind === 'final') {
    await enqueue('accounts.final-email', { gameId: e.gameId }, { delaySec: 90, singletonKey: `final:${e.gameId}` });
  } else if (e.kind === 'postponed' || e.kind === 'cancelled') {
    await enqueue('accounts.change-email', { gameId: e.gameId, status: e.kind }, { delaySec: 60, singletonKey: `${e.kind}:${e.gameId}` });
  }
});
