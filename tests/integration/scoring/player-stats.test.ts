// A league's player stats end to end: the office turns stats on and off (only the changes are
// stored), the scoring console asks for what the league keeps and saves the numbers typed in, and
// the season's tables show them, or leave them out once the league turns them off.
import { and, eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { dbAvailable, truncateAll } from '../../helpers/db';

const h = vi.hoisted(() => ({ viewer: null as unknown }));
// audited() reads the request's address, and the action refreshes the page: there is no request here
vi.mock('next/headers', () => ({ headers: async () => new Headers(), cookies: async () => ({ get: () => undefined }) }));
vi.mock('next/cache', async orig => ({ ...(await orig<typeof import('next/cache')>()), refresh: () => {} }));
vi.mock('@/lib/auth/viewer', async orig => ({ ...(await orig<typeof import('@/lib/auth/viewer')>()), requireLeagueAdmin: async () => h.viewer }));

const ok = await dbAvailable();

describe.skipIf(!ok)('player stats', async () => {
  const { db } = await import('@/db');
  const S = await import('@/db/schema');
  const { createDefaultPenalties } = await import('@/lib/hockey/penalties');
  const { getLeagueBySlug } = await import('@/lib/leagues');
  const { skaterStatsFor } = await import('@/lib/hockey/queries');
  const { skaterTable } = await import('@/lib/site/stat-tables');
  const { runCommand, loadConsoleState } = await import('@/lib/scoring/server');
  const { savePlayerStats, resetPlayerStats } = await import('@/app/office/[league]/rules/stats/actions');
  const { DEFAULT_PLAYER_STATS } = await import('@/lib/hockey/stat-catalog');
  type Viewer = import('@/lib/auth/permissions').Viewer;
  type Command = import('@/lib/scoring/commands').Command;

  let leagueId = 0;
  let seasonId = 0;
  let gameId = 0;
  let home = 0;
  const pid: Record<string, number> = {};
  let keeper: Viewer;
  let seq = 0;
  const send = (command: Command) => runCommand({ gameId, requestId: `ps-${++seq}`, command, viewer: keeper });

  /** The office form with these stats checked (core stats need no box). */
  const form = (skater: string[], goalie: string[]) => {
    const fd = new FormData();
    for (const k of skater) fd.set(`sk_${k}`, 'on');
    for (const k of goalie) fd.set(`gk_${k}`, 'on');
    return fd;
  };
  const stored = async () => (await db.select({ s: S.leagues.settings }).from(S.leagues).where(eq(S.leagues.id, leagueId)))[0].s?.playerStats;

  beforeAll(async () => {
    await truncateAll();
    const [league] = await db.insert(S.leagues).values({ slug: 'statl', name: 'Stats League', abbreviation: 'SL', settings: { periods: { count: 3, minutes: 20 } } }).returning();
    leagueId = league.id;
    await createDefaultPenalties(db, leagueId);
    const [season] = await db.insert(S.seasons).values({ leagueId, name: '2026-27', isCurrent: true }).returning();
    seasonId = season.id;
    const [hm] = await db.insert(S.teams).values({ leagueId, slug: 'home', city: 'Hometown', name: 'Hawks', abbr: 'HOM' }).returning();
    const [aw] = await db.insert(S.teams).values({ leagueId, slug: 'away', city: 'Awayville', name: 'Owls', abbr: 'AWY' }).returning();
    home = hm.id;
    const add = async (key: string, teamId: number, number: string, position: string) => {
      const [p] = await db.insert(S.players).values({ leagueId, firstName: key, lastName: `Player${key}`, searchName: `${key} player${key}`.toLowerCase(), position }).returning();
      await db.insert(S.rosterEntries).values({ leagueId, seasonId, teamId, playerId: p.id, number, status: 'active' });
      pid[key] = p.id;
    };
    for (const [k, pos] of [['hc', 'C'], ['hd', 'D'], ['hw', 'LW']] as const) await add(k, hm.id, String(Object.keys(pid).length + 1), pos);
    await add('hg', hm.id, '30', 'G');
    for (const [k, pos] of [['ac', 'C'], ['ad', 'D'], ['aw', 'RW']] as const) await add(k, aw.id, String(Object.keys(pid).length + 10), pos);
    await add('ag', aw.id, '35', 'G');
    const [g] = await db.insert(S.games).values({ leagueId, seasonId, date: '2026-12-13', time: '19:30', homeTeamId: hm.id, awayTeamId: aw.id }).returning();
    gameId = g.id;
    const [u] = await db.insert(S.users).values([{ email: 'office@example.com', name: 'Olive Office' }, { email: 'keeper@example.com', name: 'Kim Keeper' }]).returning();
    h.viewer = { id: u.id, email: u.email, name: u.name, platformRole: 'owner', emailVerified: true, twoStepOn: false, memberships: [], impersonatorId: null };
    keeper = { id: u.id + 1, email: 'keeper@example.com', name: 'Kim Keeper', platformRole: null, emailVerified: true, twoStepOn: false, memberships: [{ leagueId, role: 'scorekeeper', teamId: null }], impersonatorId: null };
  });

  it('starts with the standard stats, and the console asks for shots and time on ice', async () => {
    expect((await getLeagueBySlug('statl'))!.rules.playerStats).toEqual(DEFAULT_PLAYER_STATS);
    const res = await loadConsoleState(gameId, keeper);
    if (!('state' in res)) throw new Error('no console');
    expect(res.state.rules.stats).toEqual({ inputs: ['shots', 'toiSeconds'], plusMinus: true });
  });

  it('stores only what the office changed, and the console follows', async () => {
    const skater = [...DEFAULT_PLAYER_STATS.skater.filter(k => k !== 'pm' && k !== 'atoi'), 'hits', 'foPct'];
    const goalie = [...DEFAULT_PLAYER_STATS.goalie, 'gs'];
    const r = await savePlayerStats('statl', { ok: false }, form(skater, goalie));
    expect(r).toMatchObject({ ok: true });
    expect(r.message).toMatch(/^Saved: turned on .*hits.* and turned off .*plus\/minus/);
    expect(await stored()).toEqual({ skater: { pm: false, atoi: false, hits: true, foPct: true }, goalie: { gs: true } });

    const league = (await getLeagueBySlug('statl'))!;
    expect(league.rules.playerStats.skater).toContain('hits');
    expect(league.rules.playerStats.skater).not.toContain('pm');
    const res = await loadConsoleState(gameId, keeper);
    if (!('state' in res)) throw new Error('no console');
    // faceoff percentage needs both faceoff counts; no time on ice, no one asked who was on the ice
    expect(res.state.rules.stats).toEqual({ inputs: ['shots', 'hits', 'faceoffsWon', 'faceoffsLost'], plusMinus: false });

    // the same form again changes nothing
    expect((await savePlayerStats('statl', { ok: false }, form(skater, goalie))).message).toMatch(/^Nothing changed/);
  });

  it('never turns off a core stat', async () => {
    await savePlayerStats('statl', { ok: false }, form([], []));
    const league = (await getLeagueBySlug('statl'))!;
    expect(league.rules.playerStats.skater).toEqual(['gp', 'g', 'a', 'pts']);
    expect(league.rules.playerStats.goalie).toEqual(['gp', 'w', 'l']);
  });

  it('saves the numbers typed in for each player, and forgets a player with none left', async () => {
    await savePlayerStats('statl', { ok: false }, form([...DEFAULT_PLAYER_STATS.skater, 'hits', 'blk', 'foPct', 'tk', 'gv'], DEFAULT_PLAYER_STATS.goalie));
    await send({ type: 'game.start' });
    await send({ type: 'player.stats', playerId: pid.hc, shots: 3, hits: 2, faceoffsWon: 11, faceoffsLost: 7 });
    await send({ type: 'player.stats', playerId: pid.hd, blocks: 4, takeaways: 1, giveaways: 2 });
    await send({ type: 'player.stats', playerId: pid.ac, hits: 1 });
    const rows = await db.select().from(S.gamePlayerStats).where(eq(S.gamePlayerStats.gameId, gameId));
    expect(rows.find(r => r.playerId === pid.hc)).toMatchObject({ teamId: home, shots: 3, hits: 2, faceoffsWon: 11, faceoffsLost: 7, blocks: null, toiSeconds: null });
    expect(rows.find(r => r.playerId === pid.hd)).toMatchObject({ blocks: 4, takeaways: 1, giveaways: 2, hits: null });

    // a changed number is saved; a player whose numbers are all cleared has no row left
    await send({ type: 'player.stats', playerId: pid.hc, hits: 5 });
    await send({ type: 'player.stats', playerId: pid.ac, hits: null });
    const after = await db.select().from(S.gamePlayerStats).where(eq(S.gamePlayerStats.gameId, gameId));
    expect(after.find(r => r.playerId === pid.hc)?.hits).toBe(5);
    expect(after.some(r => r.playerId === pid.ac)).toBe(false);

    // the sheet reads them back the same
    const res = await loadConsoleState(gameId, keeper);
    if (!('state' in res)) throw new Error('no console');
    expect(res.state.sheet.pstats.find(r => r.playerId === pid.hd)).toMatchObject({ blocks: 4, takeaways: 1, giveaways: 2 });
  });

  it('shows the numbers in the season’s stats, and leaves out what the league turned off', async () => {
    await send({ type: 'goal.add', teamId: home, period: 1, elapsed: 300, playerId: pid.hc, assist1Id: pid.hd });
    await send({ type: 'clock', action: 'end-period' });
    await send({ type: 'clock', action: 'next-period' });
    await send({ type: 'clock', action: 'end-period' });
    await send({ type: 'clock', action: 'next-period' });
    await send({ type: 'clock', action: 'end-period' });
    await send({ type: 'game.final', finalType: 'REG' });
    const [g] = await db.select({ status: S.games.status }).from(S.games).where(and(eq(S.games.id, gameId)));
    expect(g.status).toBe('final');

    let league = (await getLeagueBySlug('statl'))!;
    const rows = await skaterStatsFor(league, seasonId);
    const c = rows.find(r => r.playerId === pid.hc)!;
    expect(c).toMatchObject({ g: 1, sog: 3, hits: 5, fow: 11, fol: 7, evg: 1, a1: 0 });
    expect(c.foPct).toBeCloseTo(11 / 18);
    expect(rows.find(r => r.playerId === pid.hd)).toMatchObject({ a: 1, a1: 1, blk: 4, tk: 1, gv: 2 });
    let t = skaterTable(rows, { shown: league.rules.playerStats.skater });
    expect(t.cols.map(x => x.key)).toEqual(expect.arrayContaining(['hits', 'blk', 'foPct', 'tk', 'gv']));

    // back to the standard stats: the extra columns go, and so does sorting by them
    await resetPlayerStats('statl', { ok: false }, new FormData());
    expect(await stored()).toBeUndefined();
    league = (await getLeagueBySlug('statl'))!;
    t = skaterTable(await skaterStatsFor(league, seasonId), { shown: league.rules.playerStats.skater, sort: 'hits' });
    expect(t.cols.some(x => x.key === 'hits')).toBe(false);
    expect(t.key).toBe('pts');
  });

  it('marks this season’s rookies and captains in the stats, and lists the rookies alone', async () => {
    await db.insert(S.rookieSeasons).values({ leagueId, seasonId, playerId: pid.hd });
    await db.update(S.rosterEntries).set({ letter: 'C' }).where(eq(S.rosterEntries.playerId, pid.hc));
    const { invalidateLeague } = await import('@/lib/cache');
    invalidateLeague(leagueId);
    const league = (await getLeagueBySlug('statl'))!;
    const rows = await skaterStatsFor(league, seasonId);
    expect(rows.find(r => r.playerId === pid.hd)?.rookie).toBe(true);
    expect(rows.find(r => r.playerId === pid.hc)?.rookie).toBe(false);
    expect(skaterTable(rows, { rookies: true }).rows.map(r => r.playerId)).toEqual([pid.hd]);

    // the API: rookies=1, with each player's letter and whether they're a rookie
    const { GET } = await import('@/app/api/v2/leagues/[slug]/stats/[kind]/route');
    const get = async (qs: string) => (await GET(new Request(`http://x/api/v2/leagues/statl/stats/skaters${qs}`), { params: Promise.resolve({ slug: 'statl', kind: 'skaters' }) }));
    const body = await (await get('?rookies=1')).json();
    expect(body.rows.map((r: { player: { id: number } }) => r.player.id)).toEqual([pid.hd]);
    expect(body.rows[0]).toMatchObject({ rookie: true, letter: null });
    const all = await (await get('')).json();
    expect(all.rows.find((r: { player: { id: number } }) => r.player.id === pid.hc)).toMatchObject({ rookie: false, letter: 'C' });
    const file = await get('?rookies=1&format=csv');
    expect(file.headers.get('content-disposition')).toMatch(/-rookies\.csv/);
  });
});
