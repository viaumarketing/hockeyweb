// Lineups the teams send from the league office, against the test database: the league's admins
// turn them on and set the lock; a team manager sends their own team's lineup (and sends it again,
// which replaces it, in the change history), never another team's; a lineup that doesn't hold up,
// or goes over the limits of a league that blocks, is refused; it locks before the start, once the
// game is under way and once the scorekeeper used it; the list shows the next two weeks.
import { and, eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { dbAvailable, truncateAll } from '../../helpers/db';

const office = vi.hoisted(() => ({ current: null as unknown }));
// audited() reads the request's address; redirect() and forbidden() end a server action: there is none in a test
vi.mock('next/headers', () => ({ headers: async () => new Headers(), cookies: async () => ({ get: () => undefined }) }));
vi.mock('next/cache', async orig => ({ ...(await orig<typeof import('next/cache')>()), refresh: () => {} }));
vi.mock('next/navigation', async orig => ({
  ...(await orig<typeof import('next/navigation')>()),
  redirect: (url: string) => {
    throw new Error(`redirect ${url}`);
  },
  forbidden: () => {
    throw new Error('forbidden');
  },
}));
vi.mock('@/lib/people/context', async orig => ({ ...(await orig<typeof import('@/lib/people/context')>()), teamsOffice: async () => office.current }));

const ok = await dbAvailable();

describe.skipIf(!ok)('lineups from the league office', async () => {
  const { db } = await import('@/db');
  const S = await import('@/db/schema');
  const { invalidateLeague } = await import('@/lib/cache');
  const { addDays, todayIn, zonedToUtc } = await import('@/lib/dates');
  const { getLeagueById } = await import('@/lib/leagues');
  const L = await import('@/lib/people/lineups');
  const A = await import('@/app/office/[league]/lineups/actions');
  type Viewer = import('@/lib/auth/permissions').Viewer;

  const TZ = 'America/Toronto';
  let leagueId = 0;
  let home = 0;
  let away = 0;
  let third = 0;
  const pid: Record<string, number> = {};
  const gid: Record<string, number> = {};
  const who: Record<string, Viewer> = {};
  const blank = { ok: false } as const;

  const viewer = (id: number, name: string, memberships: Viewer['memberships']): Viewer => ({
    id, email: `u${id}@example.com`, name, platformRole: null, emailVerified: true, twoStepOn: false, memberships, impersonatorId: null,
  });
  /** the office as this person sees it, with the league as it is now */
  const as = async (key: 'admin' | 'coachH' | 'coachA') => {
    invalidateLeague(leagueId);
    const v = who[key];
    const isAdmin = key === 'admin';
    office.current = { league: (await getLeagueById(leagueId))!, viewer: v, base: '/office/linl', isAdmin, teamIds: isAdmin ? [] : v.memberships.map(m => m.teamId) };
    return office.current as import('@/lib/people/context').TeamsOffice;
  };
  const form = (v: Record<string, string>) => {
    const fd = new FormData();
    for (const [k, x] of Object.entries(v)) fd.set(k, x);
    return fd;
  };
  const thrown = async (p: Promise<unknown>) => decodeURIComponent(String((await p.then(() => null, e => e as Error))?.message ?? '').replace(/\+/g, ' '));
  const lineup = (keys: string[], starter: string | null, extra: { letters?: Record<string, 'C' | 'A'>; numbers?: Record<string, string>; note?: string } = {}) => form({
    lineup: JSON.stringify({
      players: keys.map(k => ({ playerId: pid[k], number: extra.numbers?.[k] ?? null, letter: extra.letters?.[k] ?? null })),
      starterId: starter ? pid[starter] : null,
      note: extra.note ?? null,
    }),
  });
  const sent = async (gameId: number, teamId: number) =>
    (await db.select().from(S.lineupSubmissions).where(and(eq(S.lineupSubmissions.gameId, gameId), eq(S.lineupSubmissions.teamId, teamId))));
  const settings = async () => (await db.select({ s: S.leagues.settings }).from(S.leagues).where(eq(S.leagues.id, leagueId)))[0].s;
  const hawks = ['h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'h7', 'hg1', 'hg2'];

  beforeAll(async () => {
    await truncateAll();
    const [lg] = await db.insert(S.leagues).values({
      slug: 'linl', name: 'Lineup League', abbreviation: 'LIN', timezone: TZ,
      settings: { periods: { count: 3, minutes: 20 }, roster: { maxDressedSkaters: 6, enforce: 'warn' } },
    }).returning();
    leagueId = lg.id;
    const [season] = await db.insert(S.seasons).values({ leagueId, name: '2026-27', isCurrent: true }).returning();
    const team = async (slug: string, city: string, name: string, abbr: string) =>
      (await db.insert(S.teams).values({ leagueId, slug, city, name, abbr }).returning())[0].id;
    home = await team('home', 'Hometown', 'Hawks', 'HOM');
    away = await team('away', 'Awayville', 'Owls', 'AWY');
    third = await team('third', 'Elsewhere', 'Elks', 'ELK');
    const add = async (key: string, teamId: number, number: string, position: string, status = 'active') => {
      const [p] = await db.insert(S.players).values({ leagueId, firstName: key, lastName: `Player${key}`, searchName: `${key} player${key}`.toLowerCase(), position }).returning();
      await db.insert(S.rosterEntries).values({ leagueId, seasonId: season.id, teamId, playerId: p.id, number, status, letter: key === 'h1' ? 'C' : null });
      pid[key] = p.id;
    };
    for (let i = 1; i <= 7; i++) await add(`h${i}`, home, String(i), 'F');
    await add('hg1', home, '30', 'G');
    await add('hg2', home, '31', 'G');
    await add('hOld', home, '99', 'F', 'released');
    for (let i = 1; i <= 6; i++) await add(`a${i}`, away, String(10 + i), 'F');
    await add('ag', away, '35', 'G');
    const today = todayIn(TZ);
    const game = async (key: string, date: string, time: string, h: number, a: number, startsAt = zonedToUtc(date, time, TZ)) => {
      gid[key] = (await db.insert(S.games).values({ leagueId, seasonId: season.id, date, time, startsAt, homeTeamId: h, awayTeamId: a }).returning())[0].id;
    };
    await game('soon', addDays(today, 3), '19:30', home, away);
    await game('later', addDays(today, 20), '19:30', home, away);
    await game('elks', addDays(today, 4), '19:00', third, away);
    // puck drop in ten minutes (its day: whatever today is in Toronto then)
    const inTen = new Date(Date.now() + 10 * 60_000);
    await game('now', todayIn(TZ, inTen), '23:59', away, home, inTen);
    const users = await db.insert(S.users).values([
      { email: 'admin@example.com', name: 'Ada Admin' },
      { email: 'coach@example.com', name: 'Cole Coach' },
      { email: 'owlcoach@example.com', name: 'Olive Owl' },
    ]).returning();
    who.admin = viewer(users[0].id, 'Ada Admin', [{ leagueId, role: 'admin', teamId: null }]);
    who.coachH = viewer(users[1].id, 'Cole Coach', [{ leagueId, role: 'team', teamId: home }]);
    who.coachA = viewer(users[2].id, 'Olive Owl', [{ leagueId, role: 'team', teamId: away }]);
    await db.insert(S.leagueMembers).values([
      { leagueId, userId: who.admin.id, role: 'admin' },
      { leagueId, userId: who.coachH.id, role: 'team', teamId: home },
      { leagueId, userId: who.coachA.id, role: 'team', teamId: away },
    ]);
  });

  it('takes no lineup while team lineups are off', async () => {
    await as('coachH');
    expect(await A.sendLineup('linl', gid.soon, home, blank, lineup(hawks, 'hg1'))).toEqual({
      ok: false, error: 'Team lineups are off. The league office turns them on under Lineups.',
    });
  });

  it('lets only the league’s admins turn team lineups on and set the lock', async () => {
    await as('coachH');
    expect(await thrown(A.saveLineupSettings('linl', blank, form({ teams: 'on', lockMinutes: '45' })))).toBe('forbidden');
    await as('admin');
    expect(await A.saveLineupSettings('linl', blank, form({ teams: 'on', lockMinutes: '2000' }))).toMatchObject({
      ok: false, error: 'Lineups lock between 0 and 1440 minutes before the start.', fieldErrors: { lockMinutes: expect.any(String) },
    });
    expect(await A.saveLineupSettings('linl', blank, form({ teams: 'on', lockMinutes: '45' }))).toEqual({
      ok: true, message: 'Saved. Team managers send their lineups here, until 45 minutes before the start of each game.',
    });
    const s = await settings();
    expect(s?.lineups).toEqual({ teams: true, lockMinutes: 45 });
    // the rest of the league's settings stay
    expect(s?.roster).toEqual({ maxDressedSkaters: 6, enforce: 'warn' });
    expect(await A.saveLineupSettings('linl', blank, form({ teams: 'on', lockMinutes: '45' }))).toEqual({ ok: true, message: 'Nothing changed.' });
  });

  it('sends a team’s lineup, and sends it again, replacing it, in the change history', async () => {
    await as('coachH');
    const first = await thrown(A.sendLineup('linl', gid.soon, home, blank, lineup(hawks, 'hg2', {
      letters: { h1: 'C', h2: 'A' }, numbers: { h1: '#91' }, note: 'Dark jerseys.',
    })));
    expect(first).toContain('redirect /office/linl/lineups?ok=Lineup sent. The scorekeeper sees it in the console.');
    // seven skaters where the league allows six: sent, with a warning
    expect(first).toContain('Over the league’s limits: 7 skaters dressed: the limit is 6.');
    let [row] = await sent(gid.soon, home);
    expect(row).toMatchObject({ leagueId, submittedBy: who.coachH.id, appliedAt: null, appliedBy: null, note: 'Dark jerseys.' });
    expect(row.players).toHaveLength(9);
    expect(row.players.find(p => p.playerId === pid.h1)).toEqual({ playerId: pid.h1, number: '91', starter: false, letter: 'C' });
    expect(row.players.filter(p => p.starter).map(p => p.playerId)).toEqual([pid.hg2]);

    const again = await thrown(A.sendLineup('linl', gid.soon, home, blank, lineup(['h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'hg1'], 'hg1')));
    expect(again).toContain('ok=Lineup sent again: it replaces the one sent before.');
    expect(again).not.toContain('Over the league’s limits');
    const rows = await sent(gid.soon, home);
    expect(rows).toHaveLength(1);
    [row] = rows;
    expect(row.players.map(p => p.playerId)).toEqual(['h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'hg1'].map(k => pid[k]));
    expect(row.note).toBeNull();
    const history = await db.select().from(S.auditLog).where(eq(S.auditLog.tableName, 'lineup_submissions')).orderBy(S.auditLog.id);
    expect(history.map(h => [h.op, h.userId, h.via])).toEqual([
      ['insert', who.coachH.id, 'office: lineups'], ['update', who.coachH.id, 'office: lineups'],
    ]);
  });

  it('keeps a team manager to their own team; the league’s admins send for any', async () => {
    await as('coachH');
    expect(await thrown(A.sendLineup('linl', gid.soon, away, blank, lineup(['a1'], null)))).toBe('forbidden');
    await as('coachA');
    expect(await thrown(A.sendLineup('linl', gid.soon, home, blank, lineup(hawks, 'hg1')))).toBe('forbidden');
    // a player from another team, sent by the right manager, isn't on the roster
    expect(await A.sendLineup('linl', gid.soon, away, blank, lineup(['a1', 'h1', 'ag'], 'ag'))).toEqual({
      ok: false, error: 'A player in this lineup is no longer on the team’s roster. Reload the page.',
    });
    await as('admin');
    expect(await A.sendLineup('linl', gid.elks, home, blank, lineup(hawks, 'hg1'))).toEqual({ ok: false, error: 'That team doesn’t play in this game.' });
    expect(await thrown(A.sendLineup('linl', gid.soon, away, blank, lineup(['a1', 'a2', 'a3', 'a4', 'a5', 'a6', 'ag'], 'ag')))).toContain('ok=Lineup sent.');
    expect((await sent(gid.soon, away))[0].submittedBy).toBe(who.admin.id);
  });

  it('refuses a lineup that doesn’t hold up, and one over the limits of a league that blocks', async () => {
    await as('coachH');
    expect(await A.sendLineup('linl', gid.soon, home, blank, lineup(['h1', 'hg1'], 'h1'))).toEqual({
      ok: false, error: 'The starting goalie has to be one of the goalies who dress.',
    });
    expect(await A.sendLineup('linl', gid.soon, home, blank, lineup(['h1', 'hOld', 'hg1'], 'hg1'))).toEqual({
      ok: false, error: 'hOld PlayerhOld is no longer on the team’s roster.',
    });
    expect(await A.sendLineup('linl', gid.soon, home, blank, form({ lineup: '{not json' }))).toEqual({
      ok: false, error: 'That lineup could not be read. Reload the page and try again.',
    });
    await db.update(S.leagues).set({ settings: { ...(await settings()), roster: { maxDressedSkaters: 6, enforce: 'block' } } }).where(eq(S.leagues.id, leagueId));
    await as('coachH');
    expect(await A.sendLineup('linl', gid.soon, home, blank, lineup(hawks, 'hg1'))).toEqual({
      ok: false, error: 'At most 6 skaters can dress for a game in this league: this lineup has 7.',
    });
    // nothing changed
    expect((await sent(gid.soon, home))[0].players).toHaveLength(7);
    await db.update(S.leagues).set({ settings: { ...(await settings()), roster: { maxDressedSkaters: 6, enforce: 'warn' } } }).where(eq(S.leagues.id, leagueId));
  });

  it('lists the next two weeks’ games for the team, with its lineup, and opens the form', async () => {
    const o = await as('coachH');
    const list = await L.lineupGames(o.league, [home]);
    expect(list.map(g => g.id).sort()).toEqual([gid.soon, gid.now].sort());
    const soon = list.find(g => g.id === gid.soon)!;
    expect(soon.sides.map(s => s.team.id)).toEqual([home]);
    expect(soon.sides[0].sent).toMatchObject({ by: 'Cole Coach', appliedAt: null });
    expect(soon.sides[0].lock.locked).toBe(false);
    const now = list.find(g => g.id === gid.now)!;
    expect(now.sides[0].lock).toMatchObject({ locked: true, reason: 'Lineups lock 45 minutes before the game starts.' });
    // the league's admins see every team's games, both sides
    const all = await L.lineupGames(o.league, 'all');
    expect(all.find(g => g.id === gid.elks)?.sides.map(s => s.team.id)).toEqual([away, third]);
    expect(all.some(g => g.id === gid.later)).toBe(false);

    const f = (await L.lineupForm(o.league, gid.soon, home))!;
    expect(f.players.map(p => p.playerId)).not.toContain(pid.hOld);
    expect(f.players.find(p => p.playerId === pid.h1)?.letter).toBe('C');
    expect(f.start.players.map(p => p.playerId)).toEqual(['h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'hg1'].map(k => pid[k]));
    expect(f.start.starterId).toBe(pid.hg1);
    expect(f.limits.limits).toMatchObject({ maxDressedSkaters: 6, enforce: 'warn' });
    // the Owls haven't sent for the Elks game: the form starts from the usual lineup
    const g = (await L.lineupForm(o.league, gid.elks, away))!;
    expect(g.sent).toBeNull();
    expect(g.start.players).toHaveLength(7);
    expect(g.start.starterId).toBe(pid.ag);
    expect(await L.lineupForm(o.league, gid.elks, home)).toBeNull();
  });

  it('locks a lineup before the start, once the scorekeeper used it, and once the game is under way', async () => {
    await as('coachH');
    expect(await A.sendLineup('linl', gid.now, home, blank, lineup(hawks, 'hg1'))).toEqual({
      ok: false, error: 'Lineups lock 45 minutes before the game starts.',
    });
    await db.update(S.lineupSubmissions).set({ appliedAt: new Date(), appliedBy: who.admin.id })
      .where(and(eq(S.lineupSubmissions.gameId, gid.soon), eq(S.lineupSubmissions.teamId, home)));
    expect(await A.sendLineup('linl', gid.soon, home, blank, lineup(hawks, 'hg1'))).toEqual({
      ok: false, error: 'The scorekeeper has put this lineup on the game sheet. Ask the scorekeeper for any change.',
    });
    await db.update(S.games).set({ status: 'live' }).where(eq(S.games.id, gid.later));
    expect(await A.sendLineup('linl', gid.later, home, blank, lineup(hawks, 'hg1'))).toEqual({
      ok: false, error: 'This game has started: the scorekeeper changes the lineup now.',
    });
    // turned off: nothing more is taken
    await as('admin');
    expect((await A.saveLineupSettings('linl', blank, form({ lockMinutes: '45' }))).message).toBe('Saved. Teams don’t send lineups: the scorekeeper sets them at the console.');
    expect((await settings())?.lineups).toEqual({ teams: false, lockMinutes: 45 });
  });
});
