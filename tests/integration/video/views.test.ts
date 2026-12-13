// Watch time: each report adds at most a minute, never more than the time since the last one,
// to the view it belongs to; and only games with video can be reported on.
import { sql } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import { dbAvailable, truncateAll } from '../../helpers/db';
import { givePass, makeCamera, makeGame, makeLeague, makeUser, makeVideo } from './fixtures';

const up = await dbAvailable();

describe.skipIf(!up)('recording watch time', async () => {
  const { db } = await import('@/db');
  const { FIRST_PING_MAX_SEC, recordPing, VIEW_MAX_SEC, viewExists } = await import('@/lib/video/views');
  const { pingTarget } = await import('@/lib/video/ping');
  beforeAll(truncateAll);

  const viewId = () => `view${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`;
  const age = (id: string, seconds: number) => db.execute(sql`update video_views set last_ping_at = now() - make_interval(secs => ${seconds}) where id = ${id}`);

  it('credits at most a minute per report, and no more than the time since the last one', async () => {
    const fx = await makeLeague();
    const g = await makeGame(fx, { status: 'final', dayOffset: -1 });
    const u = await makeUser();
    const pass = await givePass(u.id);
    const id = viewId();
    const base = { viewId: id, userId: u.id, leagueId: fx.league.id, gameId: g.id, kind: 'replay' as const, purchaseId: pass.id };
    // a new view's first report: at most the player's first interval
    expect(await recordPing({ ...base, claimed: 3600 })).toBe(FIRST_PING_MAX_SEC);
    expect(await viewExists(id)).toBe(true);
    expect(await viewExists(viewId())).toBe(false);
    // straight away again: only the slack
    expect(await recordPing({ ...base, claimed: 60 })).toBe(FIRST_PING_MAX_SEC + 5);
    await age(id, 30);
    expect(await recordPing({ ...base, claimed: 30 })).toBe(FIRST_PING_MAX_SEC + 35);
    await age(id, 300);
    expect(await recordPing({ ...base, claimed: 300 })).toBe(FIRST_PING_MAX_SEC + 95);
    const [row] = (await db.execute<{ purchase_id: number; seconds: number }>(sql`select purchase_id, seconds from video_views where id = ${id}`)).rows;
    expect(row).toEqual({ purchase_id: pass.id, seconds: FIRST_PING_MAX_SEC + 95 });
  });

  it('a view stops growing at six hours', async () => {
    const fx = await makeLeague();
    const g = await makeGame(fx, { status: 'final', dayOffset: -1 });
    const u = await makeUser();
    const id = viewId();
    const base = { viewId: id, userId: u.id, leagueId: fx.league.id, gameId: g.id, kind: 'replay' as const, purchaseId: null };
    await recordPing({ ...base, claimed: 10 });
    await db.execute(sql`update video_views set seconds = ${VIEW_MAX_SEC - 20}, last_ping_at = now() - interval '2 minutes' where id = ${id}`);
    expect(await recordPing({ ...base, claimed: 60 })).toBe(VIEW_MAX_SEC);
  });

  it('a view id can’t be taken over by another person, game or kind', async () => {
    const fx = await makeLeague();
    const g1 = await makeGame(fx, { status: 'final', dayOffset: -1 });
    const g2 = await makeGame(fx, { status: 'final', dayOffset: -2 });
    const [a, b] = [await makeUser(), await makeUser()];
    const id = viewId();
    const base = { viewId: id, userId: a.id, leagueId: fx.league.id, gameId: g1.id, kind: 'replay' as const, purchaseId: null, claimed: 30 };
    expect(await recordPing(base)).toBe(30);
    expect(await recordPing({ ...base, userId: b.id })).toBeNull();
    expect(await recordPing({ ...base, userId: null })).toBeNull();
    expect(await recordPing({ ...base, gameId: g2.id })).toBeNull();
    expect(await recordPing({ ...base, kind: 'live' })).toBeNull();
    const [row] = (await db.execute<{ seconds: number; user_id: number }>(sql`select seconds, user_id from video_views where id = ${id}`)).rows;
    expect(row).toEqual({ seconds: 30, user_id: a.id });
  });

  it('anonymous views (free leagues) are counted on their own', async () => {
    const fx = await makeLeague('free');
    const g = await makeGame(fx, { status: 'final', dayOffset: -1 });
    const id = viewId();
    expect(await recordPing({ viewId: id, userId: null, leagueId: fx.league.id, gameId: g.id, kind: 'replay', purchaseId: null, claimed: 25 })).toBe(25);
    expect(await recordPing({ viewId: id, userId: null, leagueId: fx.league.id, gameId: g.id, kind: 'replay', purchaseId: null, claimed: 25 })).toBe(30);
  });

  it('only games with video playing can be reported on', async () => {
    const fx = await makeLeague();
    const cam = await makeCamera(fx);
    const replay = await makeGame(fx, { status: 'final', dayOffset: -1 });
    await makeVideo(fx, { gameId: replay.id, cameraId: cam.id });
    const live = await makeGame(fx, { status: 'live' });
    const later = await makeGame(fx, { dayOffset: 3 });
    const noVideo = await makeGame(fx, { status: 'final', dayOffset: -2, venueId: fx.awayVenue, home: fx.away, away: fx.home });
    expect((await pingTarget(replay.id, 'replay'))?.game.id).toBe(replay.id);
    expect((await pingTarget(live.id, 'live'))?.league.id).toBe(fx.league.id);
    expect(await pingTarget(live.id, 'replay')).toBeNull();
    expect(await pingTarget(later.id, 'live')).toBeNull();
    expect(await pingTarget(noVideo.id, 'replay')).toBeNull();
    expect(await pingTarget(99_999_999, 'replay')).toBeNull();
  });
});
