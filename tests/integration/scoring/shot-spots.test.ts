// Shot locations at the console against the test database: saved through the console's own
// commands (shot_locations, the team's shots, the shooter's), a goal's spot linked to its goal and
// kept in step with it, refused when the league doesn't record them or the shot doesn't fit the game,
// saved once per request id, and loaded with the game sheet.
import { and, eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { dbAvailable, truncateAll } from '../../helpers/db';

const office = vi.hoisted(() => ({ current: null as unknown }));
// the office's switch is a server action: audited() reads the request's address, and there is no page to refresh
vi.mock('next/headers', () => ({ headers: async () => new Headers(), cookies: async () => ({ get: () => undefined }) }));
vi.mock('next/cache', async orig => ({ ...(await orig<typeof import('next/cache')>()), refresh: () => {} }));
vi.mock('@/lib/people/context', async orig => ({ ...(await orig<typeof import('@/lib/people/context')>()), adminOffice: async () => office.current }));

const ok = await dbAvailable();

describe.skipIf(!ok)('shot locations at the console', async () => {
  const { db } = await import('@/db');
  const S = await import('@/db/schema');
  const { createDefaultPenalties } = await import('@/lib/hockey/penalties');
  const { runCommand, loadConsoleState } = await import('@/lib/scoring/server');
  const { CommandError } = await import('@/lib/scoring/reducer');
  type Viewer = import('@/lib/auth/permissions').Viewer;
  type Command = import('@/lib/scoring/commands').Command;

  let gameId = 0;
  let leagueId = 0;
  let home = 0;
  let away = 0;
  let other = 0;
  const pid: Record<string, number> = {};
  let keeper: Viewer;
  let admin: Viewer;
  let seq = 0;

  const viewer = (id: number, memberships: Viewer['memberships'], name = `User ${id}`): Viewer => ({
    id, email: `u${id}@example.com`, name, platformRole: null, emailVerified: true, twoStepOn: false, memberships, impersonatorId: null,
  });
  const send = (command: Command, requestId = `spot-${++seq}`) => runCommand({ gameId, requestId, command, viewer: keeper });
  const refused = async (p: Promise<unknown>, msg: RegExp) => {
    const err = await p.then(() => null, e => e);
    expect(err).toBeInstanceOf(CommandError);
    expect((err as Error).message).toMatch(msg);
  };
  const spots = () => db.select().from(S.shotLocations).where(eq(S.shotLocations.gameId, gameId)).orderBy(S.shotLocations.id);
  const teamShots = async (teamId: number, period = 1) =>
    (await db.select().from(S.gameShots).where(and(eq(S.gameShots.gameId, gameId), eq(S.gameShots.teamId, teamId), eq(S.gameShots.period, period))))[0]?.shots ?? 0;
  const playerShots = async (playerId: number) =>
    (await db.select().from(S.gamePlayerStats).where(and(eq(S.gamePlayerStats.gameId, gameId), eq(S.gamePlayerStats.playerId, playerId))))[0]?.shots ?? 0;
  const shotMap = (on: boolean) => db.update(S.leagues).set({ settings: { periods: { count: 3, minutes: 20 }, shotMap: on } }).where(eq(S.leagues.id, leagueId));

  beforeAll(async () => {
    await truncateAll();
    const [league] = await db.insert(S.leagues).values({ slug: 'spotl', name: 'Spot League', abbreviation: 'SL', settings: { periods: { count: 3, minutes: 20 }, shotMap: true } }).returning();
    leagueId = league.id;
    await createDefaultPenalties(db, leagueId);
    const [season] = await db.insert(S.seasons).values({ leagueId, name: '2026-27', isCurrent: true }).returning();
    const [h] = await db.insert(S.teams).values({ leagueId, slug: 'home', city: 'Hometown', name: 'Hawks', abbr: 'HOM' }).returning();
    const [a] = await db.insert(S.teams).values({ leagueId, slug: 'away', city: 'Awayville', name: 'Owls', abbr: 'AWY' }).returning();
    const [o] = await db.insert(S.teams).values({ leagueId, slug: 'other', city: 'Elsewhere', name: 'Elks', abbr: 'OTH' }).returning();
    home = h.id;
    away = a.id;
    other = o.id;
    const add = async (key: string, teamId: number, number: string, position: string, status = 'active') => {
      const [p] = await db.insert(S.players).values({ leagueId, firstName: key, lastName: `Player${key}`, searchName: `${key} player${key}`.toLowerCase(), position }).returning();
      await db.insert(S.rosterEntries).values({ leagueId, seasonId: season.id, teamId, playerId: p.id, number, status });
      pid[key] = p.id;
    };
    for (let i = 1; i <= 6; i++) await add(`h${i}`, home, String(i), 'F');
    await add('hg', home, '30', 'G');
    for (let i = 1; i <= 6; i++) await add(`a${i}`, away, String(10 + i), 'F');
    await add('ag', away, '35', 'G');
    await add('hInj', home, '44', 'F', 'injured');
    const [g] = await db.insert(S.games).values({ leagueId, seasonId: season.id, date: '2026-12-13', time: '19:30', homeTeamId: home, awayTeamId: away }).returning();
    gameId = g.id;
    const [u, ad] = await db.insert(S.users).values([{ email: 'keeper@example.com', name: 'Kim Keeper' }, { email: 'admin@example.com', name: 'Ada Admin' }]).returning();
    keeper = viewer(u.id, [{ leagueId, role: 'scorekeeper', teamId: null }], 'Kim Keeper');
    admin = viewer(ad.id, [{ leagueId, role: 'admin', teamId: null }], 'Ada Admin');
    await send({ type: 'game.start' });
  });

  it('saves a shot on goal with the team’s and the shooter’s shots, once per request id', async () => {
    const cmd: Command = { type: 'spot.add', teamId: home, period: 1, elapsed: 120, x: 800, y: 480, kind: 'shot', playerId: pid.h1 };
    const out = await send(cmd, 'shot-1');
    expect(out.repeat).toBe(false);
    expect(out.createdId).toBeGreaterThan(0);
    expect(out.change).toBe('shots');
    expect(out.sheet.spots?.find(x => x.id === out.createdId)).toMatchObject({ teamId: home, playerId: pid.h1, kind: 'shot' });
    const rows = await spots();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      id: out.createdId, leagueId, teamId: home, playerId: pid.h1, eventId: null, period: 1, elapsed: 120, x: 800, y: 480, kind: 'shot', createdBy: keeper.id,
    });
    expect(await teamShots(home)).toBe(1);
    expect(await playerShots(pid.h1)).toBe(1);
    // the device sends it again (a lost answer): nothing twice
    const again = await send(cmd, 'shot-1');
    expect(again.repeat).toBe(true);
    expect(again.createdId).toBe(out.createdId);
    expect(await spots()).toHaveLength(1);
    expect(await teamShots(home)).toBe(1);
  });

  it('deletes a spot with its shot; a miss or a block leaves the shots alone', async () => {
    const [shot] = await spots();
    await send({ type: 'spot.delete', spotId: shot.id });
    expect(await spots()).toHaveLength(0);
    expect(await teamShots(home)).toBe(0);
    expect(await playerShots(pid.h1)).toBe(0);
    await send({ type: 'spot.add', teamId: away, period: 1, elapsed: 200, x: 300, y: 150, kind: 'miss', playerId: pid.a2 });
    await send({ type: 'spot.add', teamId: away, period: 1, elapsed: null, x: 350, y: 800, kind: 'block' });
    expect((await spots()).map(r => [r.kind, r.playerId, r.elapsed])).toEqual([['miss', pid.a2, 200], ['block', null, null]]);
    expect(await teamShots(away)).toBe(0);
  });

  it('links a goal’s spot to its goal and keeps it in step', async () => {
    const goal = await send({ type: 'goal.add', teamId: home, period: 1, elapsed: 300, playerId: pid.h2, addShot: true, spot: { x: 850, y: 470 } });
    const eventId = goal.createdId!;
    const mine = async () => (await db.select().from(S.shotLocations).where(eq(S.shotLocations.eventId, eventId)))[0];
    expect(await mine()).toMatchObject({ kind: 'goal', teamId: home, playerId: pid.h2, period: 1, elapsed: 300, x: 850, y: 470 });
    // counted once, as the goal's shot
    expect(await teamShots(home)).toBe(1);
    const spotId = (await mine()).id;
    await refused(send({ type: 'spot.delete', spotId }), /belongs to a goal/);
    // the scorer and the time change: the spot follows; it moves, then comes off
    await send({ type: 'event.update', eventId, patch: { playerId: pid.h3, elapsed: 330 } });
    expect(await mine()).toMatchObject({ id: spotId, playerId: pid.h3, elapsed: 330, x: 850, y: 470 });
    await send({ type: 'event.update', eventId, patch: {}, spot: { x: 700, y: 300 } });
    expect(await mine()).toMatchObject({ id: spotId, x: 700, y: 300 });
    await send({ type: 'event.update', eventId, patch: {}, spot: null });
    expect(await mine()).toBeUndefined();
    // back on, then the goal is deleted: its spot goes with it
    await send({ type: 'event.update', eventId, patch: {}, spot: { x: 820, y: 520 } });
    expect(await mine()).toMatchObject({ kind: 'goal', x: 820 });
    await send({ type: 'event.delete', eventId });
    expect(await mine()).toBeUndefined();
    expect((await spots()).every(r => r.kind !== 'goal')).toBe(true);
  });

  it('refuses a spot the league, the team or the ice does not allow, leaving nothing behind', async () => {
    const before = (await spots()).length;
    const shot = (extra: Partial<Extract<Command, { type: 'spot.add' }>> = {}): Command =>
      ({ type: 'spot.add', teamId: home, period: 1, elapsed: 400, x: 600, y: 500, kind: 'shot', ...extra });
    await refused(send(shot({ teamId: other })), /That team is not in this game/);
    await refused(send(shot({ playerId: pid.hInj })), /isn't dressed for that team/);
    await refused(send(shot({ playerId: pid.a1 })), /isn't dressed for that team/);
    await refused(send(shot({ x: 1200 })), /Tap a spot on the ice/);
    await refused(send(shot({ period: 2 })), /hasn't reached that period/);
    await refused(send(shot({ kind: 'goal' as 'shot' })), /on goal, missed the net or blocked/);
    await shotMap(false);
    await refused(send(shot()), /doesn’t record where shots come from/);
    // a goal still goes in, without its spot
    const g = await send({ type: 'goal.add', teamId: away, period: 1, elapsed: 500, playerId: pid.a1, spot: { x: 800, y: 500 } });
    expect(g.createdId).toBeGreaterThan(0);
    await shotMap(true);
    expect(await spots()).toHaveLength(before);
  });

  it('loads the spots with the game sheet, and tells the console the league records them', async () => {
    await send({ type: 'spot.add', teamId: home, period: 1, elapsed: 600, x: 780, y: 520, kind: 'shot', playerId: pid.h4 });
    const res = await loadConsoleState(gameId, keeper);
    expect('state' in res).toBe(true);
    if (!('state' in res)) return;
    expect(res.state.rules.shotMap).toBe(true);
    expect(res.state.sheet.spots?.map(x => x.kind).sort()).toEqual(['block', 'miss', 'shot']);
    expect(res.state.sheet.spots?.find(x => x.kind === 'shot')).toMatchObject({ playerId: pid.h4, x: 780, y: 520 });
  });

  it('follows the office’s Shot locations switch, keeping what was recorded', async () => {
    const { saveShotMap } = await import('@/app/office/[league]/rules/stats/actions');
    const { getLeagueById } = await import('@/lib/leagues');
    const { invalidateLeague } = await import('@/lib/cache');
    const fd = (on: boolean) => {
      const f = new FormData();
      if (on) f.set('shotMap', 'on');
      return f;
    };
    const settings = async () => (await db.select({ s: S.leagues.settings }).from(S.leagues).where(eq(S.leagues.id, leagueId)))[0].s;
    invalidateLeague(leagueId);
    office.current = { league: (await getLeagueById(leagueId))!, viewer: admin, base: '/office/spotl' };
    const kept = (await spots()).length;
    expect(await saveShotMap('spotl', {}, fd(false))).toEqual({ ok: true, message: 'Shot locations are off. The spots already recorded are kept.' });
    expect((await settings())?.shotMap).toBeUndefined();
    expect((await settings())?.periods).toEqual({ count: 3, minutes: 20 });
    await refused(send({ type: 'spot.add', teamId: home, period: 1, elapsed: 700, x: 700, y: 500, kind: 'shot' }), /doesn’t record where shots come from/);
    expect(await spots()).toHaveLength(kept);
    expect(await saveShotMap('spotl', {}, fd(false))).toEqual({ ok: true, message: 'Nothing changed: shot locations are off.' });
    expect((await saveShotMap('spotl', {}, fd(true))).message).toMatch(/^Shot locations are on\./);
    expect((await settings())?.shotMap).toBe(true);
    await send({ type: 'spot.add', teamId: home, period: 1, elapsed: 700, x: 700, y: 500, kind: 'shot' });
    expect(await spots()).toHaveLength(kept + 1);
    // in the league's change history, by the admin
    const history = await db.select().from(S.auditLog).where(and(eq(S.auditLog.tableName, 'leagues'), eq(S.auditLog.via, 'office: shot locations')));
    expect(history.map(h => h.userId)).toEqual([admin.id, admin.id]);
  });
});
