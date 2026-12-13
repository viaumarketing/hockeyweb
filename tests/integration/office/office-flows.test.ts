// The office's main flows against a real database: games, the schedule builder's commit, roster
// imports, and the playoffs from seeding to the next round and back.
import { and, asc, eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { dbAvailable, truncateAll } from '../../helpers/db';

// actorFor() reads the request's address: there is no request in a test
vi.mock('next/headers', () => ({ headers: async () => new Headers(), cookies: async () => ({ get: () => undefined }) }));
// the office's actions: signed in as the test's office, and a redirect ends the action
const signedIn = vi.hoisted(() => ({ o: null as unknown }));
vi.mock('@/lib/office/context', async orig => ({ ...(await orig<typeof import('@/lib/office/context')>()), office: async () => signedIn.o }));
vi.mock('next/navigation', async orig => ({
  ...(await orig<typeof import('next/navigation')>()),
  redirect: (url: string) => {
    throw new Error(`redirect ${url}`);
  },
}));

const ok = await dbAvailable();

describe.skipIf(!ok)('office flows', async () => {
  const { db } = await import('@/db');
  const schema = await import('@/db/schema');
  const { getLeagueById } = await import('@/lib/leagues');
  const games = await import('@/lib/office/games');
  const sched = await import('@/lib/office/schedule');
  const rosters = await import('@/lib/office/rosters');
  const { readRosterSheet } = await import('@/lib/office/roster-read');
  const po = await import('@/lib/office/playoffs');
  type Office = import('@/lib/office/context').Office;

  let o: Office;
  let seasonId: number;
  let teamIds: number[];
  let venueId: number;

  const season = async () => (await db.select().from(schema.seasons).where(eq(schema.seasons.id, seasonId)))[0];

  beforeAll(async () => {
    await truncateAll();
    const [lg] = await db.insert(schema.leagues).values({ slug: 'testl', name: 'Test League', abbreviation: 'TL', timezone: 'UTC' }).returning();
    const [s] = await db.insert(schema.seasons).values({ leagueId: lg.id, name: '2026-27', isCurrent: true, startDate: '2026-10-01', endDate: '2027-03-31' }).returning();
    seasonId = s.id;
    const [v] = await db.insert(schema.venues).values({ leagueId: lg.id, name: 'Memorial Arena', city: 'Avon' }).returning();
    venueId = v.id;
    const ts = await db.insert(schema.teams).values(['Avon', 'Brant', 'Cobourg', 'Dundas'].map((city, i) => ({
      leagueId: lg.id, slug: city.toLowerCase(), city, name: 'Club', abbr: city.slice(0, 3).toUpperCase(), homeVenueId: i === 0 ? v.id : null,
    }))).returning();
    teamIds = ts.map(t => t.id);
    await db.insert(schema.seasonTeams).values(teamIds.map(teamId => ({ seasonId, teamId, leagueId: lg.id })));
    const [u] = await db.insert(schema.users).values({ email: 'admin@example.com', name: 'Test Admin' }).returning();
    const league = (await getLeagueById(lg.id))!;
    o = {
      league, base: '/office/testl', isAdmin: true, isScorekeeper: true, isEditor: true, teamIds: [], role: 'admin', roleName: 'League admin',
      viewer: { id: u.id, email: 'admin@example.com', name: 'Test Admin', platformRole: null, emailVerified: true, twoStepOn: false, memberships: [], impersonatorId: null },
    };
  });

  const input = (over: Partial<import('@/lib/office/games').GameInput> = {}): import('@/lib/office/games').GameInput => ({
    seasonId, gameType: 'regular', gameNumber: null, date: '2026-11-06', time: '19:30', homeTeamId: teamIds[0], awayTeamId: teamIds[1],
    venueId: null, venueName: null, notes: null, streamUrl: null, ...over,
  });

  it('adds a game at the home team’s venue, warns about clashes, then postpones, restores and deletes it', async () => {
    const id = await games.createGame(o, input());
    const g = (await games.leagueGame(o.league.id, id))!;
    expect(g.venueId).toBe(venueId);
    expect(g.startsAt?.toISOString()).toBe('2026-11-06T19:30:00.000Z');
    expect(await games.checkGameRefs(o.league.id, input({ awayTeamId: teamIds[0] }))).toHaveProperty('awayTeamId');
    expect(await games.gameClashes(o.league.id, input({ awayTeamId: teamIds[2], venueId }))).toEqual(expect.arrayContaining([
      expect.stringMatching(/already play that day/), expect.stringMatching(/venue already has a game/),
    ]));

    expect(await games.updateGame(o, g, input({ date: '2026-11-07', time: '18:00' }))).toEqual({});
    const moved = (await games.leagueGame(o.league.id, id))!;
    expect(moved).toMatchObject({ date: '2026-11-07', version: g.version + 1 });

    expect((await games.setGameStatus(o, moved, 'postpone')).ok).toMatch(/postponed/);
    const pp = (await games.leagueGame(o.league.id, id))!;
    expect(pp.status).toBe('postponed');
    await games.setGameStatus(o, pp, 'restore');
    const back = (await games.leagueGame(o.league.id, id))!;
    expect(back.status).toBe('scheduled');

    // a played game stays
    await db.update(schema.games).set({ status: 'final', homeScore: 2, awayScore: 1 }).where(eq(schema.games.id, id));
    const played = (await games.leagueGame(o.league.id, id))!;
    expect((await games.deleteGame(o, played)).error).toBeTruthy();
    expect((await games.setGameStatus(o, played, 'cancel')).error).toBeTruthy();
    await db.update(schema.games).set({ status: 'scheduled' }).where(eq(schema.games.id, id));
    expect(await games.deleteGame(o, (await games.leagueGame(o.league.id, id))!)).toEqual({});
    expect(await games.leagueGame(o.league.id, id)).toBeNull();

    // the change history knows who did it
    const audit = await db.select().from(schema.auditLog).where(eq(schema.auditLog.gameId, id));
    expect(audit.length).toBeGreaterThan(3);
    expect(audit[0]).toMatchObject({ actorName: 'Test Admin', actorRole: 'admin' });
  });

  it('previews a generated schedule and creates it in one go, replacing unplayed games', async () => {
    const p = sched.readGenParams({ go: '1', team: teamIds.map(String), mm: 'all', mall: '2', start: '2026-11-13', day: ['5'], t5: '19:00' }, {
      teamIds, startDate: '2026-11-13', time: '19:30', matchups: { mode: 'all', all: 2, div: 4, other: 2 },
    });
    const preview = await sched.previewSchedule(o.league, await season(), p);
    expect(preview.error).toBeUndefined();
    expect(preview.games).toHaveLength(12);
    expect(preview.balance.every(b => b.home === 3 && b.away === 3)).toBe(true);
    const r1 = await sched.commitPlan(o, await season(), 'regular', preview.games.map(sched.planRow), { replace: false, via: 'test', matchups: p.matchups });
    expect(r1).toEqual({ created: 12, removed: 0 });
    // again with replace: the 12 unplayed games are swapped for the new ones
    const r2 = await sched.commitPlan(o, await season(), 'regular', preview.games.map(sched.planRow), { replace: true, via: 'test' });
    expect(r2).toEqual({ created: 12, removed: 12 });
    const all = await db.select().from(schema.games).where(eq(schema.games.seasonId, seasonId));
    expect(all).toHaveLength(12);
    const [lg] = await db.select().from(schema.leagues).where(eq(schema.leagues.id, o.league.id));
    expect(lg.settings.scheduleMatchups).toEqual({ mode: 'all', all: 2, div: 4, other: 2 });
    // a damaged plan is refused
    expect((await sched.readPlan(o.league.id, '[["2026-11-13","19:00",999999,1,null,null,null]]')).error).toBeTruthy();
  });

  it('imports a roster: new players, numbers, and the moves', async () => {
    const sheet = readRosterSheet('#,First name,Last name,Position,Birthdate\n17,Alex,Martin,C,2008-03-14\n30,Pat,Kerr,G,\n2,Lee,Wong,D,');
    if ('error' in sheet) throw new Error(sheet.error);
    const s = await season();
    const plan = rosters.planRosterImport(sheet.rows, await rosters.importContext(o.league.id, s.id, teamIds[0]));
    expect(plan.map(r => r.kind)).toEqual(['new', 'new', 'new']);
    expect(await rosters.applyRosterImport(o, s, teamIds[0], plan)).toEqual({ created: 3, added: 0, updated: 0 });
    // the same file again changes nothing; a new number is an update
    const again = rosters.planRosterImport(sheet.rows, await rosters.importContext(o.league.id, s.id, teamIds[0]));
    expect(again.map(r => r.kind)).toEqual(['same', 'same', 'same']);
    const sheet2 = readRosterSheet('#,First name,Last name\n18,Alex,Martin');
    if ('error' in sheet2) throw new Error(sheet2.error);
    const upd = rosters.planRosterImport(sheet2.rows, await rosters.importContext(o.league.id, s.id, teamIds[0]));
    expect(upd[0].kind).toBe('update');
    await rosters.applyRosterImport(o, s, teamIds[0], upd);
    const entries = await db.select().from(schema.rosterEntries).where(eq(schema.rosterEntries.teamId, teamIds[0]));
    expect(entries.map(e => e.number).sort()).toEqual(['18', '2', '30']);
  });

  it('marks rookies for the season from the roster table and a spreadsheet, and keeps them in the history', async () => {
    const s = await season();
    const rookies = async () => (await db.select({ playerId: schema.rookieSeasons.playerId }).from(schema.rookieSeasons)
      .where(eq(schema.rookieSeasons.seasonId, s.id))).map(r => r.playerId).sort((a, b) => a - b);
    const entries = await db.select().from(schema.rosterEntries).where(eq(schema.rosterEntries.teamId, teamIds[0])).orderBy(asc(schema.rosterEntries.id));
    const [alex, pat, lee] = entries;
    const row = (e: typeof alex, over: Partial<import('@/lib/office/rosters').RosterRowInput> = {}) => ({
      rosterId: e.id, number: e.number, status: e.status, letter: e.letter, remove: false, ...over,
    });
    // ticked in the table: one change each, with the captain's letter
    expect(await rosters.saveRoster(o, s, teamIds[0], [row(alex, { rookie: true, letter: 'C' }), row(pat, { rookie: true }), row(lee, { rookie: false })]))
      .toEqual({ changed: 2, removed: 0 });
    expect(await rookies()).toEqual([alex.playerId, pat.playerId].sort((a, b) => a - b));
    // the same again: nothing changes
    expect(await rosters.saveRoster(o, s, teamIds[0], [row(alex, { rookie: true, letter: 'C' }), row(pat, { rookie: true })])).toEqual({ changed: 0, removed: 0 });

    // a spreadsheet: Pat is no rookie after all, Lee is, a new player is too; blank leaves Alex alone
    const sheet = readRosterSheet('First name,Last name,Rookie\nPat,Kerr,no\nLee,Wong,yes\nAlex,Martin,\nNia,Fox,yes');
    if ('error' in sheet) throw new Error(sheet.error);
    const plan = rosters.planRosterImport(sheet.rows, await rosters.importContext(o.league.id, s.id, teamIds[0]));
    expect(plan.map(r => [r.kind, r.changes.join()])).toEqual([['update', 'not a rookie'], ['update', 'rookie'], ['same', ''], ['new', '']]);
    expect(await rosters.applyRosterImport(o, s, teamIds[0], plan)).toEqual({ created: 1, added: 0, updated: 2 });
    const [nia] = await db.select().from(schema.players).where(eq(schema.players.firstName, 'Nia'));
    expect(await rookies()).toEqual([alex.playerId, lee.playerId, nia.id].sort((a, b) => a - b));

    // the change history says who was marked
    const { auditLog } = schema;
    const log = await db.select().from(auditLog).where(eq(auditLog.tableName, 'rookie_seasons'));
    expect(log.length).toBeGreaterThanOrEqual(5);
  });

  it('saves a player’s number, status, captaincy and rookie season from their page', async () => {
    const { savePlayerSeason } = await import('@/app/office/[league]/players/actions');
    const s = await season();
    const [lee] = await db.select().from(schema.rosterEntries).innerJoin(schema.players, eq(schema.players.id, schema.rosterEntries.playerId))
      .where(and(eq(schema.rosterEntries.teamId, teamIds[0]), eq(schema.players.firstName, 'Lee')));
    const e = lee.roster_entries;
    const fields = (v: Record<string, string>) => {
      const fd = new FormData();
      for (const [k, x] of Object.entries(v)) fd.set(k, x);
      return fd;
    };
    const save = (fd: FormData) => savePlayerSeason('testl', e.playerId, s.id, { ok: false }, fd).then(r => r, (err: Error) => err.message);
    signedIn.o = o;
    // an affiliate, an assistant captain, no longer a rookie (the box left unticked)
    expect(await save(fields({ [`number_${e.id}`]: '4', [`status_${e.id}`]: 'ap', [`letter_${e.id}`]: 'A' })))
      .toBe(`redirect /office/testl/players/${e.playerId}?ok=Saved.`);
    const [after] = await db.select().from(schema.rosterEntries).where(eq(schema.rosterEntries.id, e.id));
    expect(after).toMatchObject({ number: '4', status: 'ap', letter: 'A' });
    expect(await db.select().from(schema.rookieSeasons).where(eq(schema.rookieSeasons.playerId, e.playerId))).toHaveLength(0);
    // ticked: a rookie again; the same again changes nothing
    const rookie = fields({ [`number_${e.id}`]: '4', [`status_${e.id}`]: 'ap', [`letter_${e.id}`]: 'A', rookie: 'on' });
    expect(await save(rookie)).toMatch(/\?ok=Saved\.$/);
    expect(await save(rookie)).toMatch(/\?ok=Nothing\+to\+change\.$/);
    expect(await db.select().from(schema.rookieSeasons).where(eq(schema.rookieSeasons.playerId, e.playerId))).toHaveLength(1);
    expect(await save(fields({ [`number_${e.id}`]: '140' }))).toMatchObject({ ok: false, error: 'A number is from 0 to 99.' });
    // a team manager of another team changes nothing here
    signedIn.o = { ...o, isAdmin: false, role: 'team', teamIds: [teamIds[1]] };
    expect(await save(rookie)).toMatchObject({ ok: false, error: 'Only the league office changes this player’s place on other teams.' });
    signedIn.o = o;
  });

  it('runs the playoffs: seeds, first round, a decided series, the next round, undo', async () => {
    // a finished regular season: Avon > Brant > Cobourg > Dundas (best of 3 alternates home ice)
    await db.delete(schema.games).where(eq(schema.games.seasonId, seasonId));
    const results: [number, number, number, number][] = [[0, 1, 4, 1], [0, 2, 3, 2], [0, 3, 5, 0], [1, 2, 3, 1], [1, 3, 2, 1], [2, 3, 4, 3]];
    await db.insert(schema.games).values(results.map(([h, a, hs, as], i) => ({
      leagueId: o.league.id, seasonId, date: `2026-12-0${i + 1}`, homeTeamId: teamIds[h], awayTeamId: teamIds[a], status: 'final', homeScore: hs, awayScore: as, finalType: 'REG',
    })));
    await db.update(schema.seasons).set({
      playoffFormat: { qualify: 'league', total: 4, perGroup: 4, wildcards: 0, bracket: 'league', winnersFirst: false, reseed: false, home: '2-2-1-1-1', rounds: [{ name: 'Semifinals', bestOf: 3 }, { name: 'Final', bestOf: 3 }] },
    }).where(eq(schema.seasons.id, seasonId));
    const { invalidateLeague } = await import('@/lib/cache');
    invalidateLeague(o.league.id);

    const preview = await po.previewPlan(o.league, await season(), (await po.playoffState(o.league, await season())).format);
    expect(preview.plan.groups[0].teams.map(t => t.team.id)).toEqual(teamIds);
    const start = await po.startPlayoffs(o, await season(), {
      format: (await po.playoffState(o.league, await season())).format, overrides: {}, schedule: { on: true, startDate: '2027-01-02', gap: 2, time: '19:00' },
    });
    expect(start.error).toBeUndefined();
    let st = await po.playoffState(o.league, await season());
    expect(st.rounds[0].series).toHaveLength(2);
    const [s1, s2] = st.rounds[0].series;
    expect([s1.highTeamId, s1.lowTeamId]).toEqual([teamIds[0], teamIds[3]]);
    expect(s1.games.map(g => g.gameNumber)).toEqual(['G1', 'G2', 'G3']);
    expect(s1.games.map(g => g.homeTeamId)).toEqual([teamIds[0], teamIds[3], teamIds[0]]);
    expect((await po.startPlayoffs(o, await season(), { format: st.format, overrides: {}, schedule: { on: false, startDate: '2027-01-02', gap: 2, time: null } })).error).toMatch(/already/);

    // the high seeds win games 1 and 2: game 3 isn't needed
    const win = async (s: typeof s1, n: number) => {
      const g = s.games[n];
      await db.update(schema.games).set({ status: 'final', homeScore: g.homeTeamId === s.highTeamId ? 3 : 1, awayScore: g.homeTeamId === s.highTeamId ? 1 : 3 }).where(eq(schema.games.id, g.id));
      await po.syncAfterResult(g.id);
    };
    await win(s1, 0);
    expect((await po.startNextRound(o, await season(), { on: false, startDate: '2027-01-10', gap: 2, time: null })).error).toMatch(/needs a winner/);
    await win(s1, 1);
    await win(s2, 0);
    await win(s2, 1);
    st = await po.playoffState(o.league, await season());
    expect(st.roundDone).toBe(true);
    expect(st.rounds[0].series[0].status).toMatch(/win 2–0/);
    const g3 = st.rounds[0].series[0].games[2];
    expect(g3).toMatchObject({ status: 'cancelled', autoCancelled: true });

    const next = await po.startNextRound(o, await season(), { on: true, startDate: '2027-01-12', gap: 1, time: '19:00' });
    expect(next.ok).toMatch(/Final/);
    st = await po.playoffState(o.league, await season());
    expect(st.rounds).toHaveLength(2);
    expect([st.rounds[1].series[0].highTeamId, st.rounds[1].series[0].lowTeamId]).toEqual([teamIds[0], teamIds[1]]);

    // undo the final, then reopen a semifinal result: its game 3 comes back
    expect((await po.undoLastRound(o, await season())).ok).toMatch(/Final/);
    await db.update(schema.games).set({ status: 'scheduled', homeScore: 0, awayScore: 0 }).where(eq(schema.games.id, s1.games[1].id));
    await po.syncAfterResult(s1.games[1].id);
    const [back3] = await db.select().from(schema.games).where(eq(schema.games.id, g3.id));
    expect(back3).toMatchObject({ status: 'scheduled', autoCancelled: false });

    // a series can be made longer: games are added after the last one
    expect((await po.editSeries(o, await season(), s2.id, { roundName: 'Semifinals', bestOf: 5, swap: false, gap: 2 })).ok).toBeTruthy();
    const s2games = await db.select().from(schema.games).where(eq(schema.games.seriesId, s2.id)).orderBy(asc(schema.games.date));
    expect(s2games.filter(g => g.status !== 'cancelled' || g.autoCancelled).map(g => g.gameNumber)).toEqual(['G1', 'G2', 'G3', 'G4', 'G5']);

    // undoing the first round starts over (no game of it may be played)
    expect((await po.undoLastRound(o, await season())).error).toMatch(/played/);
    const pteams = await db.select().from(schema.playoffTeams).where(and(eq(schema.playoffTeams.seasonId, seasonId)));
    expect(pteams).toHaveLength(4);
  });
});
