// Fan voting in a demo league: the fans' player of the game turned on, with votes for the league's
// recent games, and an open all-star ballot (three forwards, two defence and a goalie, a vote a day)
// with a week of votes. Runs after the league's games are in, outside the seed's transaction, and
// again at any time: a game that has votes keeps them, and a ballot that exists is left alone.
//
// Nothing here is real. The voters are demo accounts on example.com without passwords, switched off
// (disabled_at) so nobody can sign in with them; the votes lean towards the players who scored.
import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import { db } from '@/db';
import { ballots, ballotVotes, gameFanVotes, games, leagues, users } from '@/db/schema';
import type { BallotGroup } from '@/db/schema/types';
import { invalidateLeague } from '@/lib/cache';
import { addDays, todayIn, zonedToUtc } from '@/lib/dates';
import { gameDetail, goalieStatsFor, skaterStatsFor } from '@/lib/hockey/queries';
import { getCurrentSeason, getLeagueById } from '@/lib/leagues';
import { ballotChoices } from '@/lib/site/ballots';
import { DEFAULT_HOURS, voteChoices, voteWindow } from '@/lib/site/fan-vote';

/** how many demo voters there are (shared by the demo leagues) */
export const DEMO_VOTERS = 48;
/** the recent final games that get votes */
const GAMES = 12;
/** the days of ballot votes, today included */
const BALLOT_DAYS = 6;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/** pg advisory lock (two-key form): one league's fan votes written once, whoever runs it */
const FANS_LOCK = 730_194_731;

export const demoVoterEmail = (n: number) => `voter${String(n).padStart(2, '0')}.demo@example.com`;

/** A small seeded random generator, so a league's demo votes come out the same each time. */
function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

/** n different items, each drawn with its weight */
function weighted<T>(rand: () => number, items: { item: T; weight: number }[], n: number): T[] {
  const left = items.filter(x => x.weight > 0);
  const out: T[] = [];
  while (out.length < n && left.length) {
    const total = left.reduce((s, x) => s + x.weight, 0);
    let r = rand() * total;
    let i = 0;
    while (i < left.length - 1 && r >= left[i].weight) r -= left[i++].weight;
    out.push(left[i].item);
    left.splice(i, 1);
  }
  return out;
}

function sample<T>(rand: () => number, list: T[], n: number): T[] {
  const a = [...list];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a.slice(0, n);
}

/** The demo voters' account ids, made the first time (no password, email confirmed, switched off). */
export async function demoVoters(now: number = Date.now()): Promise<number[]> {
  const rows = Array.from({ length: DEMO_VOTERS }, (_, i) => {
    const created = new Date(now - (30 + i * 3) * DAY);
    return { email: demoVoterEmail(i + 1), name: `Demo fan ${i + 1}`, emailVerifiedAt: created, disabledAt: created, createdAt: created, updatedAt: created };
  });
  await db.insert(users).values(rows).onConflictDoNothing();
  const found = await db.select({ id: users.id }).from(users).where(inArray(users.email, rows.map(r => r.email))).orderBy(asc(users.id));
  return found.map(r => r.id);
}

export interface DemoFansResult {
  /** games that got votes */
  games: number;
  /** the ballot made, or null when it was there already (or the league has no season) */
  ballotId: number | null;
  /** ballots cast on it */
  ballotVotes: number;
}

/** Fan voting for a demo league (see the top of the file). */
export async function seedDemoFans(leagueId: number, now: Date | number = Date.now()): Promise<DemoFansResult> {
  const at = typeof now === 'number' ? now : now.getTime();
  const none: DemoFansResult = { games: 0, ballotId: null, ballotVotes: 0 };
  const voters = await demoVoters(at);
  const out = await db.transaction(async tx => {
    await tx.execute(sql`select pg_advisory_xact_lock(${FANS_LOCK}, ${leagueId})`);
    const [lg] = await tx.select({ settings: leagues.settings }).from(leagues).where(eq(leagues.id, leagueId)).limit(1);
    if (!lg) return null;
    if (lg.settings?.fanVote?.game !== true) {
      const fanVote = { game: true, hours: lg.settings?.fanVote?.hours ?? DEFAULT_HOURS };
      await tx.update(leagues).set({ settings: sql`coalesce(${leagues.settings}, '{}'::jsonb) || ${JSON.stringify({ fanVote })}::jsonb` }).where(eq(leagues.id, leagueId));
    }
    return true;
  });
  if (!out) return none;
  invalidateLeague(leagueId);
  const league = await getLeagueById(leagueId);
  if (!league) return none;
  const tz = league.timezone;
  const rand = rng(leagueId * 7919 + 17);

  // ---- the fans' player of the game: the recent final games without votes ----
  const recent = await db.select({ id: games.id }).from(games)
    .where(and(
      eq(games.leagueId, leagueId), eq(games.status, 'final'), inArray(games.gameType, ['regular', 'playoff']),
      sql`not exists (select 1 from ${gameFanVotes} where ${gameFanVotes.gameId} = ${games.id})`,
    ))
    .orderBy(desc(games.date), desc(games.id)).limit(GAMES);
  let gamesVoted = 0;
  for (const { id } of recent) {
    const d = await gameDetail(league, id);
    if (!d) continue;
    const choices = (await voteChoices(league, d)).flatMap(t => t.players);
    if (!choices.length) continue;
    const g = d.game;
    const won = (g.homeScore ?? 0) > (g.awayScore ?? 0) ? g.homeTeamId : (g.awayScore ?? 0) > (g.homeScore ?? 0) ? g.awayTeamId : null;
    const line = new Map<number, number>();
    for (const t of [d.away, d.home]) for (const p of d.lineups[t.id] ?? []) line.set(p.id, 2 * p.g + p.a);
    const starBonus = new Map<number, number>();
    d.stars.forEach((s, i) => { if (s) starBonus.set(s.id, 6 - 2 * i); });
    const items = choices.map(p => ({
      item: p.playerId,
      weight: 1 + 3 * (line.get(p.playerId) ?? 0) + (starBonus.get(p.playerId) ?? 0) + (p.position === 'G' && p.teamId === won ? 4 : 0),
    }));
    const { opensAt, closesAt } = voteWindow(g, tz, league.settings?.fanVote?.hours ?? DEFAULT_HOURS);
    const from = opensAt.getTime() + 2 * HOUR;
    const to = Math.min(closesAt.getTime(), at);
    if (to <= from) continue;
    const who = sample(rand, voters, 10 + Math.floor(rand() * 27));
    const rows = who.map(userId => ({
      gameId: g.id, userId, leagueId, playerId: weighted(rand, items, 1)[0],
      createdAt: new Date(from + Math.floor(rand() * (to - from))),
    }));
    await db.insert(gameFanVotes).values(rows).onConflictDoNothing();
    gamesVoted++;
  }

  // ---- the all-star ballot: open for a week and a bit, a vote a day, results as they come ----
  const season = await getCurrentSeason(leagueId);
  if (!season) {
    invalidateLeague(leagueId);
    return { ...none, games: gamesVoted };
  }
  const groups: BallotGroup[] = [
    { id: 'forwards', label: 'Forwards', picks: 3, positions: ['C', 'LW', 'RW', 'F'] },
    { id: 'defence', label: 'Defence', picks: 2, positions: ['D'] },
    { id: 'goalie', label: 'Goalie', picks: 1, positions: ['G'] },
  ];
  const today = todayIn(tz, at);
  const first = addDays(today, -(BALLOT_DAYS - 1));
  const [made] = await db.insert(ballots).values({
    leagueId, seasonId: season.id, slug: 'all-stars', title: `${season.name} all-star team`,
    intro: 'Pick the players you want on this season’s all-star team: three forwards, two defence and a goalie. You can vote once a day until voting closes.',
    groups, listed: false, daily: true, results: 'live',
    opensAt: zonedToUtc(first, '09:00', tz), closesAt: zonedToUtc(addDays(today, 8), '23:59', tz), status: 'open',
    createdAt: new Date(at - (BALLOT_DAYS + 2) * DAY), updatedAt: new Date(at - (BALLOT_DAYS + 2) * DAY),
  }).onConflictDoNothing().returning();
  if (!made) {
    invalidateLeague(leagueId);
    return { ...none, games: gamesVoted };
  }

  // the picks lean towards the season's points (skaters) and wins (goalies)
  const [sk, gl, choices] = await Promise.all([skaterStatsFor(league, season.id), goalieStatsFor(league, season.id), ballotChoices(league, made)]);
  const pts = new Map<number, number>();
  for (const r of sk) pts.set(r.playerId, (pts.get(r.playerId) ?? 0) + r.pts);
  const wins = new Map<number, number>();
  for (const r of gl) wins.set(r.playerId, (wins.get(r.playerId) ?? 0) + r.w);
  const weightOf = (g: BallotGroup, playerId: number) => (g.id === 'goalie' ? 1 + 3 * (wins.get(playerId) ?? 0) : 1 + (pts.get(playerId) ?? 0) ** 1.5);
  const rows: (typeof ballotVotes.$inferInsert)[] = [];
  for (let i = 0; i < BALLOT_DAYS; i++) {
    const day = addDays(first, i);
    const dayStart = Math.max(zonedToUtc(day, '09:00', tz).getTime(), made.opensAt!.getTime());
    const dayEnd = Math.min(zonedToUtc(day, '23:30', tz).getTime(), at);
    if (dayEnd <= dayStart) continue;
    for (const userId of sample(rand, voters, 12 + Math.floor(rand() * 19))) {
      const picks: Record<string, number[]> = {};
      for (const g of groups) {
        const pool = choices.get(g.id) ?? [];
        const n = Math.min(g.picks, pool.length);
        if (n) picks[g.id] = weighted(rand, pool.map(c => ({ item: c.playerId, weight: weightOf(g, c.playerId) })), n);
      }
      if (!Object.keys(picks).length) continue;
      rows.push({ ballotId: made.id, userId, day, picks, createdAt: new Date(dayStart + Math.floor(rand() * (dayEnd - dayStart))) });
    }
  }
  for (let j = 0; j < rows.length; j += 500) await db.insert(ballotVotes).values(rows.slice(j, j + 500)).onConflictDoNothing();
  invalidateLeague(leagueId);
  return { games: gamesVoted, ballotId: made.id, ballotVotes: rows.length };
}
