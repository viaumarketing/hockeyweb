// What a game's video is (live, coming up, replay...), demo cameras recording their games, and
// recordings finding the game they show.
import { eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import { dbAvailable, truncateAll } from '../../helpers/db';
import { makeCamera, makeGame, makeGameAt, makeLeague, makeVideo } from './fixtures';

const up = await dbAvailable();

describe.skipIf(!up)('video state', async () => {
  const { db } = await import('@/db');
  const { videos, cameras, games } = await import('@/db/schema');
  const { videoStates, saveVideo } = await import('@/lib/video/state');
  const { demoTick, handleStreamNotice } = await import('@/lib/video/sync');
  beforeAll(truncateAll);

  const stateOf = async (fx: { league: { id: number; timezone: string } }, ids: number[]) => {
    const rows = await db.select().from(games).where(eq(games.leagueId, fx.league.id));
    const m = await videoStates(fx.league, rows.filter(r => ids.includes(r.id)));
    return ids.map(id => m.get(id)?.state ?? null);
  };

  it('a demo camera: live during its games, then the replay; coming up before', async () => {
    const fx = await makeLeague();
    const cam = await makeCamera(fx);
    const live = await makeGame(fx, { status: 'live' });
    const later = await makeGame(fx, { dayOffset: 2 });
    const done = await makeGame(fx, { status: 'final', dayOffset: -1 });
    await makeVideo(fx, { gameId: done.id, cameraId: cam.id, startedAt: new Date(Date.now() - 90_000_000) });
    const saving = await makeGame(fx, { status: 'final', dayOffset: -2 });
    await makeVideo(fx, { gameId: saving.id, cameraId: cam.id, status: 'processing' });
    expect(await stateOf(fx, [live.id, later.id, done.id, saving.id])).toEqual(['live', 'upcoming', 'replay', 'saving']);
    const m = await videoStates(fx.league, [live]);
    expect(m.get(live.id)).toMatchObject({ onAir: true, camera: { id: cam.id } });
  });

  it('no video for games without a camera, cancelled games, or hidden recordings', async () => {
    const fx = await makeLeague();
    const cam = await makeCamera(fx);
    const elsewhere = await makeGame(fx, { status: 'live', venueId: fx.awayVenue, home: fx.away, away: fx.home });
    const cancelled = await makeGame(fx, { status: 'cancelled', dayOffset: 1 });
    const hidden = await makeGame(fx, { status: 'final', dayOffset: -1 });
    await makeVideo(fx, { gameId: hidden.id, cameraId: cam.id, hidden: true });
    expect(await stateOf(fx, [elsewhere.id, cancelled.id, hidden.id])).toEqual([null, null, null]);
  });

  it('a game without a rink uses its home team’s rink; a game set to a camera uses that camera', async () => {
    const fx = await makeLeague();
    const north = await makeCamera(fx, { name: 'North cam' });
    const south = await makeCamera(fx, { venueId: fx.awayVenue, name: 'South cam' });
    const noRink = await makeGame(fx, { dayOffset: 1, venueId: null });
    const setToSouth = await makeGame(fx, { dayOffset: 1, cameraId: south.id });
    const m = await videoStates(fx.league, (await db.select().from(games).where(eq(games.leagueId, fx.league.id))));
    expect(m.get(noRink.id)?.camera?.id).toBe(north.id);
    expect(m.get(setToSouth.id)?.camera?.id).toBe(south.id);
  });

  it('a Cloudflare camera plays only once the platform can sign its links', async () => {
    const fx = await makeLeague();
    await makeCamera(fx, { provider: 'cloudflare', state: 'on' });
    const live = await makeGame(fx, { status: 'live' });
    // no Cloudflare account set up in tests
    expect(await stateOf(fx, [live.id])).toEqual([null]);
  });

  it('demo cameras record their live games, and the recording becomes the replay at the final horn', async () => {
    const fx = await makeLeague();
    const cam = await makeCamera(fx);
    const g = await makeGameAt(fx, 40, { status: 'live' });
    expect(await demoTick({ gameIds: [g.id] })).toEqual([g.id]);
    expect(await demoTick({ gameIds: [g.id] })).toEqual([]);
    let [v] = await db.select().from(videos).where(eq(videos.gameId, g.id));
    expect(v).toMatchObject({ provider: 'demo', status: 'recording', cameraId: cam.id, videoId: `live-${g.id}` });
    await db.update(games).set({ status: 'final', officialAt: new Date() }).where(eq(games.id, g.id));
    expect(await demoTick({ gameIds: [g.id] })).toEqual([g.id]);
    [v] = await db.select().from(videos).where(eq(videos.gameId, g.id));
    expect(v.status).toBe('ready');
    expect(v.durationSec).toBeGreaterThanOrEqual(30 * 60);
    expect(await stateOf(fx, [g.id])).toEqual(['replay']);
  });

  it('a game that just ended gets its sample replay; an older one the office cleared stays cleared', async () => {
    const fx = await makeLeague();
    await makeCamera(fx);
    const recent = await makeGameAt(fx, 150, { status: 'final', officialAt: new Date(Date.now() - 10 * 60_000) });
    const old = await makeGame(fx, { status: 'final', dayOffset: -2, officialAt: new Date(Date.now() - 2 * 86_400_000) });
    const changed = await demoTick();
    expect(changed).toContain(recent.id);
    expect(changed).not.toContain(old.id);
    expect(await stateOf(fx, [recent.id, old.id])).toEqual(['replay', null]);
    // asked about by name (the game was just made final): it gets one
    expect(await demoTick({ gameIds: [old.id] })).toEqual([old.id]);
  });

  it('a recording finds the game it shows from when it began', async () => {
    const fx = await makeLeague();
    const cam = await makeCamera(fx, { provider: 'cloudflare', inputId: 'li-match' });
    const g = await makeGameAt(fx, 120, { status: 'final', officialAt: new Date(Date.now() - 5 * 60_000) });
    const r = await saveVideo(fx.league, {
      provider: 'cloudflare', videoId: 'cf-1', cameraId: cam.id, status: 'processing', durationSec: null, startedAt: new Date(Date.now() - 125 * 60_000), error: null,
    }, cam);
    expect(r).toMatchObject({ gameId: g.id, created: true, changed: true });
    // ready later: same row, now with its length
    const again = await saveVideo(fx.league, {
      provider: 'cloudflare', videoId: 'cf-1', cameraId: cam.id, status: 'ready', durationSec: 7300, startedAt: new Date(Date.now() - 125 * 60_000), error: null,
    }, cam);
    expect(again).toMatchObject({ id: r.id, gameId: g.id, created: false, changed: true });
    const [row] = await db.select().from(videos).where(eq(videos.id, r.id));
    expect(row).toMatchObject({ status: 'ready', durationSec: 7300, matched: 'auto' });
    expect(row.readyAt).toBeTruthy();
    // a practice in the morning matches nothing
    const p = await saveVideo(fx.league, {
      provider: 'cloudflare', videoId: 'cf-2', cameraId: cam.id, status: 'ready', durationSec: 3000, startedAt: new Date(Date.now() - 20 * 3600_000), error: null,
    }, cam);
    expect(p.gameId).toBeNull();
  });

  it('a recording the office took off its game is not matched again', async () => {
    const fx = await makeLeague();
    const cam = await makeCamera(fx, { provider: 'cloudflare', inputId: 'li-office' });
    await makeGameAt(fx, 60, { status: 'live' });
    const v = await makeVideo(fx, { gameId: null, cameraId: cam.id, provider: 'cloudflare', status: 'processing', startedAt: new Date(Date.now() - 55 * 60_000) });
    await db.update(videos).set({ matched: 'office' }).where(eq(videos.id, v.id));
    const r = await saveVideo(fx.league, { provider: 'cloudflare', videoId: v.videoId, cameraId: cam.id, status: 'ready', durationSec: 4000, startedAt: v.startedAt, error: null }, cam);
    expect(r.gameId).toBeNull();
  });

  it('a notice from Cloudflare is saved for the camera it came from, even under its old key', async () => {
    const fx = await makeLeague();
    const cam = await makeCamera(fx, { provider: 'cloudflare', inputId: 'li-now' });
    await db.update(cameras).set({ oldInputs: ['li-before'] }).where(eq(cameras.id, cam.id));
    const g = await makeGameAt(fx, 30, { status: 'live' });
    const notice = (uid: string, liveInput: string) => ({ uid, liveInput, created: new Date(Date.now() - 35 * 60_000).toISOString(), status: { state: 'live-inprogress' } });
    expect(await handleStreamNotice(notice('cf-a', 'li-now'))).toBe('saved');
    expect(await handleStreamNotice(notice('cf-b', 'li-before'))).toBe('saved');
    expect(await handleStreamNotice(notice('cf-c', 'li-unknown'))).toBe('ignored');
    expect(await handleStreamNotice({ hello: 'world' })).toBe('ignored');
    const rows = await db.select().from(videos).where(eq(videos.cameraId, cam.id));
    expect(rows.map(r => [r.videoId, r.gameId, r.status]).sort()).toEqual([['cf-a', g.id, 'recording'], ['cf-b', g.id, 'recording']]);
  });
});
