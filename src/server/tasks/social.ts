// Automatic social media posts (src/lib/social): queued when a game goes final (a game event), a
// story or recap is published, or the players of the week are approved; each post sent by its own
// job, tried again a few minutes apart when a network is busy or down; and a sweep every five
// minutes for stories that went live without a post and posts a lost job left waiting.
import { onGameEvent } from '@/lib/game-events';
import { defineJob, enqueue } from '@/lib/jobs';
import { isPeriod } from '@/lib/people/star-rules';
import { sendPost, SEND_JOB } from '@/lib/social/posts';
import { queueFinal, queueRecap, queueStars, queueStory, sweep } from '@/lib/social/queue';

/** Long enough for a scorekeeper to fix a wrong final score before it goes out. */
const FINAL_DELAY_SEC = 120;

defineJob<{ postId: number; attempt: number }>({
  name: SEND_JOB,
  // the post's own tries (src/lib/social/posts.ts) wait minutes apart; the job runner never repeats one
  retryLimit: 0,
  concurrency: 2,
  expireInSec: 5 * 60,
  async run({ postId, attempt }) {
    await sendPost(postId, attempt || 1);
  },
});

defineJob<{ gameId: number }>({
  name: 'social.final',
  retryLimit: 2,
  retryDelaySec: 60,
  async run({ gameId }) {
    await queueFinal(gameId);
  },
});

defineJob<{ newsId: number }>({
  name: 'social.story',
  retryLimit: 2,
  retryDelaySec: 60,
  async run({ newsId }) {
    await queueStory(newsId);
  },
});

defineJob<{ gameId: number }>({
  name: 'social.recap',
  retryLimit: 2,
  retryDelaySec: 60,
  async run({ gameId }) {
    await queueRecap(gameId);
  },
});

defineJob<{ leagueId: number; period: string; start: string }>({
  name: 'social.stars',
  retryLimit: 2,
  retryDelaySec: 60,
  async run({ leagueId, period, start }) {
    if (isPeriod(period)) await queueStars(leagueId, period, start);
  },
});

defineJob({
  name: 'social.sweep',
  cron: '*/5 * * * *',
  retryLimit: 0,
  async run() {
    await sweep();
  },
});

onGameEvent('social.final', async e => {
  if (e.kind !== 'final') return;
  await enqueue('social.final', { gameId: e.gameId }, { delaySec: FINAL_DELAY_SEC, singletonKey: `social-final:${e.gameId}` });
});
