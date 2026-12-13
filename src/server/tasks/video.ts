// Background jobs and game-event listeners of the video module (defineJob from @/lib/jobs,
// onGameEvent from @/lib/game-events). src/server/jobs.ts imports this file.
//
//  video.sync    every 2 minutes: demo cameras record their live games and make replays; with
//                Cloudflare Stream, the account is set up, cameras near a game are checked and
//                recordings still being saved are looked up (the webhook is the fast path).
//  video.camera  ask Cloudflare about one camera now (when its game starts or ends).
import { eq } from 'drizzle-orm';
import { db } from '@/db';
import { games } from '@/db/schema';
import { invalidate } from '@/lib/cache';
import { onGameEvent } from '@/lib/game-events';
import { defineJob, enqueue } from '@/lib/jobs';
import { streamConfigured } from '@/lib/video/cloudflare';
import { announceVideo, cameraById, cameraForGame, videoScope } from '@/lib/video/state';
import { demoTick, refreshCamera, syncVideo } from '@/lib/video/sync';

defineJob({
  name: 'video.sync',
  cron: '*/2 * * * *',
  concurrency: 1,
  // the next run is two minutes away: no point retrying this one
  retryLimit: 0,
  expireInSec: 5 * 60,
  run: () => syncVideo(),
});

defineJob<{ cameraId: number }>({
  name: 'video.camera',
  concurrency: 2,
  retryLimit: 2,
  retryDelaySec: 60,
  expireInSec: 2 * 60,
  async run({ cameraId }) {
    const cam = await cameraById(cameraId);
    if (cam?.provider === 'cloudflare' && cam.inputId && streamConfigured()) await refreshCamera(cam);
  },
});

onGameEvent('video', async e => {
  if (e.kind === 'start' || e.kind === 'final' || e.kind === 'unfinal') {
    const [g] = await db.select().from(games).where(eq(games.id, e.gameId)).limit(1);
    if (!g) return;
    // a demo camera starts recording, or its recording becomes the replay
    await demoTick({ gameIds: [g.id] });
    const cam = await cameraForGame(g);
    if (cam?.provider === 'cloudflare' && streamConfigured()) {
      await enqueue('video.camera', { cameraId: cam.id }, { singletonKey: `video.camera:${cam.id}` });
      // Cloudflare needs a little while after the broadcast ends to save it
      if (e.kind === 'final') await enqueue('video.camera', { cameraId: cam.id }, { delaySec: 150 });
    }
    // the game's video panel changes from coming up to live, or from live to the replay
    await announceVideo(g.leagueId, [g.id]);
    return;
  }
  if (e.kind === 'scheduled' || e.kind === 'postponed' || e.kind === 'cancelled') {
    // the watch pages' lists of games coming up
    invalidate(videoScope(e.leagueId));
  }
});
