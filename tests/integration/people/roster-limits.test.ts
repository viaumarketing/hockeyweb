// Roster limits against the test database: the league office saves them on Rules & standings (blank
// is no limit), the roster page, the player form and a roster import warn about a change that goes
// over one or refuse it (as the league says), a trade only ever warns, a season already played
// doesn't answer to them, the dashboard lists the teams over a limit and the automatic suspensions
// to confirm, and the demo sets them up once.
import { and, eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { dbAvailable, truncateAll } from '../../helpers/db';

const signedIn = vi.hoisted(() => ({ o: null as unknown }));
const adminOnly = vi.hoisted(() => async () => {
  if (!(signedIn.o as { isAdmin: boolean }).isAdmin) throw new Error('forbidden');
  return signedIn.o;
});
// actorFor() and audited() read the request's address, redirect() ends a server action: there is none in a test
vi.mock('next/headers', () => ({ headers: async () => new Headers(), cookies: async () => ({ get: () => undefined }) }));
vi.mock('next/cache', async orig => ({ ...(await orig<typeof import('next/cache')>()), refresh: () => {} }));
vi.mock('next/navigation', async orig => ({
  ...(await orig<typeof import('next/navigation')>()),
  redirect: (url: string) => {
    throw new Error(`redirect ${url}`);
  },
}));
// signed in as the test's person: the league office or a team's manager
vi.mock('@/lib/office/context', async orig => ({
  ...(await orig<typeof import('@/lib/office/context')>()),
  office: async () => signedIn.o,
  officeAdmin: adminOnly,
}));
vi.mock('@/lib/people/context', async orig => ({
  ...(await orig<typeof import('@/lib/people/context')>()),
  adminOffice: adminOnly,
  teamsOffice: async () => signedIn.o,
}));

const ok = await dbAvailable();

describe.skipIf(!ok)('roster limits', async () => {
  const { db } = await import('@/db');
  const S = await import('@/db/schema');
  const { invalidateLeague } = await import('@/lib/cache');
  const { addDays, todayIn } = await import('@/lib/dates');
  const { createDefaultPenalties } = await import('@/lib/hockey/penalties');
  const { NO_LIMITS, resolveRosterLimits } = await import('@/lib/hockey/roster-rules');
  const { DEFAULT_SETTINGS } = await import('@/lib/hockey/settings');
  const { getCurrentSeason, getLeagueById } = await import('@/lib/leagues');
  const { attentionItems, officeAttention, officeBadges } = await import('@/lib/office/attention');
  const L = await import('@/lib/office/roster-limits');
  const { DEMO_ROSTER_LIMITS, seedDemoRules } = await import('@/server/demo/rules');
  const rules = await import('@/app/office/[league]/rules/actions');
  const rosterPage = await import('@/app/office/[league]/teams/[id]/roster/actions');
  const playerForm = await import('@/app/office/[league]/players/actions');
  const movement = await import('@/app/office/[league]/movement/actions');
  type Office = import('@/lib/office/context').Office;

  const TZ = 'America/Toronto';
  const today = todayIn(TZ);
  const SLUG = 'limits';
  const BASE = `/office/${SLUG}`;
  let leagueId = 0;
  let seasonId = 0;
  let pastId = 0;
  let hawks = 0;
  let owls = 0;
  const pid: Record<string, number> = {};
  const people: Record<'admin' | 'hawks' | 'owls', Omit<Office, 'league'>> = {} as never;
  const ADMIN = { isAdmin: true, isScorekeeper: false, teamIds: [] as number[] };

  /** Signed in as this person, with the league as it is now (its limits included). */
  async function as(who: 'admin' | 'hawks' | 'owls'): Promise<Office> {
    invalidateLeague(leagueId);
    const o = { ...people[who], league: (await getLeagueById(leagueId))! };
    signedIn.o = o;
    return o;
  }
  const form = (v: Record<string, string | string[]>) => {
    const fd = new FormData();
    for (const [k, x] of Object.entries(v)) for (const y of Array.isArray(x) ? x : [x]) fd.append(k, y);
    return fd;
  };
  /** Where a server action sent the browser, and its message. */
  async function flash(p: Promise<unknown>) {
    const e = await p.then(() => null, (x: unknown) => x);
    const m = /^redirect (.+)$/s.exec(e instanceof Error ? e.message : '');
    if (!m) throw e ?? new Error('The action didn’t redirect.');
    const url = new URL(m[1], 'http://test');
    return { path: url.pathname, hash: url.hash, ok: url.searchParams.get('ok'), err: url.searchParams.get('err') };
  }
  const entry = async (playerId: number, season = seasonId) => (await db.select().from(S.rosterEntries)
    .where(and(eq(S.rosterEntries.seasonId, season), eq(S.rosterEntries.playerId, playerId))))[0];
  const player = async (first: string, last: string) => (await db.select().from(S.players)
    .where(and(eq(S.players.leagueId, leagueId), eq(S.players.firstName, first), eq(S.players.lastName, last))))[0];
  /** The Hawks' roster table as it is, with these changes. */
  async function table(change: Record<string, string> = {}) {
    const rows = await db.select().from(S.rosterEntries).where(and(eq(S.rosterEntries.seasonId, seasonId), eq(S.rosterEntries.teamId, hawks)));
    const v: Record<string, string | string[]> = { row: rows.map(r => String(r.id)) };
    for (const r of rows) {
      v[`number_${r.id}`] = r.number ?? '';
      v[`status_${r.id}`] = r.status;
      v[`letter_${r.id}`] = r.letter ?? '';
    }
    return form({ ...v, ...change });
  }

  const D = DEFAULT_SETTINGS;
  const LIMITS = { maxPlayers: '6', maxGoalies: '1', maxOverage: '1', overageAge: '20', maxImports: '1', maxDressedSkaters: '18', maxDressedGoalies: '2' };
  const rulesForm = (roster: Record<string, string>) => form({
    win: String(D.points.win), otl: String(D.points.otl), sol: String(D.points.sol), tie: String(D.points.tie),
    periodCount: String(D.periods.count), periodMinutes: String(D.periods.minutes), otMinutes: String(D.periods.otMinutes),
    playoffOtMinutes: String(D.periods.playoffOtMinutes), shootout: 'on', clinch: 'on', tiebreakers: D.tiebreakers,
    reviewMinutes: String(D.reviewMinutes), apGameLimit: '', recapMode: 'draft', recapWriter: 'template', defaultGameTime: D.defaultGameTime,
    maxPlayers: '', maxGoalies: '', maxOverage: '', overageAge: '', maxImports: '', maxDressedSkaters: '', maxDressedGoalies: '', rosterEnforce: 'warn',
    ...roster,
  });
  async function enforce(how: 'warn' | 'block') {
    await as('admin');
    expect(await rules.saveRules(SLUG, {}, rulesForm({ ...LIMITS, rosterEnforce: how }))).toMatchObject({ ok: true });
  }
  const settings = async () => (await db.select({ s: S.leagues.settings }).from(S.leagues).where(eq(S.leagues.id, leagueId)))[0].s;

  beforeAll(async () => {
    await truncateAll();
    const [lg] = await db.insert(S.leagues).values({ slug: SLUG, name: 'Limits League', abbreviation: 'LL', timezone: TZ }).returning();
    leagueId = lg.id;
    const [cur] = await db.insert(S.seasons).values({ leagueId, name: '2026-27', startDate: addDays(today, -60), isCurrent: true }).returning();
    const [past] = await db.insert(S.seasons).values({ leagueId, name: '2025-26', startDate: '2025-10-01', endDate: '2026-03-31', isCurrent: false }).returning();
    seasonId = cur.id;
    pastId = past.id;
    const [hm] = await db.insert(S.teams).values({ leagueId, slug: 'hawks', city: 'Hometown', name: 'Hawks', abbr: 'HAW' }).returning();
    const [ow] = await db.insert(S.teams).values({ leagueId, slug: 'owls', city: 'Awayville', name: 'Owls', abbr: 'OWL' }).returning();
    hawks = hm.id;
    owls = ow.id;
    // [key, first, last, position, birth date, team, status]
    const list: [string, string, string, string, string, number | null, string][] = [
      ['h1', 'Alex', 'Roy', 'C', '2008-03-01', hawks, 'active'],
      ['h2', 'Sam', 'Lee', 'D', '2007-05-02', hawks, 'active'],
      ['h3', 'Pat', 'Moore', 'G', '2008-01-03', hawks, 'active'],
      ['h4', 'Chris', 'Oldham', 'D', '2005-02-04', hawks, 'active'],
      ['h5', 'Lee', 'Bench', 'LW', '2008-06-05', hawks, 'inactive'],
      ['o1', 'Kim', 'Park', 'C', '2008-07-06', owls, 'active'],
      ['o2', 'Jo', 'Net', 'G', '2007-08-07', owls, 'active'],
      ['f1', 'Gil', 'Keeper', 'G', '2008-09-08', null, ''],
      ['f2', 'Ola', 'Elder', 'RW', '2004-10-09', null, ''],
      ['f4', 'Tom', 'Young', 'C', '2009-11-10', null, ''],
    ];
    for (const [k, firstName, lastName, position, birthdate, teamId, status] of list) {
      const [p] = await db.insert(S.players).values({ leagueId, firstName, lastName, searchName: `${firstName} ${lastName}`.toLowerCase(), position, birthdate }).returning();
      pid[k] = p.id;
      if (teamId) await db.insert(S.rosterEntries).values({ leagueId, seasonId, teamId, playerId: p.id, status, number: String(10 + Object.keys(pid).length) });
    }
    const users = await db.insert(S.users).values([
      { email: 'office@example.com', name: 'Ada Office', emailVerifiedAt: new Date() },
      { email: 'hawks-gm@example.com', name: 'Hawks GM', emailVerifiedAt: new Date() },
      { email: 'owls-gm@example.com', name: 'Owls GM', emailVerifiedAt: new Date() },
    ]).returning();
    await db.insert(S.leagueMembers).values([
      { leagueId, userId: users[0].id, role: 'admin' },
      { leagueId, userId: users[1].id, role: 'team', teamId: hawks },
      { leagueId, userId: users[2].id, role: 'team', teamId: owls },
    ]);
    const viewer = (u: (typeof users)[number]) => ({ id: u.id, email: u.email, name: u.name, platformRole: null, emailVerified: true, twoStepOn: false, memberships: [], impersonatorId: null });
    people.admin = { viewer: viewer(users[0]), base: BASE, isAdmin: true, isScorekeeper: true, isEditor: true, teamIds: [], role: 'admin', roleName: 'League admin' };
    people.hawks = { viewer: viewer(users[1]), base: BASE, isAdmin: false, isScorekeeper: false, isEditor: false, teamIds: [hawks], role: 'team', roleName: 'Team manager' };
    people.owls = { viewer: viewer(users[2]), base: BASE, isAdmin: false, isScorekeeper: false, isEditor: false, teamIds: [owls], role: 'team', roleName: 'Team manager' };
  });

  it('saves the limits on Rules & standings, blank for no limit, in the change history', async () => {
    await as('admin');
    // an overage limit needs the age it counts from
    const noAge = await rules.saveRules(SLUG, {}, rulesForm({ maxOverage: '3' }));
    expect(noAge).toMatchObject({ ok: false, fieldErrors: { overageAge: expect.stringMatching(/Enter the overage age too/) } });
    expect((await rules.saveRules(SLUG, {}, rulesForm({ maxGoalies: '0' }))).fieldErrors).toEqual({ maxGoalies: 'Goalies on a roster: at least 1' });
    expect(await settings()).toEqual({});

    const saved = await rules.saveRules(SLUG, {}, rulesForm(LIMITS));
    expect(saved).toEqual({ ok: true, message: 'Saved the roster limits. Roster pages and the dashboard check them now.' });
    // only the limits set; warning is the usual, so it isn't stored
    expect((await settings())?.roster).toEqual({ maxPlayers: 6, maxGoalies: 1, maxOverage: 1, overageAge: 20, maxImports: 1, maxDressedSkaters: 18, maxDressedGoalies: 2 });
    expect((await as('admin')).league.rules.roster).toEqual({
      maxPlayers: 6, maxGoalies: 1, maxOverage: 1, overageAge: 20, maxImports: 1, maxDressedSkaters: 18, maxDressedGoalies: 2, enforce: 'warn',
    });
    expect(await rules.saveRules(SLUG, {}, rulesForm(LIMITS))).toEqual({ ok: true, message: 'Nothing changed: the rules are as they were.' });

    const [log] = await db.select().from(S.auditLog).where(and(eq(S.auditLog.leagueId, leagueId), eq(S.auditLog.tableName, 'leagues')));
    expect(log).toMatchObject({ op: 'update', via: 'office: rules', userId: people.admin.viewer.id });
    expect((log.newData as { settings: { roster: unknown } }).settings.roster).toMatchObject({ maxPlayers: 6, overageAge: 20 });
  });

  it('warns when a player added to a roster puts it over a limit', async () => {
    await as('admin');
    const goalie = await flash(rosterPage.addPlayerToRoster(SLUG, hawks, seasonId, form({ playerId: String(pid.f1), number: '31', status: 'active' })));
    expect(goalie).toMatchObject({ path: `${BASE}/teams/${hawks}/roster`, err: null, ok: 'Gil Keeper added to the roster. Over a roster limit now: 2 goalies on the roster: the limit is 1.' });
    expect(await entry(pid.f1)).toMatchObject({ teamId: hawks, status: 'active' });
    // an affiliate (AP) player doesn't count
    expect((await flash(rosterPage.addPlayerToRoster(SLUG, hawks, seasonId, form({ playerId: String(pid.f4), status: 'ap' })))).ok).toBe('Tom Young added to the roster.');
    const season = (await getCurrentSeason(leagueId))!;
    const over = await L.problemsByTeam((await as('admin')).league, season);
    expect([...over.keys()]).toEqual([hawks]);
    expect(over.get(hawks)!.map(p => p.message)).toEqual(['2 goalies on the roster: the limit is 1']);
  });

  it('refuses a change that goes over, with the reason, when the league doesn’t allow it', async () => {
    await enforce('block');
    await as('admin');
    const refused = await flash(rosterPage.addPlayerToRoster(SLUG, hawks, seasonId, form({ playerId: String(pid.f2), status: 'active' })));
    expect(refused).toMatchObject({ hash: '#add', ok: null });
    expect(refused.err).toBe('Adding this player would go over the league’s roster limits (2 overage players on the roster: the limit is 1). Take a player off the roster first, or change the limits in Rules & standings.');
    expect(await entry(pid.f2)).toBeUndefined();
    // a team manager is told to ask the league office
    await as('hawks');
    expect((await flash(rosterPage.addPlayerToRoster(SLUG, hawks, seasonId, form({ playerId: String(pid.f2), status: 'active' })))).err)
      .toMatch(/Take a player off the roster first, or ask the league office\.$/);
    // as an affiliate player he doesn't count
    expect((await flash(rosterPage.addPlayerToRoster(SLUG, hawks, seasonId, form({ playerId: String(pid.f2), status: 'ap' })))).ok).toBe('Ola Elder added to the roster.');

    // the roster table: making him count, or moving the goalie to a team with one already
    await as('admin');
    const f2 = await entry(pid.f2);
    const counted = await flash(rosterPage.saveRosterTable(SLUG, hawks, seasonId, await table({ [`status_${f2.id}`]: 'active' })));
    // the goalies were over already, and this doesn't make it worse: only the overage limit
    expect(counted.err).toBe('These changes would go over the league’s roster limits (2 overage players on the roster: the limit is 1). Take a player off the roster first, or change the limits in Rules & standings.');
    expect((await entry(pid.f2)).status).toBe('ap');
    const h3 = await entry(pid.h3);
    const moved = await flash(rosterPage.saveRosterTable(SLUG, hawks, seasonId, await table({ [`move_${h3.id}`]: String(owls) })));
    expect(moved.err).toMatch(/^Moving this player to the Awayville Owls would go over the league’s roster limits \(2 goalies on the roster: the limit is 1\)\./);
    expect((await entry(pid.h3)).teamId).toBe(hawks);
    expect((await flash(rosterPage.saveRosterTable(SLUG, hawks, seasonId, await table()))).ok).toBe('Nothing changed.');

    // a new player: an import fits once, the second goes over
    const fits = await flash(rosterPage.addNewPlayer(SLUG, hawks, seasonId, {}, form({ firstName: 'Nia', lastName: 'Fox', position: 'D', isImport: 'on', status: 'active' })));
    expect(fits.ok).toBe('Nia Fox added to the league and the roster.');
    expect(await player('Nia', 'Fox')).toMatchObject({ isImport: true });
    const tooMany = await rosterPage.addNewPlayer(SLUG, hawks, seasonId, {}, form({ firstName: 'Uma', lastName: 'Far', position: 'C', isImport: 'on', status: 'active' }));
    expect(tooMany).toMatchObject({ ok: false, values: { firstName: 'Uma' } });
    expect(tooMany.error).toBe('Adding this player would go over the league’s roster limits (7 players on the roster: the limit is 6; 2 import players on the roster: the limit is 1). Take a player off the roster first, or change the limits in Rules & standings.');
    expect(await player('Uma', 'Far')).toBeUndefined();

    // a spreadsheet: the preview says so, and the import is refused
    const csv = '#,First name,Last name,Position,Birthdate\n44,Ben,Tall,G,2008-01-01';
    const preview = await rosterPage.importRoster(SLUG, hawks, seasonId, {}, form({ csv, intent: 'preview' }));
    expect((preview.data as { limits?: string }).limits).toMatch(/^This import would go over the league’s roster limits \(7 players on the roster: the limit is 6; 3 goalies on the roster: the limit is 1\)/);
    const commit = await rosterPage.importRoster(SLUG, hawks, seasonId, {}, form({ csv, intent: 'commit' }));
    expect(commit.error).toMatch(/^This import would go over/);
    expect(await player('Ben', 'Tall')).toBeUndefined();
  });

  it('checks the player form: a roster add, the import box (league office only) and a status that counts again', async () => {
    await as('admin');
    const created = await flash(playerForm.createPlayer(SLUG, {}, form({
      firstName: 'Rae', lastName: 'Lind', position: 'C', isImport: 'on', teamId: String(hawks), seasonId: String(seasonId),
    })));
    const rae = await player('Rae', 'Lind');
    expect(rae).toMatchObject({ isImport: true });
    expect(created).toMatchObject({ path: `${BASE}/players/${rae.id}`, ok: null });
    expect(created.err).toBe('Rae Lind was added to the league, but not to the roster: adding them would go over the league’s roster limits (7 players on the roster: the limit is 6; 2 import players on the roster: the limit is 1). Take a player off the roster first, or change the limits in Rules & standings.');
    expect(await entry(rae.id)).toBeUndefined();

    // a team manager can't mark a player as an import
    const details = { firstName: 'Alex', lastName: 'Roy', position: 'C', birthdate: '2008-03-01', isImport: 'on' };
    await as('hawks');
    expect((await flash(playerForm.updatePlayer(SLUG, pid.h1, {}, form(details)))).ok).toBe('Player saved.');
    expect((await player('Alex', 'Roy')).isImport).toBe(false);
    // the league office can; it's a fact, so it is saved, with a warning
    await as('admin');
    expect((await flash(playerForm.updatePlayer(SLUG, pid.h1, {}, form(details)))).ok)
      .toBe('Player saved. The Hometown Hawks are over a roster limit now: 2 import players on the roster: the limit is 1.');
    expect((await player('Alex', 'Roy')).isImport).toBe(true);
    expect((await flash(playerForm.updatePlayer(SLUG, pid.h1, {}, form({ ...details, isImport: '' })))).ok).toBe('Player saved.');

    // his place on the team: back from inactive, he would be the 7th player
    const h5 = await entry(pid.h5);
    const back = form({ [`number_${h5.id}`]: h5.number ?? '', [`status_${h5.id}`]: 'active', [`letter_${h5.id}`]: '' });
    expect((await playerForm.savePlayerSeason(SLUG, pid.h5, seasonId, {}, back)).error)
      .toBe('This status would go over the league’s roster limits (7 players on the roster: the limit is 6). Take a player off the roster first, or change the limits in Rules & standings.');
    await as('hawks');
    expect((await playerForm.savePlayerSeason(SLUG, pid.h5, seasonId, {}, back)).error).toMatch(/or ask the league office\.$/);
    expect((await entry(pid.h5)).status).toBe('inactive');
  });

  it('lets the same changes through with a warning when the league only warns', async () => {
    await enforce('warn');
    await as('hawks');
    const h5 = await entry(pid.h5);
    const back = form({ [`number_${h5.id}`]: h5.number ?? '', [`status_${h5.id}`]: 'active', [`letter_${h5.id}`]: '' });
    expect((await flash(playerForm.savePlayerSeason(SLUG, pid.h5, seasonId, {}, back))).ok)
      .toBe('Saved. The Hometown Hawks are over a roster limit now: 7 players on the roster: the limit is 6.');
    expect((await entry(pid.h5)).status).toBe('active');

    await as('admin');
    const csv = '#,First name,Last name,Position,Birthdate\n44,Ben,Tall,G,2008-01-01';
    const preview = await rosterPage.importRoster(SLUG, hawks, seasonId, {}, form({ csv, intent: 'preview' }));
    expect((preview.data as { limits?: string }).limits)
      .toBe('Importing these rows puts the team over a roster limit: 8 players on the roster: the limit is 6; 3 goalies on the roster: the limit is 1.');
    expect((await flash(rosterPage.importRoster(SLUG, hawks, seasonId, {}, form({ csv, intent: 'commit' })))).ok)
      .toBe('Roster imported: 1 new player. Over a roster limit now: 8 players on the roster: the limit is 6; 3 goalies on the roster: the limit is 1.');
    const created = await flash(playerForm.createPlayer(SLUG, {}, form({ firstName: 'Wes', lastName: 'Grant', position: 'D', teamId: String(hawks), seasonId: String(seasonId) })));
    expect(created.ok).toBe('Wes Grant added. Over a roster limit now: 9 players on the roster: the limit is 6.');
    expect(await entry((await player('Wes', 'Grant')).id)).toMatchObject({ teamId: hawks, status: 'active' });
  });

  it('puts the teams over a limit and the automatic suspensions to confirm on the dashboard', async () => {
    const league = (await as('admin')).league;
    const season = await getCurrentSeason(leagueId);
    let a = await officeAttention(league, season);
    expect(a.overRosterLimits).toEqual([{
      teamId: hawks, name: 'Hometown Hawks', abbr: 'HAW', problems: ['9 players on the roster: the limit is 6', '3 goalies on the roster: the limit is 1'],
    }]);
    expect(attentionItems(a, ADMIN, BASE).find(i => i.key === 'roster-limits')).toEqual({
      key: 'roster-limits', tone: 'warning', count: 1, href: `${BASE}/teams/${hawks}/roster`, title: 'Teams over a roster limit',
      detail: 'HAW: 9 players on the roster: the limit is 6, 3 goalies on the roster: the limit is 1',
    });
    // a team manager: their own team only
    expect(attentionItems(a, { isAdmin: false, isScorekeeper: false, teamIds: [hawks] }, BASE).map(i => i.key)).toContain('roster-limits');
    expect(attentionItems(a, { isAdmin: false, isScorekeeper: false, teamIds: [owls] }, BASE).map(i => i.key)).not.toContain('roster-limits');
    expect(a.suspensionsToConfirm).toBe(0);

    await db.insert(S.suspensions).values({
      leagueId, seasonId, personType: 'player', playerId: pid.h2, personName: 'Sam Lee', teamId: hawks, infraction: 'Fighting', kind: 'games', games: 2,
      startDate: addDays(today, 1), status: 'pending', public: false, notes: 'Automatic: Fighting majors',
    });
    invalidateLeague(leagueId);
    a = await officeAttention(league, season);
    expect(a.suspensionsToConfirm).toBe(1);
    expect(officeBadges(a, ADMIN)).toMatchObject({ discipline: 1 });
    expect(attentionItems(a, ADMIN, BASE).find(i => i.key === 'auto-suspensions')).toMatchObject({
      count: 1, href: `${BASE}/discipline/suspensions`, title: 'Automatic suspensions to confirm',
    });
    // the league office's to decide, not the teams'
    expect(officeBadges(a, { isAdmin: false, isScorekeeper: false, teamIds: [hawks] })).not.toHaveProperty('discipline');
  });

  it('never stops a trade: it warns about the limits it breaks', async () => {
    await enforce('block');
    await as('admin');
    const traded = await flash(movement.createTrade(SLUG, {}, form({
      teams: `${hawks},${owls}`, [`give:${owls}:player:${pid.o2}`]: 'on', [`other:${hawks}`]: 'Future considerations', mode: 'approve', effectiveDate: today,
    })));
    expect(traded.path).toMatch(new RegExp(`^${BASE}/movement/trades/\\d+$`));
    expect(traded.ok).toBe('Trade approved: the players, picks and rights have moved. The Hometown Hawks are over a roster limit now: 10 players on the roster: the limit is 6; 4 goalies on the roster: the limit is 1.');
    const rows = await db.select().from(S.rosterEntries).where(and(eq(S.rosterEntries.seasonId, seasonId), eq(S.rosterEntries.playerId, pid.o2)));
    expect(rows.map(r => [r.teamId, r.status]).sort()).toEqual([[hawks, 'active'], [owls, 'traded']].sort());

    // the Owls find another goalie; undoing the trade gives them two
    await as('owls');
    expect((await flash(rosterPage.addNewPlayer(SLUG, owls, seasonId, {}, form({ firstName: 'Rio', lastName: 'Glove', position: 'G', status: 'active' })))).ok)
      .toBe('Rio Glove added to the league and the roster.');
    await as('admin');
    const tradeId = Number(traded.path.split('/').pop());
    expect((await flash(movement.undoTrade(SLUG, tradeId))).ok)
      .toBe('Undone: everyone is back where they were. The trade waits for the league again. The Awayville Owls are over a roster limit now: 2 goalies on the roster: the limit is 1.');
    const back = await db.select().from(S.rosterEntries).where(and(eq(S.rosterEntries.seasonId, seasonId), eq(S.rosterEntries.playerId, pid.o2)));
    expect(back.filter(r => r.status === 'active').map(r => r.teamId)).toEqual([owls]);
  });

  it('leaves a season already played alone, and checks one still to start', async () => {
    const o = await as('admin');
    for (const [k, name] of [['h3', 'Pat Moore'], ['f1', 'Gil Keeper']]) {
      expect((await flash(rosterPage.addPlayerToRoster(SLUG, hawks, pastId, form({ playerId: String(pid[k]), status: 'active' })))).ok).toBe(`${name} added to the roster.`);
    }
    const season = { id: 0, name: '2027-28', isCurrent: false };
    expect(L.limitsApply(o.league, { ...season, startDate: addDays(today, 200) })).toBe(true);
    expect(L.limitsApply(o.league, { ...season, startDate: '2025-10-01' })).toBe(false);
    expect(L.limitsApply({ ...o.league, rules: { roster: NO_LIMITS } }, { ...season, isCurrent: true, startDate: null })).toBe(false);
  });

  it('says the limits in words', () => {
    expect(L.limitsSummary(resolveRosterLimits(DEMO_ROSTER_LIMITS)))
      .toBe('25 players, 3 goalies, 3 overage players (20 and older), 2 import players on a roster; 20 skaters and 2 goalies dressed for a game');
    expect(L.limitsSummary(resolveRosterLimits({ maxDressedGoalies: 1 }))).toBe('1 goalie dressed for a game');
    expect(L.limitsSummary(NO_LIMITS)).toBe('');
  });

  it('takes the limits away when the boxes are left blank', async () => {
    await as('admin');
    expect(await rules.saveRules(SLUG, {}, rulesForm({}))).toEqual({ ok: true, message: 'Saved the roster limits. Teams have no roster limits now.' });
    expect(await settings()).not.toHaveProperty('roster');
    const league = (await as('admin')).league;
    expect(league.rules.roster).toEqual(NO_LIMITS);
    expect((await officeAttention(league, await getCurrentSeason(leagueId))).overRosterLimits).toEqual([]);
  });

  it('sets up the demo’s limits, import players and two rules, once', async () => {
    const [lg] = await db.insert(S.leagues).values({ slug: 'demo-junior', name: 'Demo Junior League', abbreviation: 'DJL', timezone: TZ }).returning();
    const demo = lg.id;
    await createDefaultPenalties(db, demo);
    const [season] = await db.insert(S.seasons).values({ leagueId: demo, name: '2026-27', startDate: '2026-09-15', isCurrent: true }).returning();
    const [a] = await db.insert(S.teams).values({ leagueId: demo, slug: 'aces', city: 'Alpha', name: 'Aces', abbr: 'ACE' }).returning();
    const [b] = await db.insert(S.teams).values({ leagueId: demo, slug: 'bears', city: 'Beta', name: 'Bears', abbr: 'BEA' }).returning();
    const ids: Record<string, number> = {};
    for (const [first, last, position, birthdate, teamId] of [
      ['Dale', 'Stone', 'D', '2003-01-01', a.id], ['Eli', 'Brook', 'C', '2004-05-05', a.id], ['Finn', 'Vale', 'LW', '2005-03-03', a.id],
      ['Gus', 'Reed', 'RW', '2006-07-07', a.id], ['Hal', 'Dune', 'D', '2006-08-08', a.id], ['Ian', 'Moss', 'G', '2008-02-02', a.id],
      ['Kai', 'West', 'G', '2008-06-06', b.id], ['Jay', 'Cole', 'C', '2008-04-04', b.id],
    ] as const) {
      const [p] = await db.insert(S.players).values({ leagueId: demo, firstName: first, lastName: last, searchName: `${first} ${last}`.toLowerCase(), position, birthdate }).returning();
      await db.insert(S.rosterEntries).values({ leagueId: demo, seasonId: season.id, teamId, playerId: p.id, status: 'active' });
      ids[first] = p.id;
    }
    expect(await seedDemoRules(demo)).toEqual({ limits: true, imports: 3, rules: 2, younger: 2 });
    const [row] = await db.select({ s: S.leagues.settings }).from(S.leagues).where(eq(S.leagues.id, demo));
    expect(row.s?.roster).toEqual(DEMO_ROSTER_LIMITS);
    const ps = await db.select().from(S.players).where(eq(S.players.leagueId, demo));
    const by = (first: string) => ps.find(p => p.id === ids[first])!;
    // two imports on the first team, one on the second, goalies left out
    expect(ps.filter(p => p.isImport).map(p => p.firstName).sort()).toEqual(['Dale', 'Eli', 'Jay']);
    // each team keeps its three oldest overage players: the others turn 19 in the season's first year
    expect(['Dale', 'Eli', 'Finn', 'Gus', 'Hal'].map(f => by(f).birthdate)).toEqual(['2003-01-01', '2004-05-05', '2005-03-03', '2007-07-07', '2007-08-08']);
    const classes = await db.select().from(S.penaltyClasses).where(eq(S.penaltyClasses.leagueId, demo));
    const cls = (name: string) => classes.find(c => c.name === name)!.id;
    const made = await db.select().from(S.suspensionRules).where(eq(S.suspensionRules.leagueId, demo));
    expect(made.sort((x, y) => x.sortOrder - y.sortOrder)).toMatchObject([
      { name: 'Fighting majors', penaltyClassId: cls('Major'), infraction: 'Fighting', count: 3, kind: 'games', games: 1, stepUp: 1, review: false, active: true },
      { name: 'Match penalties', penaltyClassId: cls('Match penalty'), infraction: null, count: 1, kind: 'indefinite', review: true, active: true },
    ]);
    // no suspension for games already played, and nobody over a limit
    expect(await db.select().from(S.suspensions).where(eq(S.suspensions.leagueId, demo))).toEqual([]);
    invalidateLeague(demo);
    expect((await L.problemsByTeam((await getLeagueById(demo))!, season)).size).toBe(0);

    // again: nothing more
    expect(await seedDemoRules(demo)).toEqual({ limits: false, imports: 0, rules: 0, younger: 0 });
    expect((await db.select().from(S.players).where(eq(S.players.leagueId, demo))).filter(p => p.isImport)).toHaveLength(3);
    expect(await db.select().from(S.suspensionRules).where(eq(S.suspensionRules.leagueId, demo))).toHaveLength(2);
  });
});
