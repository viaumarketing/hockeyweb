// Who may watch a game's video: the league's rule, passes, game passes, free games and staff.
import { beforeAll, describe, expect, it } from 'vitest';
import { dbAvailable, truncateAll } from '../../helpers/db';
import { giveGamePass, givePass, makeGame, makeLeague, makeUser, viewerOf } from './fixtures';

const up = await dbAvailable();

describe.skipIf(!up)('watchAccess', async () => {
  const { watchAccess } = await import('@/lib/video/access');
  beforeAll(truncateAll);

  it('free: everyone, even without an account', async () => {
    const fx = await makeLeague('free');
    const g = await makeGame(fx);
    expect(await watchAccess(null, fx.league, g, 'live')).toEqual({ ok: true, reason: 'free', purchaseId: null });
  });

  it('account: anyone signed in', async () => {
    const fx = await makeLeague('account');
    const g = await makeGame(fx);
    expect(await watchAccess(null, fx.league, g, 'replay')).toEqual({ ok: false, reason: 'signin' });
    const u = await makeUser();
    expect(await watchAccess(viewerOf(u), fx.league, g, 'replay')).toMatchObject({ ok: true, reason: 'account' });
  });

  it('package: a pass covering the league, with the purchase that watch time counts toward', async () => {
    const fx = await makeLeague('package');
    const g = await makeGame(fx);
    const u = await makeUser();
    expect(await watchAccess(null, fx.league, g, 'live')).toEqual({ ok: false, reason: 'signin' });
    expect(await watchAccess(viewerOf(u), fx.league, g, 'live')).toEqual({ ok: false, reason: 'purchase' });
    const pass = await givePass(u.id);
    expect(await watchAccess(viewerOf(u), fx.league, g, 'live')).toEqual({ ok: true, reason: 'package', purchaseId: pass.id });
  });

  it('a pass without replays opens live games only', async () => {
    const fx = await makeLeague('package');
    const g = await makeGame(fx);
    const u = await makeUser();
    await givePass(u.id, { features: ['live'] });
    expect(await watchAccess(viewerOf(u), fx.league, g, 'live')).toMatchObject({ ok: true });
    expect(await watchAccess(viewerOf(u), fx.league, g, 'replay')).toEqual({ ok: false, reason: 'purchase' });
  });

  it('a lapsed pass opens nothing', async () => {
    const fx = await makeLeague('package');
    const g = await makeGame(fx);
    const u = await makeUser();
    await givePass(u.id, { accessUntil: new Date(Date.now() - 60_000) });
    expect(await watchAccess(viewerOf(u), fx.league, g, 'live')).toEqual({ ok: false, reason: 'purchase' });
  });

  it('a game pass opens its own game, not the next one', async () => {
    const fx = await makeLeague('package');
    const g1 = await makeGame(fx);
    const g2 = await makeGame(fx, { dayOffset: 1 });
    const u = await makeUser();
    const gp = await giveGamePass(u.id, fx.league.id, g1.id);
    expect(await watchAccess(viewerOf(u), fx.league, g1, 'replay')).toEqual({ ok: true, reason: 'game_pass', purchaseId: gp.id });
    expect(await watchAccess(viewerOf(u), fx.league, g2, 'replay')).toEqual({ ok: false, reason: 'purchase' });
    expect(await watchAccess(viewerOf(u), fx.league, null, 'replay')).toEqual({ ok: false, reason: 'purchase' });
  });

  it('a game the office made free opens to anyone signed in', async () => {
    const fx = await makeLeague('package');
    const g = await makeGame(fx, { freeVideo: true });
    const u = await makeUser();
    expect(await watchAccess(viewerOf(u), fx.league, g, 'live')).toEqual({ ok: true, reason: 'account', purchaseId: null });
    expect(await watchAccess(null, fx.league, g, 'live')).toEqual({ ok: false, reason: 'signin' });
  });

  it('league staff always, other leagues’ staff not', async () => {
    const fx = await makeLeague('package');
    const other = await makeLeague('package');
    const g = await makeGame(fx);
    const u = await makeUser();
    expect(await watchAccess(viewerOf(u, [{ leagueId: fx.league.id, role: 'scorekeeper', teamId: null }]), fx.league, g, 'live')).toMatchObject({ ok: true, reason: 'staff' });
    expect(await watchAccess(viewerOf(u, [{ leagueId: other.league.id, role: 'admin', teamId: null }]), fx.league, g, 'live')).toEqual({ ok: false, reason: 'purchase' });
  });
});
