// Fan ballots against the test database, through the server actions: the office (admins and editors
// only) creates a ballot for everyone eligible and a listed one, chooses the listed players, opens,
// closes and deletes ballots (in the change history); fans with a confirmed email pick the right
// number of players in each group, once or once a day, with attempts limited per account; once fans
// voted the groups can only be renamed; the office's results and spreadsheet.
import { and, eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { dbAvailable, truncateAll } from '../../helpers/db';

const who = vi.hoisted(() => ({ viewer: null as unknown }));
vi.mock('next/headers', () => ({ headers: async () => new Headers(), cookies: async () => ({ get: () => undefined, set: () => {}, delete: () => {} }) }));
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
// the signed-in person: the real office check (contentOffice) runs against their memberships
vi.mock('@/lib/auth/viewer', async orig => ({
  ...(await orig<typeof import('@/lib/auth/viewer')>()),
  getViewer: async () => who.viewer,
  requireViewer: async () => {
    if (!who.viewer) throw new Error('redirect /login');
    return who.viewer;
  },
}));

const ok = await dbAvailable();
const TZ = 'America/Toronto';

describe.skipIf(!ok)('fan ballots', async () => {
  const { db } = await import('@/db');
  const S = await import('@/db/schema');
  const { invalidateLeague } = await import('@/lib/cache');
  const { addDays, todayIn, zonedToUtc } = await import('@/lib/dates');
  const { getLeagueById } = await import('@/lib/leagues');
  const B = await import('@/lib/site/ballots');
  const Office = await import('@/app/office/[league]/voting/actions');
  const Fans = await import('@/app/[league]/vote/actions');
  const Csv = await import('@/app/office/[league]/voting/[id]/results.csv/route');

  const slug = 'ballotl';
  let leagueId = 0;
  let seasonId = 0;
  let west = 0;
  let otherId = 0;
  const pid: Record<string, number> = {};
  const uid: Record<string, number> = {};
  const today = todayIn(TZ);
  const viewer = (k: string, o: { verified?: boolean; role?: 'admin' | 'editor' | 'scorekeeper' } = {}) => ({
    id: uid[k], email: `${k}@example.com`, name: k, platformRole: null, emailVerified: o.verified ?? true, twoStepOn: false,
    memberships: o.role ? [{ leagueId, role: o.role, teamId: null }] : [], impersonatorId: null,
  });
  const admin = () => viewer('admin', { role: 'admin' });
  const league = async () => (await getLeagueById(leagueId))!;
  const thrown = async (p: Promise<unknown>) => decodeURIComponent(String((await p.then(() => null, e => e as Error))?.message ?? '').replace(/\+/g, ' '));
  const ballotBy = async (s: string) => (await B.ballotBySlug(leagueId, s))!;

  type G = { key: string; id?: string; label: string; picks: string; pos?: string[]; div?: number };
  const ALL_STARS: G[] = [
    { key: 'a', label: 'Forwards', picks: '3', pos: ['C', 'LW', 'RW', 'F'] },
    { key: 'b', label: 'Defence', picks: '2', pos: ['D'] },
    { key: 'c', label: 'Goalie', picks: '1', pos: ['G'] },
  ];
  function ballotForm(o: { title?: string; slug?: string; listed?: boolean; daily?: boolean; results?: string; status?: string; opens?: [string, string]; closes?: [string, string]; groups?: G[] } = {}) {
    const fd = new FormData();
    fd.set('title', o.title ?? 'All-star team');
    fd.set('slug', o.slug ?? 'all-stars');
    fd.set('intro', 'Pick your all-stars.');
    fd.set('seasonId', '');
    fd.set('listed', o.listed ? 'listed' : 'everyone');
    fd.set('daily', o.daily === false ? 'once' : 'daily');
    fd.set('results', o.results ?? 'live');
    fd.set('status', o.status ?? 'open');
    const [od, ot] = o.opens ?? [addDays(today, -1), '09:00'];
    const [cd, ct] = o.closes ?? [addDays(today, 7), ''];
    fd.set('opensDate', od);
    fd.set('opensTime', ot);
    fd.set('closesDate', cd);
    fd.set('closesTime', ct);
    const groups = o.groups ?? ALL_STARS;
    fd.set('groups', groups.map(g => g.key).join(','));
    for (const g of groups) {
      fd.set(`g_${g.key}_id`, g.id ?? '');
      fd.set(`g_${g.key}_label`, g.label);
      fd.set(`g_${g.key}_picks`, g.picks);
      fd.set(`g_${g.key}_div`, g.div ? String(g.div) : '');
      for (const p of g.pos ?? []) fd.set(`g_${g.key}_pos_${p}`, 'on');
    }
    return fd;
  }
  const picksForm = (picks: Record<string, string[]>) => {
    const fd = new FormData();
    for (const [g, list] of Object.entries(picks)) for (const k of list) fd.append(`pick_${g}`, String(pid[k] ?? k));
    return fd;
  };
  const cast = (ballotId: number, picks: Record<string, string[]>) => Fans.castBallot(slug, ballotId, { ok: false }, picksForm(picks));
  const ids = (fd: string[]) => {
    const f = new FormData();
    for (const k of fd) f.append('playerId', String(pid[k]));
    return f;
  };
  const GOOD = { forwards: ['ac1', 'bc', 'cf'], defence: ['ad1', 'bd'], goalie: ['ag'] };

  beforeAll(async () => {
    await truncateAll();
    const [lg] = await db.insert(S.leagues).values({ slug, name: 'Ballot League', abbreviation: 'BAL', timezone: TZ, settings: { periods: { count: 3, minutes: 20 } } }).returning();
    leagueId = lg.id;
    const [season] = await db.insert(S.seasons).values({ leagueId, name: '2026-27', isCurrent: true }).returning();
    seasonId = season.id;
    const [e, w] = await db.insert(S.divisions).values([{ leagueId, name: 'East', sortOrder: 1 }, { leagueId, name: 'West', sortOrder: 2 }]).returning();
    west = w.id;
    const team: Record<string, number> = {};
    for (const [k, city, div] of [['a', 'Alpha', e.id], ['b', 'Bravo', w.id], ['c', 'Charlie', w.id]] as const) {
      const [t] = await db.insert(S.teams).values({ leagueId, slug: city.toLowerCase(), city, name: 'Club', abbr: city.slice(0, 3).toUpperCase() }).returning();
      await db.insert(S.seasonTeams).values({ seasonId, teamId: t.id, leagueId, divisionId: div });
      team[k] = t.id;
    }
    const roster: [string, string, string?][] = [
      ['ac1', 'C'], ['ac2', 'C'], ['alw', 'LW'], ['ad1', 'D'], ['ad2', 'D'], ['ag', 'G'], ['arel', 'C', 'released'],
      ['bc', 'C'], ['brw', 'RW'], ['bd', 'D'], ['bg', 'G'],
      ['cf', 'F'], ['cd', 'D'], ['cg', 'G'],
    ];
    for (const [k, pos, status] of roster) {
      const [p] = await db.insert(S.players).values({ leagueId, firstName: k.toUpperCase(), lastName: `Player${k}`, searchName: `${k} player${k}`, position: pos }).returning();
      await db.insert(S.rosterEntries).values({ leagueId, seasonId, teamId: team[k[0]], playerId: p.id, number: String(Object.keys(pid).length + 2), status: status ?? 'active' });
      pid[k] = p.id;
    }
    const [other] = await db.insert(S.leagues).values({ slug: 'otherb', name: 'Other League', abbreviation: 'OTB', timezone: TZ }).returning();
    otherId = other.id;
    for (const k of ['admin', 'editor', 'scorer', 'fan1', 'fan2', 'fan3', 'unconfirmed', 'otheradmin']) {
      const [u] = await db.insert(S.users).values({ email: `${k}@example.com`, name: k, emailVerifiedAt: k === 'unconfirmed' ? null : new Date() }).returning();
      uid[k] = u.id;
    }
    await db.insert(S.leagueMembers).values([
      { leagueId, userId: uid.admin, role: 'admin' }, { leagueId, userId: uid.editor, role: 'editor' }, { leagueId, userId: uid.scorer, role: 'scorekeeper' },
      { leagueId: otherId, userId: uid.otheradmin, role: 'admin' },
    ]);
    invalidateLeague(leagueId);
  });

  it('lets only admins and editors manage ballots', async () => {
    who.viewer = viewer('scorer', { role: 'scorekeeper' });
    expect(await thrown(Office.createBallot(slug, { ok: false }, ballotForm()))).toBe('forbidden');
    who.viewer = viewer('fan1');
    expect(await thrown(Office.createBallot(slug, { ok: false }, ballotForm()))).toBe('forbidden');
    who.viewer = null;
    expect(await thrown(Office.createBallot(slug, { ok: false }, ballotForm()))).toBe('redirect /login');
    expect(await db.select().from(S.ballots)).toHaveLength(0);
  });

  it('checks the ballot form', async () => {
    who.viewer = viewer('editor', { role: 'editor' });
    expect(await Office.createBallot(slug, { ok: false }, ballotForm({ title: ' ' }))).toMatchObject({ ok: false, error: 'Give the ballot a title.', fieldErrors: { title: 'Give the ballot a title.' } });
    expect(await Office.createBallot(slug, { ok: false }, ballotForm({ slug: '--' }))).toMatchObject({ ok: false, fieldErrors: { slug: 'Use lowercase letters, digits and single dashes.' } });
    expect(await Office.createBallot(slug, { ok: false }, ballotForm({ groups: [{ key: 'a', label: 'Forwards', picks: '0' }] })))
      .toMatchObject({ ok: false, error: 'Forwards: fans pick from 1 to 20 players.', fieldErrors: { g_a_picks: 'Forwards: fans pick from 1 to 20 players.' } });
    expect(await Office.createBallot(slug, { ok: false }, ballotForm({ groups: [{ key: 'a', label: 'Forwards', picks: '2' }, { key: 'b', label: 'forwards', picks: '1' }] })))
      .toMatchObject({ ok: false, error: 'Two groups are called “forwards”: give each its own name.' });
    expect(await Office.createBallot(slug, { ok: false }, ballotForm({ groups: [] }))).toMatchObject({ ok: false, error: 'Add a group: what fans pick (forwards, defence, goalies...) and how many.' });
    expect(await Office.createBallot(slug, { ok: false }, ballotForm({ opens: [today, '12:00'], closes: [today, '11:00'] })))
      .toMatchObject({ ok: false, error: 'The ballot closes before it opens: choose a later closing time.' });
    // a ballot can't open with its closing time gone by
    expect(await Office.createBallot(slug, { ok: false }, ballotForm({ opens: [addDays(today, -9), '09:00'], closes: [addDays(today, -2), '12:00'] })))
      .toMatchObject({ ok: false, error: 'Its closing time has passed: choose a later one to open it.' });
    const typed = await Office.createBallot(slug, { ok: false }, ballotForm({ title: ' ' }));
    expect(typed.values).toMatchObject({ slug: 'all-stars', g_a_label: 'Forwards' });
    expect(await db.select().from(S.ballots)).toHaveLength(0);
  });

  let open = 0;
  it('creates an open ballot for every eligible player, in the change history', async () => {
    who.viewer = admin();
    const r = await thrown(Office.createBallot(slug, { ok: false }, ballotForm()));
    const b = await ballotBy('all-stars');
    open = b.id;
    expect(r).toBe(`redirect /office/${slug}/voting/${b.id}?ok=All-star team is open: fans can vote.`);
    expect(b).toMatchObject({
      title: 'All-star team', intro: 'Pick your all-stars.', listed: false, daily: true, results: 'live', status: 'open', seasonId: null, createdBy: uid.admin,
      groups: [
        { id: 'forwards', label: 'Forwards', picks: 3, positions: ['C', 'LW', 'RW', 'F'], divisionId: null },
        { id: 'defence', label: 'Defence', picks: 2, positions: ['D'], divisionId: null },
        { id: 'goalie', label: 'Goalie', picks: 1, positions: ['G'], divisionId: null },
      ],
    });
    // the closing time's default: the end of the day
    expect(b.closesAt!.toISOString()).toBe(zonedToUtc(addDays(today, 7), '23:59', TZ).toISOString());
    const [h] = await db.select().from(S.auditLog).where(and(eq(S.auditLog.tableName, 'ballots'), eq(S.auditLog.rowId, String(b.id))));
    expect(h).toMatchObject({ op: 'insert', userId: uid.admin, via: 'office: fan voting', leagueId });
    // the same address again
    expect(await Office.createBallot(slug, { ok: false }, ballotForm({ title: 'Another' }))).toMatchObject({ ok: false, error: 'Another ballot has that address: choose another.' });
    // what fans pick from: rostered this season (not released), fitting each group
    const choices = await B.ballotChoices(await league(), b);
    const keys = (g: string) => (choices.get(g) ?? []).map(c => Object.entries(pid).find(([, v]) => v === c.playerId)![0]).sort();
    expect(keys('forwards')).toEqual(['ac1', 'ac2', 'alw', 'bc', 'brw', 'cf']);
    expect(keys('defence')).toEqual(['ad1', 'ad2', 'bd', 'cd']);
    expect(keys('goalie')).toEqual(['ag', 'bg', 'cg']);
    expect(choices.get('forwards')![0]).toMatchObject({ team: { city: 'Alpha' }, stats: [{ label: 'GP', value: '0' }, { label: 'G' }, { label: 'A' }, { label: 'PTS' }] });
    expect(await B.hasOpenBallot(leagueId)).toBe(true);
  });

  it('takes a ballot with the right number of players in each group, once a day', async () => {
    who.viewer = null;
    expect(await cast(open, GOOD)).toEqual({ ok: false, error: 'Sign in to vote.' });
    who.viewer = viewer('unconfirmed', { verified: false });
    expect((await cast(open, GOOD)).error).toMatch(/^Confirm your email address to vote/);
    who.viewer = viewer('fan1');
    expect(await cast(open, { ...GOOD, forwards: ['ac1', 'bc'] })).toEqual({ ok: false, error: 'Forwards: pick 3 players. You picked 2.' });
    expect(await cast(open, { ...GOOD, goalie: [] })).toEqual({ ok: false, error: 'Goalie: pick 1 player. You haven’t picked anyone yet.' });
    expect(await cast(open, { ...GOOD, forwards: ['ac1', 'bc', 'ad2'] })).toEqual({ ok: false, error: 'Forwards: pick from the players on the ballot.' });
    expect(await cast(open, { ...GOOD, forwards: ['ac1', 'bc', 'arel'] })).toEqual({ ok: false, error: 'Forwards: pick from the players on the ballot.' });
    // the same player twice counts once
    expect(await cast(open, { ...GOOD, forwards: ['ac1', 'ac1', 'bc'] })).toEqual({ ok: false, error: 'Forwards: pick 3 players. You picked 2.' });
    const r = await cast(open, GOOD);
    expect(r).toMatchObject({ ok: true });
    expect(r.message).toMatch(/^Thanks for voting\. You can vote again from \w{3}, \w{3} \d{1,2}, \d{4}, 12:00\sAM\.$/);
    expect(await cast(open, GOOD)).toEqual({ ok: false, error: 'You voted today already. Come back tomorrow to vote again.' });
    const [v] = await db.select().from(S.ballotVotes).where(eq(S.ballotVotes.ballotId, open));
    expect(v).toMatchObject({ userId: uid.fan1, day: today, picks: { forwards: [pid.ac1, pid.bc, pid.cf], defence: [pid.ad1, pid.bd], goalie: [pid.ag] } });
    // tomorrow, again
    const b = await ballotBy('all-stars');
    const tomorrow = zonedToUtc(addDays(today, 1), '10:00', TZ).getTime();
    expect(await B.castBallotVote(b, uid.fan1, { forwards: [pid.ac2, pid.bc, pid.cf], defence: [pid.ad1, pid.cd], goalie: [pid.bg] }, TZ, tomorrow)).toEqual({ ok: true });
    expect(await B.castBallotVote(b, uid.fan1, { goalie: [pid.bg] }, TZ, tomorrow + 3_600_000)).toMatchObject({ ok: false });
    who.viewer = viewer('fan2');
    expect(await cast(open, { forwards: ['ac1', 'brw', 'cf'], defence: ['ad1', 'ad2'], goalie: ['ag'] })).toMatchObject({ ok: true });
    // attempts are limited per account
    who.viewer = viewer('fan3');
    const windowStart = new Date(Math.floor(Date.now() / 3_600_000) * 3_600_000);
    await db.insert(S.rateLimits).values({ key: `vote:ballot:${uid.fan3}`, windowStart, count: 30 })
      .onConflictDoUpdate({ target: [S.rateLimits.key, S.rateLimits.windowStart], set: { count: 30 } });
    expect(await cast(open, GOOD)).toEqual({ ok: false, error: 'You’ve tried to vote a lot in the last hour. Try again later.' });
    expect(await db.select().from(S.ballotVotes).where(eq(S.ballotVotes.userId, uid.fan3))).toHaveLength(0);
  });

  it('lets the office rename groups once fans voted, but not change them', async () => {
    who.viewer = admin();
    const locked = [
      { key: 'a', id: 'forwards', label: 'Forwards', picks: '2', pos: ['C', 'LW', 'RW', 'F'] },
      { key: 'b', id: 'defence', label: 'Defence', picks: '2', pos: ['D'] },
      { key: 'c', id: 'goalie', label: 'Goalie', picks: '1', pos: ['G'] },
    ];
    expect(await Office.saveBallot(slug, open, { ok: false }, ballotForm({ groups: locked })))
      .toMatchObject({ ok: false, error: 'Fans have voted on this ballot already: you can rename its groups, but not add, remove or change them.' });
    expect(await Office.saveBallot(slug, open, { ok: false }, ballotForm({ groups: locked.slice(0, 2).map((g, i) => (i === 0 ? { ...g, picks: '3' } : g)) })))
      .toMatchObject({ ok: false, error: expect.stringMatching(/^Fans have voted on this ballot already/) });
    const renamed = locked.map(g => (g.key === 'a' ? { ...g, picks: '3', label: 'Forwards (any)' } : g.key === 'b' ? { ...g, label: 'Defencemen' } : g));
    expect(await Office.saveBallot(slug, open, { ok: false }, ballotForm({ groups: renamed, slug: 'all-stars-2026' })))
      .toEqual({ ok: true, message: 'Saved. The ballot’s address is now /vote/all-stars-2026.' });
    const b = (await B.getBallot(leagueId, open))!;
    expect(b.groups.map(g => [g.id, g.label, g.picks])).toEqual([['forwards', 'Forwards (any)', 3], ['defence', 'Defencemen', 2], ['goalie', 'Goalie', 1]]);
    expect(b.slug).toBe('all-stars-2026');
    // another league's office can't reach it by its id
    who.viewer = { ...viewer('otheradmin'), memberships: [{ leagueId: otherId, role: 'admin', teamId: null }] };
    expect(await Office.saveBallot('otherb', open, { ok: false }, ballotForm())).toMatchObject({ ok: false, error: 'That ballot is gone: it was deleted.' });
    expect(await thrown(Office.saveBallot(slug, open, { ok: false }, ballotForm()))).toBe('forbidden');
  });

  let listed = 0;
  it('opens a listed ballot once every group has players', async () => {
    who.viewer = viewer('editor', { role: 'editor' });
    const west3 = [{ key: 'w', label: 'West forwards', picks: '2', pos: ['C', 'LW', 'RW', 'F'], div: west }, { key: 'g', label: 'Goalies', picks: '1', pos: ['G'] }];
    const r = await thrown(Office.createBallot(slug, { ok: false }, ballotForm({ title: 'West stars', slug: 'west', listed: true, groups: west3 })));
    const b = await ballotBy('west');
    listed = b.id;
    expect(r).toBe(`redirect /office/${slug}/voting/${b.id}?ok=West stars is saved as a draft: add the players fans can pick in each group, then open it.`);
    expect(b).toMatchObject({ status: 'draft', listed: true, groups: [{ id: 'west-forwards', divisionId: west }, { id: 'goalies' }] });
    expect(await thrown(Office.setBallotStatus(slug, listed, 'open'))).toBe(`redirect /office/${slug}/voting/${listed}?err=Add the players fans can pick in West forwards first.`);
    // the players the office may add: rostered, fitting the group and its division
    const pool = await B.groupPool(await league(), b, b.groups[0]);
    expect(pool.map(c => c.playerId).sort()).toEqual([pid.bc, pid.brw, pid.cf].sort());
    expect(await thrown(Office.addCandidates(slug, listed, 'west-forwards', ids(['bc', 'cf', 'brw'])))).toBe(`redirect /office/${slug}/voting/${listed}?ok=3 players added to West forwards.#group-west-forwards`);
    expect(await thrown(Office.addCandidates(slug, listed, 'west-forwards', ids(['bc'])))).toContain('ok=Those players are in West forwards already.');
    expect(await thrown(Office.addCandidates(slug, listed, 'nope', ids(['bc'])))).toContain('err=That group isn’t on the ballot anymore.');
    expect(await thrown(Office.addCandidates(slug, listed, 'goalies', new FormData()))).toContain('err=Tick the players to add to Goalies.');
    expect(await thrown(Office.addCandidates(slug, listed, 'goalies', ids(['bg', 'cg'])))).toContain('ok=2 players added to Goalies.');
    expect(await thrown(Office.setBallotStatus(slug, listed, 'open'))).toBe(`redirect /office/${slug}/voting/${listed}?ok=West stars is open: fans can vote.`);
    expect(await thrown(Office.removeCandidate(slug, listed, 'west-forwards', pid.brw))).toContain('ok=BRW Playerbrw is off West forwards. Votes already cast for them still count.');
    // in the order added, after the ballot's other players
    const rows = await db.select().from(S.ballotCandidates).where(eq(S.ballotCandidates.ballotId, listed));
    expect(rows.map(r => [r.groupId, r.playerId, r.sortOrder])).toEqual(expect.arrayContaining([['west-forwards', pid.bc, 10], ['west-forwards', pid.cf, 20], ['goalies', pid.bg, 40], ['goalies', pid.cg, 50]]));
    expect(rows).toHaveLength(4);
    // the change history has the players listed and taken off
    const h = await db.select().from(S.auditLog).where(eq(S.auditLog.tableName, 'ballot_candidates'));
    expect(h.filter(x => x.op === 'insert')).toHaveLength(5);
    expect(h.filter(x => x.op === 'delete')).toHaveLength(1);
    expect(h.every(x => x.leagueId === leagueId && x.userId === uid.editor)).toBe(true);
    // fans pick only from the listed players
    who.viewer = viewer('fan2');
    expect(await cast(listed, { 'west-forwards': ['bc', 'brw'], goalies: ['bg'] })).toEqual({ ok: false, error: 'West forwards: pick from the players on the ballot.' });
    expect(await cast(listed, { 'west-forwards': ['bc', 'cf'], goalies: ['cg'] })).toMatchObject({ ok: true });
  });

  it('counts the results for the office, by group and by day, and as a spreadsheet', async () => {
    const t = await B.ballotTotals(open);
    expect(t).toMatchObject({ ballots: 3, voters: 2 });
    const ranked = B.rankResults((await B.getBallot(leagueId, open))!.groups, t.counts, t.ballots);
    expect(ranked.get('forwards')!.slice(0, 3).map(r => [r.playerId, r.votes, r.rank])).toEqual([[pid.cf, 3, 1], [pid.ac1, 2, 2], [pid.bc, 2, 2]]);
    expect(ranked.get('goalie')!.map(r => [r.playerId, r.votes])).toEqual([[pid.ag, 2], [pid.bg, 1]]);
    expect(ranked.get('goalie')![0].share).toBeCloseTo(2 / 3);
    expect((await B.ballotDays(open)).map(d => [d.day, d.ballots, d.voters])).toEqual([[today, 2, 2], [addDays(today, 1), 1, 1]]);

    const ctx = { params: Promise.resolve({ league: slug, id: String(open) }) } as Parameters<typeof Csv.GET>[1];
    who.viewer = viewer('fan1');
    await expect(Csv.GET(new Request('http://x/'), ctx)).rejects.toThrow('forbidden');
    who.viewer = admin();
    const res = await Csv.GET(new Request('http://x/'), ctx);
    expect(res.headers.get('content-type')).toBe('text/csv; charset=utf-8');
    expect(res.headers.get('content-disposition')).toBe('attachment; filename="all-stars-2026-results.csv"');
    const text = (await res.text()).replace(/^﻿/, '');
    const lines = text.trim().split(/\r?\n/);
    expect(lines[0]).toBe(`Group,Rank,Player,Team,Position,Votes,% of ballots,Votes ${today},Votes ${addDays(today, 1)}`);
    expect(lines).toContain('Forwards (any),1,CF Playercf,Charlie Club,Forward,3,100.0,2,1');
    expect(lines).toContain('Goalie,1,AG Playerag,Alpha Club,Goalie,2,66.7,2,0');
    expect(lines.slice(-2)).toEqual(['Ballots cast,,3', 'Fans who voted,,2']);
    // no fan's address in it
    expect(text).not.toContain('@example.com');
  });

  it('closes, takes back and deletes ballots; a once-only ballot takes one vote', async () => {
    who.viewer = admin();
    expect(await thrown(Office.setBallotStatus(slug, open, 'closed'))).toContain('ok=All-star team is closed: fans can no longer vote.');
    expect(await thrown(Office.setBallotStatus(slug, open, 'bogus'))).toContain('err=Choose open, closed or draft.');
    expect(await thrown(Office.setBallotStatus(slug, open, 'constructor'))).toContain('err=Choose open, closed or draft.');
    who.viewer = viewer('fan2');
    expect(await cast(open, GOOD)).toEqual({ ok: false, error: 'Voting on this ballot is closed.' });
    who.viewer = admin();
    expect(await thrown(Office.setBallotStatus(slug, open, 'draft'))).toContain('ok=All-star team is a draft again: only the office sees it.');
    who.viewer = viewer('fan2');
    expect(await cast(open, GOOD)).toEqual({ ok: false, error: 'That ballot isn’t open for voting.' });
    // coming up: not open yet
    who.viewer = admin();
    await thrown(Office.createBallot(slug, { ok: false }, ballotForm({ title: 'Later', slug: 'later', opens: [addDays(today, 2), '09:00'] })));
    who.viewer = viewer('fan2');
    expect((await cast((await ballotBy('later')).id, GOOD)).error).toMatch(/^Voting opens \w{3}, /);
    // once only
    who.viewer = admin();
    await thrown(Office.createBallot(slug, { ok: false }, ballotForm({ title: 'Once', slug: 'once', daily: false, results: 'after' })));
    const once = await ballotBy('once');
    who.viewer = viewer('fan2');
    expect(await cast(once.id, GOOD)).toEqual({ ok: true, message: 'Thanks for voting.' });
    expect(await cast(once.id, GOOD)).toEqual({ ok: false, error: 'You voted on this ballot already.' });
    expect(B.resultsPublic(once)).toBe(false);
    // deleted, with its votes
    who.viewer = admin();
    expect(await thrown(Office.deleteBallot(slug, once.id))).toBe(`redirect /office/${slug}/voting?ok=Once is deleted, with its votes.`);
    expect(await db.select().from(S.ballotVotes).where(eq(S.ballotVotes.ballotId, once.id))).toHaveLength(0);
    expect(await thrown(Office.deleteBallot(slug, once.id))).toContain('err=That ballot is gone already.');
    // the site lists the ballots that aren't drafts
    expect((await B.siteBallots(leagueId)).map(b => b.slug).sort()).toEqual(['later', 'west']);
  });
});
