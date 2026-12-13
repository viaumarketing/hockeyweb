// A short draft against a real database: the order from the standings, the prospect pool (a sheet,
// a link to a player profile), the picks (a pick given to another team keeps its owner when the
// order changes), then the draft itself: the league's pick, a team manager's pick on their turn
// and not before, a skip, undos, pause and finish, and the players landing on the protected list.
import { and, asc, eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { dbAvailable, truncateAll } from '../../helpers/db';

// actorFor() reads the request's address: there is no request in a test
vi.mock('next/headers', () => ({ headers: async () => new Headers(), cookies: async () => ({ get: () => undefined }) }));

const ok = await dbAvailable();

describe.skipIf(!ok)('a draft from setup to the last pick', async () => {
  const { db } = await import('@/db');
  const S = await import('@/db/schema');
  const { getLeagueById } = await import('@/lib/leagues');
  const { invalidateLeague } = await import('@/lib/cache');
  const office = await import('@/lib/draft/office');
  const read = await import('@/lib/draft/read');
  const { readProspectSheet } = await import('@/lib/draft/sheet');
  type Office = import('@/lib/office/context').Office;

  let admin: Office;
  let manager: Office;
  let seasonId: number;
  let listId: number;
  let draftId: number;
  let samId: number;
  const team: Record<string, number> = {};

  const picks = () => db.select().from(S.draftPicks).where(eq(S.draftPicks.draftId, draftId)).orderBy(asc(S.draftPicks.overall));
  const draft = async () => (await read.getDraft(admin.league.id, draftId))!;
  const entries = () => db.select().from(S.listEntries).where(eq(S.listEntries.listId, listId)).orderBy(asc(S.listEntries.id));
  const input = (over: Partial<import('@/lib/draft/office').DraftInput> = {}): import('@/lib/draft/office').DraftInput => ({
    name: 'Bantam Draft 2026', slug: '', seasonId, draftAt: null, rounds: 2, orderType: 'snake', pickSeconds: 60, listId, public: true, description: null, ...over,
  });

  beforeAll(async () => {
    await truncateAll();
    const [lg] = await db.insert(S.leagues).values({ slug: 'draftl', name: 'Draft League', abbreviation: 'DL', timezone: 'UTC' }).returning();
    const [s] = await db.insert(S.seasons).values({ leagueId: lg.id, name: '2026-27', isCurrent: true, startDate: '2026-10-01', endDate: '2027-03-31' }).returning();
    seasonId = s.id;
    const ts = await db.insert(S.teams).values(['Avon', 'Brant', 'Cobourg', 'Dundas'].map(city => ({
      leagueId: lg.id, slug: city.toLowerCase(), city, name: 'Club', abbr: city.slice(0, 3).toUpperCase(),
    }))).returning();
    for (const t of ts) team[t.city] = t.id;
    await db.insert(S.seasonTeams).values(ts.map(t => ({ seasonId, teamId: t.id, leagueId: lg.id })));
    // a finished season: Avon > Brant > Cobourg > Dundas
    const ids = ts.map(t => t.id);
    const results: [number, number, number, number][] = [[0, 1, 4, 1], [0, 2, 3, 2], [0, 3, 5, 0], [1, 2, 3, 1], [1, 3, 2, 1], [2, 3, 4, 3]];
    await db.insert(S.games).values(results.map(([h, a, hs, as], i) => ({
      leagueId: lg.id, seasonId, date: `2026-12-0${i + 1}`, homeTeamId: ids[h], awayTeamId: ids[a], status: 'final', homeScore: hs, awayScore: as, finalType: 'REG',
    })));
    const [list] = await db.insert(S.playerLists).values({ leagueId: lg.id, name: 'Protected list', slug: 'protected', kind: 'protected', exclusive: true }).returning();
    listId = list.id;
    const [sam] = await db.insert(S.players).values({ leagueId: lg.id, firstName: 'Sam', lastName: 'Reid', searchName: 'sam reid', position: 'C', birthdate: '2010-03-04' }).returning();
    samId = sam.id;
    const [ua] = await db.insert(S.users).values({ email: 'office@example.com', name: 'League Office' }).returning();
    const [um] = await db.insert(S.users).values({ email: 'coach@example.com', name: 'Cobourg Coach' }).returning();
    const league = (await getLeagueById(lg.id))!;
    const viewer = (u: typeof ua) => ({ id: u.id, email: u.email, name: u.name, platformRole: null, emailVerified: true, twoStepOn: false, memberships: [], impersonatorId: null });
    admin = { league, base: '/office/draftl', isAdmin: true, isScorekeeper: true, isEditor: true, teamIds: [], role: 'admin', roleName: 'League admin', viewer: viewer(ua) };
    manager = {
      league, base: '/office/draftl', isAdmin: false, isScorekeeper: false, isEditor: false, teamIds: [team.Cobourg], role: 'team', roleName: 'Team manager', viewer: viewer(um),
    };
    invalidateLeague(lg.id);
  });

  it('creates a draft whose order follows the standings, last place first', async () => {
    const r = await office.createDraft(admin, input());
    expect(r.error).toBeUndefined();
    draftId = r.id!;
    const d = await draft();
    expect(d).toMatchObject({ slug: 'bantam-draft-2026', status: 'setup', rounds: 2, orderType: 'snake' });
    const order = await db.select().from(S.draftOrder).where(eq(S.draftOrder.draftId, draftId)).orderBy(asc(S.draftOrder.position));
    expect(order.map(o => o.teamId)).toEqual([team.Dundas, team.Cobourg, team.Brant, team.Avon]);
    expect(await office.createDraft(admin, input())).toMatchObject({ field: 'slug' });
    expect(await office.createDraft(manager, input({ slug: 'other' }))).toMatchObject({ error: expect.stringMatching(/league office/) });
    expect(await read.hasPublicDraft(admin.league.id)).toBe(true);
    expect((await read.findDraft(admin.league.id, 'bantam-draft-2026'))?.id).toBe(draftId);
    expect((await read.findDraft(admin.league.id, String(draftId)))?.id).toBe(draftId);
  });

  it('fills the pool from a sheet, links a player profile and skips people already in it', async () => {
    const sheet = readProspectSheet('Rank,First name,Last name,Pos,DOB,Current team\n1,Sam,Reid,C,2010-03-04,Kingston\n2,Alex,Moreau,D,,Ottawa\n3,Jo,Park,G,,');
    if ('error' in sheet) throw new Error(sheet.error);
    const r = await office.importProspects(admin, draftId, sheet.rows.map(x => x.prospect!));
    expect(r.ok).toBe('Imported 3 prospects. 1 prospect matched a player profile.');
    const again = await office.importProspects(admin, draftId, sheet.rows.slice(0, 2).map(x => x.prospect!));
    expect(again.ok).toMatch(/already in the pool \(2\)/);
    const pool = await read.prospectPool(draftId);
    expect(pool.map(p => [p.lastName, p.rank, p.playerId])).toEqual([['Reid', 1, samId], ['Moreau', 2, null], ['Park', 3, null]]);
    const add = await office.addProspect(admin, draftId, { firstName: 'Kim', lastName: 'Lee', position: 'F', shoots: null, birthdate: null, hometown: null, currentTeam: null, height: null, weight: null, rank: null, notes: null });
    expect(add.ok).toMatch(/added to the pool/);
    expect((await office.addProspect(admin, draftId, { ...pool[0], playerId: samId })).error).toMatch(/already in the pool/);
    const park = pool.find(p => p.lastName === 'Park')!;
    expect((await office.removeProspect(admin, draftId, park.id)).ok).toMatch(/removed/);
  });

  it('makes the picks; a pick given to another team keeps its owner when the order changes', async () => {
    expect((await office.createPicks(admin, draftId)).ok).toBe('8 picks are ready.');
    let ks = await picks();
    // snake: round 2 is Avon, Brant, Cobourg, Dundas
    expect(ks.map(k => k.teamId)).toEqual([team.Dundas, team.Cobourg, team.Brant, team.Avon, team.Avon, team.Brant, team.Cobourg, team.Dundas]);
    const dundas2 = ks[7];
    expect((await office.reassignPick(admin, draftId, dundas2.id, team.Brant)).ok).toMatch(/Pick 8 now belongs to Brant Club/);
    expect((await office.saveOrder(admin, draftId, 'lottery', { seed: 7 })).ok).toMatch(/lottery is done/);
    expect((await office.saveOrder(admin, draftId, 'standings')).ok).toMatch(/follows the standings/);
    ks = await picks();
    const moved = ks.find(k => k.id === dundas2.id)!;
    expect(moved).toMatchObject({ overall: 8, teamId: team.Brant, originalTeamId: team.Dundas });
    // a traded pick (an approved trade) can't be dropped
    const [t] = await db.insert(S.trades).values({ leagueId: admin.league.id, status: 'approved' }).returning();
    await db.insert(S.tradeItems).values({ tradeId: t.id, fromTeamId: team.Dundas, toTeamId: team.Brant, kind: 'pick', pickId: dundas2.id, description: 'Round 2' });
    expect((await office.saveOrder(admin, draftId, 'manual', { teamIds: [team.Avon, team.Brant, team.Cobourg] })).error).toMatch(/part of a trade/);
    expect((await office.deleteDraft(admin, draftId)).error).toMatch(/were traded/);
    expect((await office.saveOrder(manager, draftId, 'standings')).error).toMatch(/league office/);
    const board = await read.draftBoard(await draft());
    expect(board.byTeam.find(b => b.team.id === team.Brant)!.picks.map(k => [k.overall, k.from?.city ?? null])).toEqual([[3, null], [6, null], [8, 'Dundas']]);
  });

  it('runs the draft: the league’s pick, the manager’s pick on their turn, a skip, undos', async () => {
    expect((await office.makePick(admin, draftId, { pickId: null, name: 'Early Bird' })).error).toMatch(/hasn’t started/);
    expect((await office.startDraft(manager, draftId)).error).toMatch(/league office/);
    expect((await office.startDraft(admin, draftId)).ok).toBe('The draft is live.');
    let board = await read.draftBoard(await draft());
    expect(board.current?.teamId).toBe(team.Dundas);
    expect(board.secondsLeft).toBeGreaterThan(55);
    const pool = await read.prospectPool(draftId);
    const sam = pool.find(p => p.lastName === 'Reid')!;
    const alex = pool.find(p => p.lastName === 'Moreau')!;

    // Cobourg's manager can't pick for Dundas
    expect((await office.makePick(manager, draftId, { pickId: board.current!.id, prospectId: alex.id })).error).toMatch(/not your turn: the Dundas Club are on the clock/);
    // the league makes Dundas's pick: Sam has a profile, so none is made
    expect((await office.makePick(admin, draftId, { pickId: board.current!.id, prospectId: sam.id })).ok).toBe('Pick is in: Sam Reid.');
    const players1 = await db.select().from(S.players).where(eq(S.players.leagueId, admin.league.id));
    expect(players1).toHaveLength(1);
    // an old form for the pick just made
    expect((await office.makePick(admin, draftId, { pickId: board.current!.id, prospectId: alex.id })).error).toMatch(/no longer on the clock/);

    // Cobourg is on the clock: the manager picks Alex, who gets a profile and goes on the list
    board = await read.draftBoard(await draft());
    expect(board.current?.teamId).toBe(team.Cobourg);
    expect((await office.makePick(manager, draftId, { pickId: board.current!.id, prospectId: alex.id })).ok).toBe('Pick is in: Alex Moreau.');
    const alexNow = (await read.prospectPool(draftId)).find(p => p.id === alex.id)!;
    expect(alexNow.playerId).toBeTruthy();
    expect(alexNow.taken).toEqual({ overall: 2, teamId: team.Cobourg });
    let es = await entries();
    expect(es.map(e => [e.teamId, e.playerId, e.notes])).toEqual([
      [team.Dundas, samId, 'Bantam Draft 2026: round 1, pick 1 overall'],
      [team.Cobourg, alexNow.playerId, 'Bantam Draft 2026: round 1, pick 2 overall'],
    ]);
    expect(es[0].currentTeam).toBe('Kingston');

    // Brant: the same player twice is refused, then the pick is skipped
    expect((await office.makePick(admin, draftId, { pickId: null, name: 'sam reid' })).error).toBe('Sam Reid was already drafted (pick 1).');
    expect((await office.makePick(manager, draftId, { pickId: null, name: 'Kim Lee' })).error).toMatch(/not your turn/);
    expect((await office.skipPick(manager, draftId, null)).error).toMatch(/league office/);
    expect((await office.skipPick(admin, draftId, null)).ok).toMatch(/skipped/);
    board = await read.draftBoard(await draft());
    expect(board.current?.teamId).toBe(team.Avon);
    expect(board.totals).toEqual({ picks: 8, made: 2, passed: 1, left: 5 });

    // undo the skip, then Alex's pick: off the list, the profile stays
    expect((await office.undoPick(admin, draftId)).ok).toBe('Pick 3 is back on the clock.');
    expect((await office.undoPick(admin, draftId)).ok).toBe('Pick 2 was undone: Alex Moreau is back in the pool.');
    es = await entries();
    expect(es.map(e => e.teamId)).toEqual([team.Dundas]);
    expect(await db.select().from(S.players).where(eq(S.players.leagueId, admin.league.id))).toHaveLength(2);
    board = await read.draftBoard(await draft());
    expect(board.current?.overall).toBe(2);

    // a typed name for Cobourg, by its manager; a name in the pool takes that prospect
    expect((await office.makePick(manager, draftId, { pickId: board.current!.id, name: 'Kim Lee' })).ok).toBe('Pick is in: Kim Lee.');
    const kim = (await read.prospectPool(draftId)).find(p => p.lastName === 'Lee')!;
    expect(kim.taken?.overall).toBe(2);
  });

  it('pauses (the league can still pick, a team can’t), finishes, and reopens after an undo', async () => {
    expect((await office.pauseDraft(admin, draftId)).ok).toMatch(/paused/);
    let d = await draft();
    expect(d.status).toBe('paused');
    expect(d.pausedRemaining).toBeGreaterThan(50);
    expect((await office.deleteDraft(admin, draftId)).error).toMatch(/were traded/);
    // Brant's pick, made by the league while paused, of a player typed in
    expect((await office.makePick(admin, draftId, { pickId: null, name: 'Moreau, Alex' })).ok).toBe('Pick is in: Alex Moreau.');
    const board = await read.draftBoard(await draft());
    expect(board.current?.teamId).toBe(team.Avon);
    expect((await office.restartClock(admin, draftId)).ok).toBe('Clock restarted.');
    expect((await office.startDraft(admin, draftId)).ok).toBe('The draft is back on.');
    expect((await office.finishDraft(admin, draftId)).ok).toBe('Draft marked complete.');
    expect((await office.makePick(admin, draftId, { pickId: null, name: 'Late Comer' })).error).toMatch(/complete/);
    expect((await office.undoPick(admin, draftId)).ok).toMatch(/Pick 3 was undone.*paused/);
    d = await draft();
    expect(d.status).toBe('paused');
    expect((await office.startDraft(admin, draftId)).ok).toBe('The draft is back on.');
    expect((await office.deleteDraft(admin, draftId)).error).toMatch(/Pause or finish/);
  });

  it('runs to the last pick and records who made each change', async () => {
    const pool = await read.prospectPool(draftId);
    const alex = pool.find(p => p.lastName === 'Moreau')!;
    const r = await office.makePick(admin, draftId, { pickId: null, prospectId: alex.id });
    expect(r.ok).toBe('Pick is in: Alex Moreau.');
    for (let i = 0; i < 4; i++) expect((await office.skipPick(admin, draftId, null)).ok).toMatch(/skipped/);
    const last = await office.skipPick(admin, draftId, null);
    expect(last.ok).toMatch(/last pick: the draft is complete/);
    expect((await draft()).status).toBe('complete');
    const audit = await db.select().from(S.auditLog).where(and(eq(S.auditLog.tableName, 'draft_picks'), eq(S.auditLog.actorName, 'Cobourg Coach')));
    expect(audit.length).toBeGreaterThan(0);
    expect(audit[0].via).toBe(`office: drafts/${draftId}`);
    const summaries = await read.leagueDrafts(admin.league.id, { publicOnly: true });
    expect(summaries.map(s => [s.id, s.picks, s.made])).toEqual([[draftId, 8, 3]]);
  });
  it('answers in the public API, without birth dates, and only for public drafts', async () => {
    const ctx = <P,>(p: P) => ({ params: Promise.resolve(p) });
    const req = (path: string) => new Request(`http://localhost/api/v2/leagues/draftl${path}`);
    const { GET: list } = await import('@/app/api/v2/leagues/[slug]/drafts/route');
    const { GET: one } = await import('@/app/api/v2/leagues/[slug]/drafts/[draft]/route');
    const { GET: status } = await import('@/app/api/v2/leagues/[slug]/drafts/[draft]/status/route');
    const all = await (await list(req('/drafts'), ctx({ slug: 'draftl' }))).json();
    expect(all.drafts).toEqual([expect.objectContaining({ id: draftId, slug: 'bantam-draft-2026', status: 'complete', picks: 8, made: 3 })]);
    const res = await one(req('/drafts/bantam-draft-2026'), ctx({ slug: 'draftl', draft: 'bantam-draft-2026' }));
    const body = await res.json();
    expect(res.headers.get('cache-control')).toMatch(/max-age=300/);
    expect(body.picks).toHaveLength(8);
    expect(body.picks[0]).toMatchObject({ overall: 1, team: { slug: 'dundas' }, player: { id: samId, name: 'Sam Reid', currentTeam: 'Kingston' }, passed: false });
    expect(body.picks[7]).toMatchObject({ overall: 8, team: { slug: 'brant' }, fromTeam: { slug: 'dundas' }, player: null, passed: true });
    expect(body.onTheClock).toBeNull();
    expect(JSON.stringify(body)).not.toContain('2010-03-04');
    const st = await (await status(req(`/drafts/${draftId}/status`), ctx({ slug: 'draftl', draft: String(draftId) }))).json();
    expect(st).toMatchObject({ id: draftId, status: 'complete', onTheClock: null, picks: 8, made: 3, passed: 5 });
    await db.update(S.drafts).set({ public: false }).where(eq(S.drafts.id, draftId));
    expect((await one(req('/drafts/bantam-draft-2026'), ctx({ slug: 'draftl', draft: 'bantam-draft-2026' }))).status).toBe(404);
    invalidateLeague(admin.league.id);
    expect(await read.hasPublicDraft(admin.league.id)).toBe(false);
  });
});
