// The fans' player of the game against the test database, through the server actions: the office
// turns the vote on (admins and editors only, recorded in the change history), signed-in fans with
// a confirmed email vote once for a player who dressed while the vote is open, attempts are limited
// per account, and the results (shares, the winner, ties) and the API's view of them.
import { and, eq, like } from 'drizzle-orm';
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
const HOUR = 3_600_000;

describe.skipIf(!ok)('the fans’ player of the game', async () => {
  const { db } = await import('@/db');
  const S = await import('@/db/schema');
  const { invalidateLeague } = await import('@/lib/cache');
  const { gameDetail } = await import('@/lib/hockey/queries');
  const { getLeagueById } = await import('@/lib/leagues');
  const FV = await import('@/lib/site/fan-vote');
  const Office = await import('@/app/office/[league]/voting/actions');
  const Fans = await import('@/app/[league]/vote/actions');
  const Demo = await import('@/server/demo/fans');
  const Ballots = await import('@/lib/site/ballots');

  const slug = 'fanvl';
  let leagueId = 0;
  let seasonId = 0;
  let home = 0;
  let away = 0;
  const pid: Record<string, number> = {};
  const gid: Record<string, number> = {};
  const uid: Record<string, number> = {};
  const viewer = (k: string, o: { verified?: boolean; role?: 'admin' | 'editor' | 'scorekeeper' } = {}) => ({
    id: uid[k], email: `${k}@example.com`, name: k, platformRole: null, emailVerified: o.verified ?? true, twoStepOn: false,
    memberships: o.role ? [{ leagueId, role: o.role, teamId: null }] : [], impersonatorId: null,
  });
  const league = async () => (await getLeagueById(leagueId))!;
  const form = (v: Record<string, string>) => {
    const fd = new FormData();
    for (const [k, x] of Object.entries(v)) fd.set(k, x);
    return fd;
  };
  const thrown = async (p: Promise<unknown>) => decodeURIComponent(String((await p.then(() => null, e => e as Error))?.message ?? '').replace(/\+/g, ' '));
  const vote = (game: string, player: string | number) => Fans.voteForPlayer(slug, gid[game], { ok: false }, form({ playerId: String(typeof player === 'number' ? player : pid[player]) }));

  /** A game: its status, when it started, and (unless lineups is false) both teams' lineups without "hx". */
  async function game(key: string, status: string, startsAt: Date, o: { lineups?: boolean; score?: [number, number] } = {}) {
    const [g] = await db.insert(S.games).values({
      leagueId, seasonId, date: startsAt.toISOString().slice(0, 10), time: '19:00', startsAt, homeTeamId: home, awayTeamId: away, status,
      period: status === 'scheduled' ? 0 : 3, homeScore: o.score?.[0] ?? 0, awayScore: o.score?.[1] ?? 0, finalType: status === 'final' ? 'REG' : null,
    }).returning();
    if (o.lineups !== false) {
      await db.insert(S.gameLineups).values(Object.entries(pid).filter(([k]) => k !== 'hx' && k !== 'other')
        .map(([k, id]) => ({ gameId: g.id, teamId: k.startsWith('h') ? home : away, playerId: id, starter: k.endsWith('g') })));
    }
    gid[key] = g.id;
  }

  beforeAll(async () => {
    await truncateAll();
    const [lg] = await db.insert(S.leagues).values({ slug, name: 'Fan Vote League', abbreviation: 'FVL', timezone: 'America/Toronto', settings: { periods: { count: 3, minutes: 20 } } }).returning();
    leagueId = lg.id;
    const [season] = await db.insert(S.seasons).values({ leagueId, name: '2026-27', isCurrent: true }).returning();
    seasonId = season.id;
    const [hm] = await db.insert(S.teams).values({ leagueId, slug: 'hawks', city: 'Hometown', name: 'Hawks', abbr: 'HOM' }).returning();
    const [aw] = await db.insert(S.teams).values({ leagueId, slug: 'owls', city: 'Awayville', name: 'Owls', abbr: 'AWY' }).returning();
    home = hm.id;
    away = aw.id;
    for (const [k, pos] of [['hc', 'C'], ['hd', 'D'], ['hg', 'G'], ['hx', 'LW'], ['ac', 'C'], ['ad', 'D'], ['ag', 'G']] as const) {
      const [p] = await db.insert(S.players).values({ leagueId, firstName: k.toUpperCase(), lastName: `Player${k}`, searchName: `${k} player${k}`, position: pos }).returning();
      await db.insert(S.rosterEntries).values({ leagueId, seasonId, teamId: k.startsWith('h') ? home : away, playerId: p.id, number: String(Object.keys(pid).length + 2), status: 'active' });
      pid[k] = p.id;
    }
    // a player of another league
    const [other] = await db.insert(S.leagues).values({ slug: 'otherl', name: 'Other League', abbreviation: 'OTL', timezone: 'America/Toronto' }).returning();
    const [op] = await db.insert(S.players).values({ leagueId: other.id, firstName: 'Out', lastName: 'Sider', searchName: 'out sider', position: 'C' }).returning();
    pid.other = op.id;

    const now = Date.now();
    await game('open', 'final', new Date(now - 2 * HOUR), { score: [3, 1] }); // ended about now: open for a day
    await game('old', 'final', new Date(now - 4 * 24 * HOUR), { score: [2, 1] }); // closed days ago
    await game('later', 'scheduled', new Date(now + 24 * HOUR)); // still to come
    await game('live', 'live', new Date(now - 30 * 60_000), { lineups: false }); // no lineups: the active rosters
    await game('gone', 'postponed', new Date(now - HOUR));

    for (const k of ['admin', 'editor', 'scorer', 'fan1', 'fan2', 'fan3', 'unconfirmed']) {
      const [u] = await db.insert(S.users).values({ email: `${k}@example.com`, name: k, emailVerifiedAt: k === 'unconfirmed' ? null : new Date() }).returning();
      uid[k] = u.id;
    }
    await db.insert(S.leagueMembers).values([
      { leagueId, userId: uid.admin, role: 'admin' }, { leagueId, userId: uid.editor, role: 'editor' }, { leagueId, userId: uid.scorer, role: 'scorekeeper' },
    ]);
    invalidateLeague(leagueId);
  });

  it('is off until the office turns it on', async () => {
    who.viewer = viewer('fan1');
    expect(await vote('open', 'hc')).toEqual({ ok: false, error: 'Fans can’t vote in this game.' });
    expect(await FV.gameFanVote(await league(), (await gameDetail(await league(), gid.open))!)).toBeNull();
  });

  it('lets admins and editors (only) turn it on, with how long it stays open, in the change history', async () => {
    who.viewer = viewer('scorer', { role: 'scorekeeper' });
    expect(await thrown(Office.saveFanVoteSettings(slug, form({ game: 'on', hours: '12' })))).toBe('forbidden');
    who.viewer = viewer('fan1');
    expect(await thrown(Office.saveFanVoteSettings(slug, form({ game: 'on', hours: '12' })))).toBe('forbidden');
    who.viewer = viewer('editor', { role: 'editor' });
    expect(await thrown(Office.saveFanVoteSettings(slug, form({ game: 'on', hours: '500' })))).toContain('err=Keep the vote open for 1 to 168 hours after a game.');
    expect((await league()).settings.fanVote).toBeUndefined();
    expect(await thrown(Office.saveFanVoteSettings(slug, form({ game: 'on', hours: '12' })))).toContain('ok=Fans vote for the player of each game, until 12 hours after it.');
    expect((await league()).settings.fanVote).toEqual({ game: true, hours: 12 });
    expect(FV.fanVoteSettings(await league())).toEqual({ on: true, hours: 12 });
    who.viewer = viewer('admin', { role: 'admin' });
    expect(await thrown(Office.saveFanVoteSettings(slug, form({ game: 'on', hours: '' })))).toContain('until 24 hours after it');
    expect((await league()).settings.fanVote).toEqual({ game: true, hours: 24 });
    const history = await db.select().from(S.auditLog).where(and(eq(S.auditLog.tableName, 'leagues'), eq(S.auditLog.leagueId, leagueId)));
    expect(history.map(h => [h.userId, h.via])).toEqual([[uid.editor, 'office: fan voting'], [uid.admin, 'office: fan voting']]);
  });

  it('takes one vote per account, from fans with a confirmed email, for a player who dressed', async () => {
    who.viewer = null;
    expect(await vote('open', 'hc')).toEqual({ ok: false, error: 'Sign in to vote.' });
    who.viewer = viewer('unconfirmed', { verified: false });
    expect((await vote('open', 'hc')).error).toMatch(/^Confirm your email address to vote/);
    who.viewer = viewer('fan1');
    expect(await vote('open', 'hx')).toEqual({ ok: false, error: 'That player didn’t dress for this game. Pick another.' });
    expect(await vote('open', 'other')).toEqual({ ok: false, error: 'That player didn’t dress for this game. Pick another.' });
    expect(await Fans.voteForPlayer(slug, gid.open, { ok: false }, form({ playerId: 'x' }))).toEqual({ ok: false, error: 'Pick a player, then send your vote.' });
    expect(await vote('open', 'hc')).toEqual({ ok: true, message: 'You voted for HC Playerhc.' });
    expect(await vote('open', 'ac')).toEqual({ ok: false, error: 'You voted in this game already.' });
    who.viewer = viewer('fan2');
    expect(await vote('open', 'hc')).toMatchObject({ ok: true });
    who.viewer = viewer('fan3');
    expect(await vote('open', 'ag')).toMatchObject({ ok: true });
    const rows = await db.select().from(S.gameFanVotes).where(eq(S.gameFanVotes.gameId, gid.open));
    expect(rows.map(r => [r.userId, r.playerId]).sort()).toEqual([[uid.fan1, pid.hc], [uid.fan2, pid.hc], [uid.fan3, pid.ag]].sort());
    // a game of another league, by its id: not this league's
    expect(await Fans.voteForPlayer('otherl', gid.open, { ok: false }, form({ playerId: String(pid.hc) }))).toEqual({ ok: false, error: 'Fans can’t vote in this game.' });
  });

  it('is open from puck drop until the hours after the game, and while a game is live', async () => {
    who.viewer = viewer('fan1');
    expect(await vote('old', 'hc')).toEqual({ ok: false, error: 'Voting for this game is closed.' });
    expect(await vote('later', 'hc')).toEqual({ ok: false, error: 'Voting opens when the game starts.' });
    expect(await vote('gone', 'hc')).toEqual({ ok: false, error: 'Voting for this game is closed.' });
    // a live game without lineups offers the teams' active players (not the other league's)
    expect(await vote('live', 'other')).toMatchObject({ ok: false });
    expect(await vote('live', 'hx')).toEqual({ ok: true, message: 'You voted for HX Playerhx.' });
  });

  it('limits the votes an account sends in an hour', async () => {
    who.viewer = viewer('fan2');
    const windowStart = new Date(Math.floor(Date.now() / 3_600_000) * 3_600_000);
    await db.insert(S.rateLimits).values({ key: `vote:game:${uid.fan2}`, windowStart, count: 60 })
      .onConflictDoUpdate({ target: [S.rateLimits.key, S.rateLimits.windowStart], set: { count: 60 } });
    expect(await vote('live', 'hc')).toEqual({ ok: false, error: 'You’ve sent a lot of votes in the last hour. Try again later.' });
    expect(await db.select().from(S.gameFanVotes).where(and(eq(S.gameFanVotes.gameId, gid.live), eq(S.gameFanVotes.userId, uid.fan2)))).toHaveLength(0);
  });

  it('shows the shares, and the fans’ player of the game once voting closes', async () => {
    const lg = await league();
    const d = (await gameDetail(lg, gid.open))!;
    const open = (await FV.gameFanVote(lg, d))!;
    expect(open).toMatchObject({ state: 'open', total: 3, winners: [] });
    expect(open.results.map(r => [r.name, r.votes, r.team?.abbr])).toEqual([['HC Playerhc', 2, 'HOM'], ['AG Playerag', 1, 'AWY']]);
    expect(open.results[0].share).toBeCloseTo(2 / 3);
    // the API: while open, only how many voted
    expect(FV.fanVoteJson(open)).toEqual({ open: true, closesAt: open.closesAt.toISOString(), votes: 3, results: null, winners: null });
    const after = open.closesAt.getTime() + 1;
    const closed = (await FV.gameFanVote(lg, d, after))!;
    expect(closed.state).toBe('closed');
    expect(closed.winners.map(w => w.name)).toEqual(['HC Playerhc']);
    expect(FV.fanVoteJson(closed)).toMatchObject({
      open: false, votes: 3,
      winners: [{ player: { id: pid.hc, name: 'HC Playerhc' }, team: 'HOM', votes: 2, share: 0.667 }],
      results: [{ player: { id: pid.hc } }, { player: { id: pid.ag }, team: 'AWY', votes: 1, share: 0.333 }],
    });
    // the window: three hours of game, then 24 hours (the setting)
    expect(open.closesAt.getTime() - d.game.startsAt!.getTime()).toBe((3 + 24) * HOUR);
    // the game's API answer has it
    const { GET } = await import('@/app/api/v2/leagues/[slug]/games/[id]/route');
    const res = await GET(new Request(`http://x/api/v2/leagues/${slug}/games/${gid.open}`), { params: Promise.resolve({ slug, id: String(gid.open) }) });
    expect((await res.json()).fanVote).toEqual({ open: true, closesAt: open.closesAt.toISOString(), votes: 3, results: null, winners: null });
    // a tie: both are the fans' players of the game
    await db.insert(S.gameFanVotes).values({ gameId: gid.open, userId: uid.admin, leagueId, playerId: pid.ag });
    expect((await FV.gameFanVote(lg, d, after))!.winners.map(w => w.name).sort()).toEqual(['AG Playerag', 'HC Playerhc']);
    // a closed game nobody voted in, and a game still to come, show nothing
    expect(await FV.gameFanVote(lg, (await gameDetail(lg, gid.old))!)).toBeNull();
    expect(await FV.gameFanVote(lg, (await gameDetail(lg, gid.later))!)).toBeNull();
  });

  it('works out the window from the date and time when a game has no start time', () => {
    const g = { status: 'final', date: '2026-12-10', time: '19:30', startsAt: null };
    const w = FV.voteWindow(g, 'America/Toronto', 24);
    expect(w.opensAt.toISOString()).toBe('2026-12-11T00:30:00.000Z');
    expect(w.closesAt.toISOString()).toBe('2026-12-12T03:30:00.000Z');
    expect(FV.fanVoteState(g, 'America/Toronto', 24, Date.parse('2026-12-12T03:29:00Z'))).toBe('open');
    expect(FV.fanVoteState(g, 'America/Toronto', 24, Date.parse('2026-12-12T03:30:00Z'))).toBe('closed');
    expect(FV.fanVoteState({ ...g, status: 'scheduled' }, 'America/Toronto', 24, Date.parse('2026-12-11T00:00:00Z'))).toBe('before');
    expect(FV.fanVoteState({ ...g, status: 'cancelled' }, 'America/Toronto', 24, Date.parse('2026-12-11T01:00:00Z'))).toBe('closed');
    // without a time: 7 PM
    expect(FV.gameStart({ date: '2026-12-10', time: null, startsAt: null }, 'America/Toronto').toISOString()).toBe('2026-12-11T00:00:00.000Z');
    expect(FV.voteShares([{ playerId: 2, votes: 1 }, { playerId: 1, votes: 1 }, { playerId: 3, votes: 0 }])).toEqual({
      total: 2, rows: [{ playerId: 1, votes: 1, share: 0.5 }, { playerId: 2, votes: 1, share: 0.5 }], winners: [1, 2],
    });
    expect(FV.voteShareText(0.004)).toBe('<1%');
    expect(FV.voteShareText(2 / 3)).toBe('67%');
  });

  it('seeds a demo league: votes for recent games and an open all-star ballot, once', async () => {
    const before = await db.select().from(S.gameFanVotes).where(eq(S.gameFanVotes.gameId, gid.open));
    const r = await Demo.seedDemoFans(leagueId);
    expect(r.games).toBe(1); // the old game; the open one has votes already
    expect(r.ballotId).not.toBeNull();
    expect(r.ballotVotes).toBeGreaterThan(30);
    // the voters: example.com accounts without passwords, switched off
    const voters = await db.select().from(S.users).where(like(S.users.email, 'voter%.demo@example.com'));
    expect(voters).toHaveLength(Demo.DEMO_VOTERS);
    expect(voters.every(u => u.passwordHash == null && u.disabledAt != null && u.emailVerifiedAt != null)).toBe(true);
    // votes only for players who dressed, at most one per account
    const old = await db.select().from(S.gameFanVotes).where(eq(S.gameFanVotes.gameId, gid.old));
    expect(old.length).toBeGreaterThanOrEqual(10);
    expect(old.every(v => v.playerId !== pid.hx && v.playerId !== pid.other)).toBe(true);
    expect(await db.select().from(S.gameFanVotes).where(eq(S.gameFanVotes.gameId, gid.open))).toHaveLength(before.length);
    const b = (await Ballots.getBallot(leagueId, r.ballotId!))!;
    expect(b).toMatchObject({ slug: 'all-stars', status: 'open', daily: true, results: 'live', listed: false });
    expect(b.groups.map(g => [g.label, g.picks])).toEqual([['Forwards', 3], ['Defence', 2], ['Goalie', 1]]);
    expect(Ballots.ballotState(b)).toBe('open');
    expect(await Ballots.hasOpenBallot(leagueId)).toBe(true);
    const t = await Ballots.ballotTotals(b.id);
    expect(t.ballots).toBe(r.ballotVotes);
    expect(t.counts.filter(c => c.groupId === 'goalie').every(c => c.playerId === pid.hg || c.playerId === pid.ag)).toBe(true);
    // again: nothing new
    expect(await Demo.seedDemoFans(leagueId)).toEqual({ games: 0, ballotId: null, ballotVotes: 0 });
    expect((await Ballots.ballotTotals(b.id)).ballots).toBe(r.ballotVotes);
  });
});
