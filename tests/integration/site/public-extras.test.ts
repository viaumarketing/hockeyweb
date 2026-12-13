// The public site's extras against a real database: published suspensions (page, game, API),
// player movement, published lists, search, the season archive, the record book's new lists,
// milestones and the live state snapshot.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { dbAvailable, truncateAll } from '../../helpers/db';

const ok = await dbAvailable();

describe.skipIf(!ok)('public site extras', () => {
  const ids = { league: 0, season: 0, old: 0, a: 0, b: 0, p1: 0, p2: 0, goalie: 0, g1: 0, g2: 0, g3: 0, pen: 0, susp: 0 };

  beforeAll(async () => {
    await truncateAll();
    const { db } = await import('@/db');
    const s = await import('@/db/schema');
    const { playerSearchName } = await import('@/lib/text');
    const [league] = await db.insert(s.leagues).values({ slug: 'pubx', name: 'Public Extras League', abbreviation: 'PXL', settings: { historyComplete: true } }).returning();
    ids.league = league.id;
    const leagueId = league.id;
    const [old] = await db.insert(s.seasons).values({ leagueId, name: '2025–26', startDate: '2025-09-01' }).returning();
    const [season] = await db.insert(s.seasons).values({ leagueId, name: '2026–27', startDate: '2026-09-01', isCurrent: true }).returning();
    ids.old = old.id;
    ids.season = season.id;
    const [a, b] = await db.insert(s.teams).values([
      { leagueId, slug: 'avon', city: 'Avon', name: 'Aces', abbr: 'AVO' },
      { leagueId, slug: 'brant', city: 'Brant', name: 'Bears', abbr: 'BRA' },
    ]).returning();
    ids.a = a.id;
    ids.b = b.id;
    const person = (firstName: string, lastName: string, position = 'F') => ({ leagueId, firstName, lastName, position, searchName: playerSearchName(firstName, lastName), birthdate: '2006-04-02' });
    const [p1, p2, goalie] = await db.insert(s.players).values([person('Émile', 'Gagné', 'C'), person('Sam', 'Lee', 'D'), person('Gil', 'Stone', 'G')]).returning();
    Object.assign(ids, { p1: p1.id, p2: p2.id, goalie: goalie.id });
    await db.insert(s.rosterEntries).values([
      { leagueId, seasonId: season.id, teamId: a.id, playerId: p1.id, number: '9' },
      { leagueId, seasonId: season.id, teamId: a.id, playerId: p2.id, number: '4' },
      { leagueId, seasonId: season.id, teamId: b.id, playerId: goalie.id, number: '30' },
    ]);
    const game = { leagueId, seasonId: season.id, homeTeamId: a.id, awayTeamId: b.id };
    const [g1, g2, g3] = await db.insert(s.games).values([
      { ...game, date: '2026-12-01', time: '19:30', status: 'final', homeScore: 3, awayScore: 0, finalType: 'REG', officialAt: new Date('2026-12-01T23:00:00Z') },
      { ...game, date: '2027-01-10', time: '19:30', status: 'scheduled' },
      { ...game, date: '2027-01-17', time: '19:30', status: 'scheduled' },
    ]).returning();
    Object.assign(ids, { g1: g1.id, g2: g2.id, g3: g3.id });
    await db.insert(s.games).values({ leagueId, seasonId: old.id, homeTeamId: b.id, awayTeamId: a.id, date: '2026-02-01', status: 'final', homeScore: 2, awayScore: 1, finalType: 'REG' });
    const goal = (elapsed: number, playerId: number, assist1Id: number | null) => ({ leagueId, gameId: g1.id, type: 'goal', teamId: a.id, period: 1, elapsed, playerId, assist1Id, strength: 'EV' });
    await db.insert(s.gameEvents).values([goal(100, p1.id, p2.id), goal(200, p1.id, p2.id), goal(300, p1.id, null)]);
    const [pen] = await db.insert(s.gameEvents).values({ leagueId, gameId: g1.id, type: 'penalty', teamId: a.id, period: 2, elapsed: 50, playerId: p2.id, infraction: 'Match penalty', pim: 25 }).returning();
    ids.pen = pen.id;
    const [susp] = await db.insert(s.suspensions).values([
      { leagueId, teamId: a.id, playerId: p2.id, personName: 'Sam Lee', infraction: 'Match penalty', kind: 'games', games: 1, startDate: '2026-12-01', gameId: g1.id, eventId: pen.id, seasonId: season.id },
      { leagueId, teamId: a.id, playerId: p1.id, personName: 'Émile Gagné', infraction: 'Under league review', kind: 'games', games: 2, startDate: '2026-12-01', seasonId: season.id, public: false },
    ]).returning();
    ids.susp = susp.id;
    await db.insert(s.rosterMoves).values({ leagueId, seasonId: season.id, teamId: a.id, playerId: p1.id, kind: 'added', date: '2026-09-15' });
    const [pub, priv] = await db.insert(s.playerLists).values([
      { leagueId, name: 'Protected list', slug: 'protected', kind: 'protected', public: true },
      { leagueId, name: 'Scouting', slug: 'scouting', public: false },
    ]).returning();
    await db.insert(s.listEntries).values([
      { leagueId, listId: pub.id, teamId: a.id, playerId: p1.id, notes: 'private note' },
      { leagueId, listId: pub.id, teamId: b.id, firstName: 'Kai', lastName: 'Outside', birthdate: '2009-07-07', hometown: 'Paris, ON' },
      { leagueId, listId: priv.id, teamId: a.id, playerId: p2.id },
    ]);
    await db.insert(s.news).values({ leagueId, slug: 'gagne-scores', title: 'Gagné’s hat trick sinks Brant', status: 'published', publishedAt: new Date(Date.now() - 60_000) });
  });

  afterAll(async () => {
    const { pool } = await import('@/db');
    await pool.end();
  });

  const league = async () => (await import('@/lib/leagues')).getLeagueById(ids.league).then(l => l!);

  it('shows only published suspensions, with the incident and the next game missed', async () => {
    const { publicSuspensions, gameDiscipline, penaltySuspension } = await import('@/lib/site/discipline');
    const list = await publicSuspensions(ids.league);
    expect(list.map(s => s.id)).toEqual([ids.susp]);
    expect(list[0]).toMatchObject({ current: true, state: 'active', incident: { id: ids.g1 }, nextGame: { id: ids.g2 } });
    expect(await publicSuspensions(ids.league, { teamId: ids.b })).toEqual([]);
    const d = await gameDiscipline(ids.league, ids.g2);
    expect(d.serving.map(x => x.playerId)).toEqual([ids.p2]);
    expect(d.serving[0].note).toBe('Game 1 of 1');
    const from = await gameDiscipline(ids.league, ids.g1);
    expect(penaltySuspension(from, ids.pen, ids.p2)?.id).toBe(ids.susp);
  });

  it('answers the suspensions API with current ones only', async () => {
    const { GET } = await import('@/app/api/v2/leagues/[slug]/suspensions/route');
    const res = await GET(new Request('http://x/api/v2/leagues/pubx/suspensions'), { params: Promise.resolve({ slug: 'pubx' }) });
    const body = await res.json();
    expect(body.suspensions).toHaveLength(1);
    expect(body.suspensions[0]).toMatchObject({ status: 'active', games: 1, gamesServed: 0, nextGameId: ids.g2, person: { playerId: ids.p2 } });
  });

  it('lists a player’s roster moves and rights on published lists only', async () => {
    const { playerMovement } = await import('@/lib/site/movement');
    const m = await playerMovement(ids.league, ids.p1);
    expect(m.items.map(x => x.text)).toEqual(['Added to the Avon Aces roster']);
    expect(m.rights.map(r => r.listSlug)).toEqual(['protected']);
    expect((await playerMovement(ids.league, ids.p2)).rights).toEqual([]);
  });

  it('publishes only public lists, without private notes', async () => {
    const { publicList, publicLists } = await import('@/lib/site/lists');
    expect((await publicLists(ids.league)).map(l => l.slug)).toEqual(['protected']);
    expect(await publicList(ids.league, 'scouting')).toBeNull();
    const l = await publicList(ids.league, 'protected');
    expect(l?.entries).toHaveLength(2);
    const outside = l!.entries.find(e => e.last === 'Outside')!;
    expect(outside).toMatchObject({ playerId: null, birthYear: 2009, onWaivers: false });
    expect(JSON.stringify(l)).not.toContain('private note');
  });

  it('finds players, teams and news without accents', async () => {
    const { searchSite } = await import('@/lib/site/search');
    const r = await searchSite(ids.league, ids.season, 'gagne');
    expect(r.players.map(p => p.id)).toEqual([ids.p1]);
    expect(r.players[0].team?.id).toBe(ids.a);
    expect(r.news.map(n => n.slug)).toEqual(['gagne-scores']);
    expect((await searchSite(ids.league, ids.season, 'bra')).teams.map(t => t.slug)).toEqual(['brant']);
    expect((await searchSite(ids.league, ids.season, 'g')).q).toEqual([]);
  });

  it('sums up every season for the archive', async () => {
    const { seasonArchive } = await import('@/lib/site/seasons');
    const list = await seasonArchive(await league());
    expect(list.map(x => x.season.name)).toEqual(['2026–27', '2025–26']);
    expect(list[0]).toMatchObject({ played: 1, scheduled: 3, leader: { team: { id: ids.a } } });
    expect(list[1]).toMatchObject({ played: 1, leader: { team: { id: ids.b } } });
  });

  it('adds single-game assists and marks the season being played "so far"', async () => {
    const { recordBook } = await import('@/lib/site/records');
    const book = await recordBook(await league());
    const a = book.game.find(l => l.key === 'a')!;
    expect(a.entries[0]).toMatchObject({ value: 2, player: { id: ids.p2 } });
    const pts = book.season.find(l => l.key === 'pts')!;
    expect(pts.entries[0]).toMatchObject({ player: { id: ids.p1 }, soFar: true });
    expect(book.teamSeason.map(l => l.key)).toContain('streak');
  });

  it('finds milestones and big nights when the site has every game', async () => {
    const { latestMilestones, playerMilestones } = await import('@/lib/site/milestones');
    const L = await league();
    const labels = (await playerMilestones(L, ids.p1)).map(m => m.label);
    expect(labels).toEqual(expect.arrayContaining(['Hat trick', 'First career goal']));
    expect((await latestMilestones(L, 3))).toHaveLength(3);
    expect(await playerMilestones({ ...L, settings: {} }, ids.p1)).toEqual([]);
  });

  it('gives a snapshot of a game for live pages', async () => {
    const { GET } = await import('@/app/api/live/state/route');
    const res = await GET(new Request(`http://x/api/live/state?ids=${ids.g1},999999`));
    const body = await res.json();
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(body.games).toHaveLength(1);
    expect(body.games[0]).toMatchObject({ id: ids.g1, home: { abbr: 'AVO', score: 3 }, away: { abbr: 'BRA', score: 0 }, lastGoal: { scorer: 'Émile Gagné', period: '1st' } });
  });
});
