// Comparing players, shot charts and where players were drafted, against the test database: this
// season's and career numbers side by side with each row's leader (goalies with goalies), the shot
// maps of a game and of a player's season from spots inserted directly, and "Drafted by" lines and
// a team's picks from the league's public drafts that are under way or complete.
import { eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import { dbAvailable, truncateAll } from '../../helpers/db';

const ok = await dbAvailable();

describe.skipIf(!ok)('compare, shot maps and drafted-by', async () => {
  const { db } = await import('@/db');
  const S = await import('@/db/schema');
  const { invalidateLeague } = await import('@/lib/cache');
  const { gameDetail } = await import('@/lib/hockey/queries');
  const { getLeagueById } = await import('@/lib/leagues');
  const C = await import('@/lib/site/compare');
  const M = await import('@/lib/site/shot-map');
  const D = await import('@/lib/site/draft-history');

  let leagueId = 0;
  let seasonId = 0;
  let lastSeason = 0;
  let home = 0;
  let away = 0;
  const pid: Record<string, number> = {};
  const gid: Record<string, number> = {};
  const league = async () => (await getLeagueById(leagueId))!;
  const row = <T extends { key: string }>(rows: T[], key: string): T => rows.find(r => r.key === key)!;

  /** A final game: the players who dressed, goals as [team, scorer, assist?], each team's shots on goal. */
  async function game(key: string, season: number, date: string, dressed: string[], goals: [number, string, string?][], shots: { home: number; away: number }) {
    const hs = goals.filter(g => g[0] === home).length;
    const [g] = await db.insert(S.games).values({
      leagueId, seasonId: season, date, time: '19:00', homeTeamId: home, awayTeamId: away, status: 'final', period: 3, homeScore: hs, awayScore: goals.length - hs, finalType: 'REG',
    }).returning();
    await db.insert(S.gameLineups).values(dressed.map(k => ({ gameId: g.id, teamId: k.startsWith('h') ? home : away, playerId: pid[k], starter: k.endsWith('g') })));
    await db.insert(S.gameEvents).values([
      { leagueId, gameId: g.id, type: 'goalie', teamId: home, period: 1, elapsed: 0, playerId: pid.hg },
      { leagueId, gameId: g.id, type: 'goalie', teamId: away, period: 1, elapsed: 0, playerId: pid.ag },
    ]);
    if (goals.length) {
      await db.insert(S.gameEvents).values(goals.map(([teamId, s, a1], i) => ({
        leagueId, gameId: g.id, type: 'goal', teamId, period: 1 + (i % 3), elapsed: 60 * (i + 1), playerId: pid[s], assist1Id: a1 ? pid[a1] : null, strength: 'EV',
      })));
    }
    await db.insert(S.gameShots).values([{ gameId: g.id, teamId: home, period: 1, shots: shots.home }, { gameId: g.id, teamId: away, period: 1, shots: shots.away }]);
    gid[key] = g.id;
  }

  beforeAll(async () => {
    await truncateAll();
    const [lg] = await db.insert(S.leagues).values({ slug: 'cmpl', name: 'Compare League', abbreviation: 'CMP', timezone: 'America/Toronto', settings: { periods: { count: 3, minutes: 20 } } }).returning();
    leagueId = lg.id;
    const [last] = await db.insert(S.seasons).values({ leagueId, name: '2025-26', isCurrent: false, startDate: '2025-09-01' }).returning();
    const [cur] = await db.insert(S.seasons).values({ leagueId, name: '2026-27', isCurrent: true, startDate: '2026-09-01' }).returning();
    lastSeason = last.id;
    seasonId = cur.id;
    const [hm] = await db.insert(S.teams).values({ leagueId, slug: 'hawks', city: 'Hometown', name: 'Hawks', abbr: 'HOM' }).returning();
    const [aw] = await db.insert(S.teams).values({ leagueId, slug: 'owls', city: 'Awayville', name: 'Owls', abbr: 'AWY' }).returning();
    home = hm.id;
    away = aw.id;
    for (const [k, pos] of [['hc', 'C'], ['hd', 'D'], ['hg', 'G'], ['ac', 'C'], ['ag', 'G']] as const) {
      const [p] = await db.insert(S.players).values({ leagueId, firstName: k.toUpperCase(), lastName: `Player${k}`, searchName: `${k} player${k}`, position: pos }).returning();
      for (const s of [lastSeason, seasonId]) {
        await db.insert(S.rosterEntries).values({ leagueId, seasonId: s, teamId: k.startsWith('h') ? home : away, playerId: p.id, number: String(Object.keys(pid).length + 10), status: 'active' });
      }
      pid[k] = p.id;
    }
    const [other] = await db.insert(S.leagues).values({ slug: 'othc', name: 'Other', abbreviation: 'OTH', timezone: 'America/Toronto' }).returning();
    const [op] = await db.insert(S.players).values({ leagueId: other.id, firstName: 'Out', lastName: 'Sider', searchName: 'out sider', position: 'C' }).returning();
    pid.other = op.id;

    // last season: a 2-0 win, both goals by HC (AC didn't dress)
    await game('last', lastSeason, '2026-02-01', ['hc', 'hd', 'hg', 'ag'], [[home, 'hc'], [home, 'hc']], { home: 20, away: 10 });
    // this season: the Owls win 2-1, then the Hawks win 2-0
    await game('g1', seasonId, '2026-12-01', ['hc', 'hd', 'hg', 'ac', 'ag'], [[home, 'hc', 'hd'], [away, 'ac'], [away, 'ac']], { home: 20, away: 25 });
    await game('g2', seasonId, '2026-12-05', ['hc', 'hd', 'hg', 'ac', 'ag'], [[home, 'hc'], [home, 'hd', 'hc']], { home: 30, away: 15 });
    invalidateLeague(leagueId);
  });

  it('reads the players asked for, and finds each row’s leader', () => {
    expect(C.comparedIds(['12', '34,56', 'x', '12', '78'])).toEqual([12, 34, 56]);
    expect(C.comparedIds('9')).toEqual([9]);
    expect(C.comparedIds(undefined)).toEqual([]);
    expect(C.compareQuery([1, 2], 'smith')).toBe('?p=1&p=2&q=smith');
    expect(C.compareQuery([])).toBe('');
    expect(C.leadersOf([1, 2, 2])).toEqual([1, 2]);
    expect(C.leadersOf([3, null, 3])).toEqual([]);
    expect(C.leadersOf([2.5, 3.1], true)).toEqual([0]);
    expect(C.leadersOf([5, null])).toEqual([]);
    expect(C.leadersOf([4, 4, 4])).toEqual([]);
  });

  it('compares skaters: this season and career, side by side, with the leaders', async () => {
    const c = await C.comparePlayers(await league(), [pid.hc, pid.ac, pid.hg, pid.other]);
    expect(c.goalie).toBe(false);
    expect(c.players.map(p => [p.name, p.team?.abbr, p.number, p.seasons])).toEqual([['HC Playerhc', 'HOM', '10', 2], ['AC Playerac', 'AWY', '13', 1]]);
    // a goalie doesn't compare with skaters; another league's player isn't found
    expect(c.left).toEqual([{ id: pid.hg, name: 'HG Playerhg' }]);
    expect(c.seasonName).toBe('2026-27');
    // this season: 2 GP each; HC 2 G 1 A, AC 2 G
    expect(row(c.seasonRows, 'gp')).toMatchObject({ cells: ['2', '2'], leaders: [] });
    expect(row(c.seasonRows, 'g')).toMatchObject({ cells: ['2', '2'], leaders: [] });
    expect(row(c.seasonRows, 'a')).toMatchObject({ cells: ['1', '0'], leaders: [0] });
    expect(row(c.seasonRows, 'pts')).toMatchObject({ label: 'PTS', cells: ['3', '2'], leaders: [0] });
    // career: last season's two goals too
    expect(row(c.careerRows, 'gp')).toMatchObject({ cells: ['3', '2'], leaders: [0] });
    expect(row(c.careerRows, 'g')).toMatchObject({ cells: ['4', '2'], leaders: [0] });
    // the order asked
    const back = await C.comparePlayers(await league(), [pid.ac, pid.hc]);
    expect(back.players.map(p => p.id)).toEqual([pid.ac, pid.hc]);
    expect(row(back.seasonRows, 'pts').leaders).toEqual([1]);
    expect((await C.comparePlayers(await league(), [])).players).toEqual([]);
  });

  it('compares goalies with goalies, the lower goals-against average leading', async () => {
    const c = await C.comparePlayers(await league(), [pid.hg, pid.ag, pid.hc]);
    expect(c.goalie).toBe(true);
    expect(c.players.map(p => p.id)).toEqual([pid.hg, pid.ag]);
    expect(c.left.map(p => p.id)).toEqual([pid.hc]);
    // HG: 2 goals on 40 shots; AG: 3 on 50
    expect(row(c.seasonRows, 'gaa')).toMatchObject({ cells: ['1.00', '1.50'], leaders: [0] });
    expect(row(c.seasonRows, 'svPct').leaders).toEqual([0]);
    expect(row(c.seasonRows, 'w')).toMatchObject({ cells: ['1', '1'], leaders: [] });
  });

  // a spot from feet: d from the end boards, w from the middle (negative: the shooter's left)
  const at = (d: number, w: number) => ({ x: Math.round(1000 - d * 10), y: Math.round(500 + w / 0.085) });
  it('draws a game’s shots, both teams and by period, once the league keeps them', async () => {
    let lg = await league();
    const d1 = (await gameDetail(lg, gid.g1))!;
    const spot = (teamId: number, player: string, period: number, elapsed: number, kind: string, p: { x: number; y: number }) => ({ leagueId, gameId: gid.g1, teamId, playerId: pid[player], period, elapsed, kind, ...p });
    await db.insert(S.shotLocations).values([
      spot(home, 'hc', 1, 300, 'goal', at(15, 0)),
      spot(home, 'hc', 1, 400, 'shot', at(31, -30)),
      spot(home, 'hc', 2, 754, 'miss', at(65, 0)),
      spot(home, 'hc', 2, 800, 'block', at(40, 18)),
      spot(away, 'ac', 1, 100, 'goal', at(20, 2)),
      spot(away, 'ac', 3, 1000, 'goal', at(31, 30)),
      spot(away, 'ac', 3, 1100, 'odd', at(5, 0)),
      // last season's game: not in this season's map
      { leagueId, gameId: gid.last, teamId: home, playerId: pid.hc, period: 1, elapsed: 50, kind: 'shot', ...at(20, 0) },
    ]);
    expect(await M.gameShotMap(lg, d1)).toBeNull(); // the league doesn't keep them
    await db.update(S.leagues).set({ settings: { periods: { count: 3, minutes: 20 }, shotMap: true } }).where(eq(S.leagues.id, leagueId));
    invalidateLeague(leagueId);
    lg = await league();
    expect(await M.gameShotMap(lg, (await gameDetail(lg, gid.g2))!)).toBeNull(); // no spots
    const map = (await M.gameShotMap(lg, d1))!;
    expect(map.filters.map(f => f.label)).toEqual(['All', '1st', '2nd', '3rd']);
    expect(map.sides.map(s => s.title)).toEqual(['Awayville Owls', 'Hometown Hawks']);
    const [owls, hawks] = map.sides;
    expect(owls.views.all.tally).toEqual({ attempts: 3, onGoal: 3, goals: 2, missed: 0, blocked: 0, pct: 2 / 3 });
    expect(owls.spots.map(s => [s.kind, s.area])).toEqual([['goal', 'slot'], ['goal', 'right'], ['shot', 'other']]);
    expect(hawks.views.all.tally).toEqual({ attempts: 4, onGoal: 2, goals: 1, missed: 1, blocked: 1, pct: 0.5 });
    expect(hawks.views.all.areas.map(a => [a.area, a.attempts])).toEqual([['slot', 2], ['left', 1], ['right', 0], ['point', 1], ['other', 0]]);
    expect(hawks.views.all.summary).toBe('4 shot attempts: 1 goal, 1 other shot on goal, 1 missed the net and 1 blocked. 1 of 2 shots on goal went in (50.0%). Most came from the slot (2).');
    expect(hawks.views['2'].summary).toBe('2 shot attempts in the 2nd period: 0 goals, 0 other shots on goal, 1 missed the net and 1 blocked.');
    expect(hawks.views['3'].summary).toBe('No shot attempts recorded in the 3rd period.');
    expect(hawks.spots[2]).toMatchObject({ kind: 'miss', when: '2nd 12:34', who: 'HC Playerhc', cx: 42.5, cy: 65 });
  });

  it('draws a player’s season, with shooting by area', async () => {
    const lg = await league();
    const map = (await M.playerShotMap(lg, pid.hc, { seasonId, seasonName: '2026-27' }, 'regular'))!;
    expect(map.filters).toEqual([]);
    expect(map.sides).toHaveLength(1);
    expect(map.sides[0].title).toBe('2026-27');
    expect(map.sides[0].spots).toHaveLength(4);
    expect(map.sides[0].spots[0].when).toBe('Dec 1 vs AWY');
    const slot = map.sides[0].views.all.areas.find(a => a.area === 'slot')!;
    expect(slot).toMatchObject({ attempts: 2, onGoal: 1, goals: 1, blocked: 1, pct: 1 });
    expect(await M.playerShotMap(lg, pid.hc, { seasonId, seasonName: '2026-27' }, 'playoff')).toBeNull();
    expect(await M.playerShotMap(lg, pid.hd, { seasonId, seasonName: '2026-27' }, 'regular')).toBeNull();
    expect((await M.playerShotMap(lg, pid.hc, { seasonId: lastSeason, seasonName: '2025-26' }, 'regular'))!.sides[0].spots).toHaveLength(1);
  });

  it('says where a player was drafted, and lists a team’s picks, from public drafts under way or complete', async () => {
    const draft = async (name: string, slug: string, status: string, draftAt: string, pub = true) =>
      (await db.insert(S.drafts).values({ leagueId, name, slug, status, draftAt: new Date(draftAt), public: pub, rounds: 3 }).returning())[0].id;
    const d25 = await draft('2025 Entry Draft', '2025-entry', 'complete', '2025-06-20T23:00:00Z');
    const d26 = await draft('2026 Entry Draft', '2026-entry', 'live', '2026-06-20T23:00:00Z');
    const hidden = await draft('Office practice', 'practice', 'complete', '2026-07-01T23:00:00Z', false);
    const setup = await draft('2027 Entry Draft', '2027-entry', 'setup', '2027-06-20T23:00:00Z');
    const [prospect] = await db.insert(S.draftProspects).values({ draftId: d26, playerId: pid.ac, firstName: 'AC', lastName: 'Playerac', position: 'C' }).returning();
    const pick = (draftId: number, round: number, n: number, overall: number, teamId: number, o: Partial<typeof S.draftPicks.$inferInsert> = {}) =>
      ({ draftId, round, pick: n, overall, teamId, originalTeamId: teamId, ...o });
    await db.insert(S.draftPicks).values([
      pick(d25, 1, 1, 1, home, { playerId: pid.hc, playerName: 'HC Playerhc', position: 'C', madeAt: new Date('2025-06-20T23:05:00Z') }),
      // a pick that came in a trade, of someone without a profile yet
      pick(d25, 2, 15, 35, away, { originalTeamId: home, playerName: 'Pat Prospect', position: 'D' }),
      // the prospect's profile names the player
      pick(d26, 2, 3, 13, home, { prospectId: prospect.id, playerName: 'AC Playerac' }),
      pick(d26, 3, 5, 25, home), // still to come
      pick(d26, 3, 6, 26, away, { skipped: true }),
      pick(hidden, 1, 1, 1, home, { playerId: pid.hd, playerName: 'HD Playerhd' }),
      pick(setup, 1, 1, 1, home, { playerId: pid.hd, playerName: 'HD Playerhd' }),
    ]);
    invalidateLeague(leagueId);

    const hc = await D.playerDraft(leagueId, pid.hc);
    expect(hc.map(p => p.text)).toEqual(['Drafted by Hometown Hawks, 2025 Entry Draft, round 1, 1st pick (1st overall)']);
    expect((await D.playerDraft(leagueId, pid.ac)).map(p => p.text)).toEqual(['Drafted by Hometown Hawks, 2026 Entry Draft, round 2, 3rd pick (13th overall)']);
    expect(await D.playerDraft(leagueId, pid.hd)).toEqual([]);
    expect(D.draftedText({ draft: 'X', round: 2, pick: 15, overall: 35 }, 'Kingston')).toBe('Drafted by Kingston, X, round 2, 15th pick (35th overall)');

    const hawks = await D.teamDraftPicks(leagueId, home);
    expect(hawks.map(d => [d.draft, d.status, d.picks.map(p => [p.overall, p.name, p.from?.id ?? null])])).toEqual([
      ['2026 Entry Draft', 'live', [[13, 'AC Playerac', null]]],
      ['2025 Entry Draft', 'complete', [[1, 'HC Playerhc', null]]],
    ]);
    expect((await D.teamDraftPicks(leagueId, home, 1)).map(d => d.draft)).toEqual(['2026 Entry Draft']);
    const owls = await D.teamDraftPicks(leagueId, away);
    expect(owls).toHaveLength(1);
    expect(owls[0].picks[0]).toMatchObject({ overall: 35, round: 2, pick: 15, name: 'Pat Prospect', playerId: null, from: { id: home } });

    // the API answers
    expect(D.playerDraftJson(hc, 'https://site.example.com')).toEqual([{
      draft: { id: d25, name: '2025 Entry Draft', slug: '2025-entry', status: 'complete', url: 'https://site.example.com/draft/2025-entry' },
      round: 1, pick: 1, overall: 1, team: expect.objectContaining({ id: home, slug: 'hawks', abbr: 'HOM' }),
      text: 'Drafted by Hometown Hawks, 2025 Entry Draft, round 1, 1st pick (1st overall)',
    }]);
    expect(D.teamDraftJson(owls, 'https://site.example.com')).toEqual([{
      draft: expect.objectContaining({ id: d25, slug: '2025-entry' }),
      picks: [{ round: 2, pick: 15, overall: 35, player: { id: null, name: 'Pat Prospect', position: 'D', url: null }, from: expect.objectContaining({ id: home }) }],
    }]);
    expect(D.teamDraftJson(hawks, 'https://s')[0].picks[0].player).toEqual({ id: pid.ac, name: 'AC Playerac', position: 'C', url: `https://s/players/${pid.ac}` });

    // in the player's and the team's API answers, and no fan vote in a league that doesn't run it
    const P = await import('@/app/api/v2/leagues/[slug]/players/[id]/route');
    const T = await import('@/app/api/v2/leagues/[slug]/teams/[team]/route');
    const Gm = await import('@/app/api/v2/leagues/[slug]/games/[id]/route');
    const req = (path: string) => new Request(`http://x/api/v2/leagues/cmpl/${path}`);
    const player = await (await P.GET(req(`players/${pid.hc}`), { params: Promise.resolve({ slug: 'cmpl', id: String(pid.hc) }) })).json();
    expect(player.drafted).toEqual([expect.objectContaining({ round: 1, pick: 1, overall: 1, text: 'Drafted by Hometown Hawks, 2025 Entry Draft, round 1, 1st pick (1st overall)' })]);
    expect((await (await P.GET(req(`players/${pid.hd}`), { params: Promise.resolve({ slug: 'cmpl', id: String(pid.hd) }) })).json()).drafted).toEqual([]);
    const team = await (await T.GET(req('teams/owls'), { params: Promise.resolve({ slug: 'cmpl', team: 'owls' }) })).json();
    expect(team.draftPicks).toEqual([{ draft: expect.objectContaining({ slug: '2025-entry' }), picks: [expect.objectContaining({ overall: 35, from: expect.objectContaining({ id: home }) })] }]);
    const g = await (await Gm.GET(req(`games/${gid.g1}`), { params: Promise.resolve({ slug: 'cmpl', id: String(gid.g1) }) })).json();
    expect(g.fanVote).toBeNull();
  });
});
