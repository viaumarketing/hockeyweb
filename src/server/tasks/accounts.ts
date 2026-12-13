// Background jobs and game-event listeners of the accounts module: fans' alert emails (final
// scores, postponed and cancelled games, the morning game-day email), their phone alerts (the game
// starting, goals, final scores, postponed and cancelled games) and the cleanup.
// src/server/jobs.ts imports this file.
import { pruneAlerts, sendChangeEmails, sendFinalEmails, sendGameDayEmails } from '@/lib/accounts/alerts';
import { sendChangePush, sendFinalPush, sendGoalPush, sendStartPush } from '@/lib/accounts/game-push';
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

// ---- Phone alerts ----

defineJob<{ gameId: number }>({
  name: 'accounts.push-start',
  retryLimit: 1,
  retryDelaySec: 30,
  async run({ gameId }) {
    await sendStartPush(gameId);
  },
});

defineJob<{ gameId: number; eventId: number }>({
  name: 'accounts.push-goal',
  retryLimit: 1,
  retryDelaySec: 30,
  async run({ gameId, eventId }) {
    await sendGoalPush(gameId, eventId);
  },
});

defineJob<{ gameId: number }>({
  name: 'accounts.push-final',
  retryLimit: 2,
  retryDelaySec: 60,
  async run({ gameId }) {
    await sendFinalPush(gameId);
  },
});

defineJob<{ gameId: number; status: 'postponed' | 'cancelled' }>({
  name: 'accounts.push-change',
  retryLimit: 2,
  retryDelaySec: 60,
  async run({ gameId, status }) {
    await sendChangePush(gameId, status);
  },
});

// A goal waits half a minute and is read again then: a goal taken back is never sent, and one
// corrected meanwhile (the scorer, the assists) goes out right. The final waits like its email.
onGameEvent('accounts.alert-push', async e => {
  if (e.kind === 'start') {
    await enqueue('accounts.push-start', { gameId: e.gameId }, { singletonKey: `push-start:${e.gameId}` });
  } else if (e.kind === 'goal' && e.eventId) {
    await enqueue('accounts.push-goal', { gameId: e.gameId, eventId: e.eventId }, { delaySec: 30, singletonKey: `push-goal:${e.eventId}` });
  } else if (e.kind === 'final') {
    await enqueue('accounts.push-final', { gameId: e.gameId }, { delaySec: 90, singletonKey: `push-final:${e.gameId}` });
  } else if (e.kind === 'postponed' || e.kind === 'cancelled') {
    await enqueue('accounts.push-change', { gameId: e.gameId, status: e.kind }, { delaySec: 60, singletonKey: `push-${e.kind}:${e.gameId}` });
  }
});
