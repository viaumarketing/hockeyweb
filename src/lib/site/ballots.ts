// Ballots fans vote on: an all-star team, or anything else made of groups of picks (ballots,
// ballot_candidates, ballot_votes). The rules are pure and unit tested: where a ballot stands, who may
// see its results, the office's groups, a fan's picks, when they may vote again, and how the results
// rank. The rest reads and writes the database: the choices fans see (listed players, or everyone
// rostered this season who fits the group), the votes, and the totals for the site and the office.
import 'server-only';
import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import { db } from '@/db';
import { inTx } from '@/db/actor';
import { ballotCandidates, ballots, ballotVotes, divisions, seasons } from '@/db/schema';
import type { BallotGroup } from '@/db/schema/types';
import { cached, scopes } from '@/lib/cache';
import { addDays, formatStamp, todayIn, zonedToUtc } from '@/lib/dates';
import { fixed, pct, POSITIONS } from '@/lib/hockey/format';
import { goalieStatsFor, leaguePlayers, leagueTeams, rosterIndex, seasonTeamList, skaterStatsFor, type TeamLite } from '@/lib/hockey/queries';
import { statShown } from '@/lib/hockey/stat-catalog';
import { combineGoalies, combineSkaters, type GoalieTotals, type SkaterTotals } from '@/lib/hockey/stats';
import type { League } from '@/lib/leagues';
import { slugify } from '@/lib/text';

export type BallotRow = typeof ballots.$inferSelect;
export type BallotStatus = 'draft' | 'open' | 'closed';
export type ResultsMode = 'live' | 'after' | 'office';
/** where a ballot stands now: a draft, open later (scheduled), open, or closed */
export type BallotState = 'draft' | 'scheduled' | 'open' | 'closed';

export const BALLOT_STATUSES: BallotStatus[] = ['draft', 'open', 'closed'];
export const STATUS_LABEL: Record<BallotStatus, string> = { draft: 'Draft', open: 'Open', closed: 'Closed' };
export const STATE_LABEL: Record<BallotState, string> = { draft: 'Draft', scheduled: 'Opens later', open: 'Open', closed: 'Closed' };
export const RESULTS_MODES: ResultsMode[] = ['live', 'after', 'office'];
export const RESULTS_LABEL: Record<ResultsMode, string> = {
  live: 'Live: fans see them while they vote',
  after: 'After it closes',
  office: 'Only in the office',
};
/** the positions a group can take players from, in the order the office sees them */
export const POSITION_KEYS = ['C', 'LW', 'RW', 'F', 'D', 'G'] as const;
export const MAX_GROUPS = 12;
export const MAX_PICKS = 20;

const isStatus = (s: string): s is BallotStatus => (BALLOT_STATUSES as string[]).includes(s);
export const isResultsMode = (s: string): s is ResultsMode => (RESULTS_MODES as string[]).includes(s);

/** Where a ballot stands at `now`: the status the office set, within its opening and closing times. */
export function ballotState(b: Pick<BallotRow, 'status' | 'opensAt' | 'closesAt'>, now: number = Date.now()): BallotState {
  if (b.status === 'draft' || !isStatus(b.status)) return 'draft';
  if (b.status === 'closed') return 'closed';
  if (b.closesAt && b.closesAt.getTime() <= now) return 'closed';
  if (b.opensAt && b.opensAt.getTime() > now) return 'scheduled';
  return 'open';
}

/** The public may see the results: live ones once the ballot opens, the others once it closes, office-only ones never. */
export function resultsPublic(b: Pick<BallotRow, 'status' | 'opensAt' | 'closesAt' | 'results'>, now: number = Date.now()): boolean {
  const state = ballotState(b, now);
  if (b.results === 'office' || state === 'draft' || state === 'scheduled') return false;
  return b.results === 'live' || state === 'closed';
}

/** When it opens or closes, in words: "Open until Fri, Dec 18, 2026, 11:59 PM". */
export function ballotWhen(b: Pick<BallotRow, 'status' | 'opensAt' | 'closesAt'>, tz: string, now: number = Date.now()): string {
  const state = ballotState(b, now);
  if (state === 'draft') return 'Draft: only the office sees it';
  if (state === 'scheduled') return `Opens ${formatStamp(b.opensAt, tz)}`;
  if (state === 'open') return b.closesAt ? `Open until ${formatStamp(b.closesAt, tz)}` : 'Open';
  return b.closesAt && b.closesAt.getTime() <= now ? `Closed ${formatStamp(b.closesAt, tz)}` : 'Closed';
}

/** A ballot's address: lowercase letters, digits and single dashes. Null when it can't be one. */
export function cleanSlug(s: string): string | null {
  const v = String(s ?? '').trim().toLowerCase();
  return /^[a-z0-9]+(-[a-z0-9]+)*$/.test(v) && v.length <= 60 ? v : null;
}

export interface GroupInput {
  /** the group's id when it was saved before ('' for a new group) */
  id: string;
  label: string;
  picks: string;
  positions: string[];
  divisionId: number | null;
}

export type GroupsAnswer = { groups: BallotGroup[] } | { error: string; row?: number; field?: 'label' | 'picks' | 'division' };

const sameGroup = (a: BallotGroup, b: BallotGroup) => a.picks === b.picks && (a.divisionId ?? null) === (b.divisionId ?? null)
  && [...(a.positions ?? [])].sort().join() === [...(b.positions ?? [])].sort().join();

/**
 * The office's groups, checked: a label (each its own), how many picks (1 to 20), positions from the
 * list (none: every position) and a division of the league (or none). A new group's id comes from
 * its label; a saved group keeps its own, since candidates and votes refer to it. `locked`: the
 * groups fans voted on already, which can be renamed but not added to, removed or changed.
 */
export function cleanGroups(rows: GroupInput[], o: { divisions: Set<number>; locked?: BallotGroup[] | null }): GroupsAnswer {
  if (!rows.length) return { error: 'Add a group: what fans pick (forwards, defence, goalies...) and how many.' };
  if (rows.length > MAX_GROUPS) return { error: `A ballot can have up to ${MAX_GROUPS} groups.` };
  const out: BallotGroup[] = [];
  const labels = new Set<string>();
  const ids = new Set<string>();
  const validId = (s: string) => /^[a-z0-9-]{1,40}$/.test(s);
  // ids saved groups keep: a new group's id stays clear of them
  const kept = new Set([...rows.map(r => r.id).filter(validId), ...(o.locked ?? []).map(g => g.id)]);
  for (const [i, r] of rows.entries()) {
    const label = r.label.trim().replace(/\s+/g, ' ').slice(0, 60);
    if (!label) return { error: 'Give each group a name, like “Forwards”.', row: i, field: 'label' };
    if (labels.has(label.toLowerCase())) return { error: `Two groups are called “${label}”: give each its own name.`, row: i, field: 'label' };
    labels.add(label.toLowerCase());
    const picks = Number(r.picks);
    if (!Number.isInteger(picks) || picks < 1 || picks > MAX_PICKS) return { error: `${label}: fans pick from 1 to ${MAX_PICKS} players.`, row: i, field: 'picks' };
    const positions = POSITION_KEYS.filter(p => r.positions.includes(p));
    if (r.divisionId != null && !o.divisions.has(r.divisionId)) return { error: `${label}: that division isn’t one of the league’s.`, row: i, field: 'division' };
    let id = validId(r.id) && !ids.has(r.id) ? r.id : '';
    if (!id) {
      const base = slugify(label, 30) || 'group';
      id = base;
      for (let n = 2; ids.has(id) || kept.has(id); n++) id = `${base}-${n}`;
    }
    ids.add(id);
    out.push({ id, label, picks, ...(positions.length && positions.length < POSITION_KEYS.length ? { positions: [...positions] } : {}), divisionId: r.divisionId ?? null });
  }
  if (o.locked?.length) {
    const changed = out.length !== o.locked.length || o.locked.some(g => {
      const now = out.find(x => x.id === g.id);
      return !now || !sameGroup(now, g);
    });
    if (changed) return { error: 'Fans have voted on this ballot already: you can rename its groups, but not add, remove or change them.' };
  }
  return { groups: out };
}

/** A player fits a group: one of its positions (any, when it has none) and its division (any, when none). */
export function fitsGroup(g: BallotGroup, p: { position: string; divisionId: number | null }): boolean {
  if (g.positions?.length && !g.positions.includes(p.position)) return false;
  if (g.divisionId && p.divisionId !== g.divisionId) return false;
  return true;
}

/** How many players a fan picks in a group: its number, or all of them when fewer can be picked. */
export const picksNeeded = (g: BallotGroup, available: number): number => Math.max(0, Math.min(g.picks, available));

export type PicksAnswer = { picks: Record<string, number[]> } | { error: string; groupId?: string };

/**
 * A fan's picks, checked against the players each group offers (`choices`): the right number in
 * every group, each player once. Groups the ballot doesn't have are dropped.
 */
export function checkPicks(groups: BallotGroup[], choices: Map<string, Set<number>>, raw: Record<string, number[]>): PicksAnswer {
  const out: Record<string, number[]> = {};
  for (const g of groups) {
    const offered = choices.get(g.id) ?? new Set<number>();
    const need = picksNeeded(g, offered.size);
    const got = [...new Set((raw[g.id] ?? []).filter(n => Number.isInteger(n) && n > 0))];
    if (got.some(id => !offered.has(id))) return { error: `${g.label}: pick from the players on the ballot.`, groupId: g.id };
    if (got.length !== need) {
      const had = got.length ? `You picked ${got.length}.` : 'You haven’t picked anyone yet.';
      return { error: `${g.label}: pick ${need === 1 ? '1 player' : `${need} players`}. ${had}`, groupId: g.id };
    }
    if (need) out[g.id] = got;
  }
  if (!Object.keys(out).length) return { error: 'There’s nobody to vote for on this ballot yet.' };
  return { picks: out };
}

/** May this fan vote now, given the days they voted on (league days): once a day, or once. */
export const mayVote = (b: Pick<BallotRow, 'daily'>, days: string[], today: string): boolean => (b.daily ? !days.includes(today) : days.length === 0);

/** When a fan may vote again after voting today: the league's next midnight, unless the ballot closes first. */
export function nextVoteAt(b: Pick<BallotRow, 'daily' | 'closesAt'>, tz: string, now: number = Date.now()): Date | null {
  if (!b.daily) return null;
  const next = zonedToUtc(addDays(todayIn(tz, now), 1), '00:00', tz);
  if (b.closesAt && next.getTime() >= b.closesAt.getTime()) return null;
  return next;
}

export interface Tallied {
  playerId: number;
  votes: number;
  /** of the ballots cast: 0 to 1 */
  share: number;
  /** 1, 2, 2, 4: tied players share a rank */
  rank: number;
}

/** Each group's results, most votes first (ties by `order`, then id), with the share of ballots. */
export function rankResults(groups: BallotGroup[], counts: { groupId: string; playerId: number; votes: number }[], ballotsCast: number, order?: (a: number, b: number) => number): Map<string, Tallied[]> {
  const out = new Map<string, Tallied[]>();
  for (const g of groups) {
    const rows = counts.filter(c => c.groupId === g.id && c.votes > 0)
      .sort((a, b) => b.votes - a.votes || (order ? order(a.playerId, b.playerId) : 0) || a.playerId - b.playerId);
    let rank = 0;
    out.set(g.id, rows.map((r, i) => {
      if (i === 0 || rows[i - 1].votes !== r.votes) rank = i + 1;
      return { playerId: r.playerId, votes: r.votes, share: ballotsCast ? r.votes / ballotsCast : 0, rank };
    }));
  }
  return out;
}

/** 42% (of ballots), whole numbers; under 1% shows as <1%. */
export const shareText = (s: number): string => (s > 0 && s < 0.005 ? '<1%' : `${Math.round(s * 100)}%`);

/** "Forwards · pick 3 · centres, left wings · Eastern division" for the office's list. */
export function groupText(g: BallotGroup, divisionName?: string | null): string {
  const pos = g.positions?.length ? g.positions.map(p => POSITIONS[p] ?? p).join(', ') : 'any position';
  return [`pick ${g.picks}`, pos, divisionName ? `${divisionName} division` : null].filter(Boolean).join(' · ');
}

// ---------------------------------------------------------------------------------------------
// Reading ballots
// ---------------------------------------------------------------------------------------------

export async function leagueBallots(leagueId: number): Promise<(BallotRow & { cast: number })[]> {
  const [rows, counts] = await Promise.all([
    db.select().from(ballots).where(eq(ballots.leagueId, leagueId)).orderBy(desc(ballots.createdAt), desc(ballots.id)),
    db.select({ ballotId: ballotVotes.ballotId, n: sql<number>`count(*)::int` }).from(ballotVotes)
      .innerJoin(ballots, eq(ballots.id, ballotVotes.ballotId)).where(eq(ballots.leagueId, leagueId)).groupBy(ballotVotes.ballotId),
  ]);
  const by = new Map(counts.map(c => [c.ballotId, c.n]));
  return rows.map(r => ({ ...r, cast: by.get(r.id) ?? 0 }));
}

export async function getBallot(leagueId: number, id: number): Promise<BallotRow | null> {
  const [b] = await db.select().from(ballots).where(and(eq(ballots.id, id), eq(ballots.leagueId, leagueId))).limit(1);
  return b ?? null;
}

export async function ballotBySlug(leagueId: number, slug: string): Promise<BallotRow | null> {
  const s = cleanSlug(slug);
  if (!s) return null;
  const [b] = await db.select().from(ballots).where(and(eq(ballots.leagueId, leagueId), eq(ballots.slug, s))).limit(1);
  return b ?? null;
}

export type SiteBallot = Pick<BallotRow, 'id' | 'slug' | 'title' | 'intro' | 'status' | 'opensAt' | 'closesAt' | 'results' | 'daily' | 'seasonId'>;

/** The ballots the public can see (not drafts), newest first. Cached until the office saves. */
export function siteBallots(leagueId: number): Promise<SiteBallot[]> {
  return cached(`ballots:${leagueId}`, [scopes.league(leagueId)], () => db.select({
    id: ballots.id, slug: ballots.slug, title: ballots.title, intro: ballots.intro, status: ballots.status, opensAt: ballots.opensAt,
    closesAt: ballots.closesAt, results: ballots.results, daily: ballots.daily, seasonId: ballots.seasonId,
  }).from(ballots).where(and(eq(ballots.leagueId, leagueId), inArray(ballots.status, ['open', 'closed'])))
    .orderBy(desc(ballots.opensAt), desc(ballots.id)));
}

/** A ballot is open for voting now (the league menu shows "Vote"). */
export async function hasOpenBallot(leagueId: number, now: number = Date.now()): Promise<boolean> {
  return (await siteBallots(leagueId)).some(b => ballotState(b, now) === 'open');
}

/** The season a ballot's players come from: its own, or the league's current one. */
export async function ballotSeasonId(leagueId: number, b: Pick<BallotRow, 'seasonId'>): Promise<number | null> {
  if (b.seasonId) return b.seasonId;
  const [s] = await db.select({ id: seasons.id }).from(seasons).where(and(eq(seasons.leagueId, leagueId), eq(seasons.isCurrent, true))).limit(1);
  return s?.id ?? null;
}

export async function leagueDivisions(leagueId: number) {
  return db.select({ id: divisions.id, name: divisions.name }).from(divisions).where(eq(divisions.leagueId, leagueId)).orderBy(asc(divisions.sortOrder), asc(divisions.name));
}

export interface Candidate {
  playerId: number;
  name: string;
  lastName: string;
  position: string;
  photoKey: string | null;
  number: string | null;
  team: TeamLite | null;
  /** key numbers this season */
  stats: { label: string; value: string }[];
}

const liteOf = (t: { id: number; slug: string; city: string; name: string; abbr: string; primaryColor: string; secondaryColor: string; logoKey: string | null }): TeamLite => ({
  id: t.id, slug: t.slug, city: t.city, name: t.name, abbr: t.abbr, primaryColor: t.primaryColor, secondaryColor: t.secondaryColor, logoKey: t.logoKey,
});

/**
 * The players rostered in a season (not released or traded away), with the team they play for and
 * its division, and their regular-season numbers: who an "everyone eligible" ballot offers, and the
 * cards fans pick from.
 */
async function seasonPool(league: League, seasonId: number): Promise<Map<number, Candidate & { divisionId: number | null }>> {
  const [ridx, people, teams, list, sk, gl] = await Promise.all([
    rosterIndex(league.id, seasonId), leaguePlayers(league.id), leagueTeams(league.id), seasonTeamList(league.id, seasonId),
    skaterStatsFor(league, seasonId, 'regular'), goalieStatsFor(league, seasonId, 'regular'),
  ]);
  const division = new Map(list.map(t => [t.id, t.divisionId]));
  const gameLen = league.rules.periods.count * league.rules.periods.minutes * 60;
  const stats = league.rules.playerStats;
  const skLines = new Map<number, SkaterTotals[]>();
  for (const r of sk) skLines.set(r.playerId, [...(skLines.get(r.playerId) ?? []), r]);
  const glLines = new Map<number, GoalieTotals[]>();
  for (const r of gl) glLines.set(r.playerId, [...(glLines.get(r.playerId) ?? []), r]);
  const out = new Map<number, Candidate & { divisionId: number | null }>();
  for (const [key, ro] of ridx) {
    if (ro.status === 'released' || ro.status === 'traded') continue;
    const [teamId, playerId] = key.split(':').map(Number);
    const p = people.get(playerId);
    const t = teams.get(teamId);
    if (!p || out.has(playerId)) continue;
    let line: { label: string; value: string }[];
    if (p.position === 'G') {
      const g = combineGoalies(glLines.get(playerId) ?? [], gameLen);
      line = [{ label: 'GP', value: String(g.gp) }, { label: 'W', value: String(g.w) }];
      if (statShown(stats, 'goalie', 'gaa')) line.push({ label: 'GAA', value: fixed(g.gaa, 2) });
      if (statShown(stats, 'goalie', 'svPct')) line.push({ label: 'SV%', value: pct(g.svPct) });
    } else {
      const s = combineSkaters(skLines.get(playerId) ?? []);
      line = [{ label: 'GP', value: String(s.gp) }, { label: 'G', value: String(s.g) }, { label: 'A', value: String(s.a) }, { label: 'PTS', value: String(s.pts) }];
    }
    out.set(playerId, {
      playerId, name: p.name, lastName: p.lastName, position: p.position, photoKey: p.photoKey, number: ro.number,
      team: t ? liteOf(t) : null, divisionId: division.get(teamId) ?? null, stats: line,
    });
  }
  return out;
}

/**
 * The players fans can pick in each group: the listed ones (in the office's order), or everyone
 * rostered in the ballot's season who fits the group (by team, then name).
 */
export async function ballotChoices(league: League, b: BallotRow): Promise<Map<string, Candidate[]>> {
  const seasonId = await ballotSeasonId(league.id, b);
  const pool = seasonId ? await seasonPool(league, seasonId) : new Map<number, Candidate & { divisionId: number | null }>();
  const out = new Map<string, Candidate[]>();
  if (b.listed) {
    const rows = await db.select().from(ballotCandidates).where(eq(ballotCandidates.ballotId, b.id))
      .orderBy(asc(ballotCandidates.sortOrder), asc(ballotCandidates.playerId));
    const people = await leaguePlayers(league.id);
    for (const g of b.groups) {
      out.set(g.id, rows.filter(r => r.groupId === g.id).flatMap((r): Candidate[] => {
        const c = pool.get(r.playerId);
        if (c) return [c];
        // listed, but not on a roster this season: still a choice, without a team or numbers
        const p = people.get(r.playerId);
        return p ? [{ playerId: p.id, name: p.name, lastName: p.lastName, position: p.position, photoKey: p.photoKey, number: null, team: null, stats: [] }] : [];
      }));
    }
    return out;
  }
  const everyone = [...pool.values()].sort((x, y) => `${x.team?.city ?? '~'} ${x.team?.name ?? ''}`.localeCompare(`${y.team?.city ?? '~'} ${y.team?.name ?? ''}`)
    || x.lastName.localeCompare(y.lastName) || x.name.localeCompare(y.name));
  for (const g of b.groups) out.set(g.id, everyone.filter(c => fitsGroup(g, c)));
  return out;
}

/** The players the office may add to a group of a listed ballot: rostered this season and fitting it. */
export async function groupPool(league: League, b: BallotRow, g: BallotGroup): Promise<Candidate[]> {
  const seasonId = await ballotSeasonId(league.id, b);
  if (!seasonId) return [];
  const pool = await seasonPool(league, seasonId);
  return [...pool.values()].filter(c => fitsGroup(g, c))
    .sort((x, y) => `${x.team?.city ?? '~'} ${x.team?.name ?? ''}`.localeCompare(`${y.team?.city ?? '~'} ${y.team?.name ?? ''}`) || x.lastName.localeCompare(y.lastName));
}

/** Who's who in a ballot's results: the season's players (team, number), and anyone else by name. */
export async function ballotPeople(league: League, b: Pick<BallotRow, 'seasonId'>): Promise<(id: number) => Candidate | null> {
  const seasonId = await ballotSeasonId(league.id, b);
  const [pool, people] = await Promise.all([seasonId ? seasonPool(league, seasonId) : new Map<number, Candidate>(), leaguePlayers(league.id)]);
  return id => {
    const c = pool.get(id);
    if (c) return c;
    const p = people.get(id);
    return p ? { playerId: p.id, name: p.name, lastName: p.lastName, position: p.position, photoKey: p.photoKey, number: null, team: null, stats: [] } : null;
  };
}

export async function listedCandidates(ballotId: number) {
  return db.select().from(ballotCandidates).where(eq(ballotCandidates.ballotId, ballotId)).orderBy(asc(ballotCandidates.sortOrder), asc(ballotCandidates.playerId));
}

// ---------------------------------------------------------------------------------------------
// Votes
// ---------------------------------------------------------------------------------------------

/** The league days this fan voted on this ballot. */
export async function myBallotDays(ballotId: number, userId: number): Promise<string[]> {
  const rows = await db.select({ day: ballotVotes.day }).from(ballotVotes).where(and(eq(ballotVotes.ballotId, ballotId), eq(ballotVotes.userId, userId)));
  return rows.map(r => r.day);
}

export type CastAnswer = { ok: true } | { ok: false; error: string };

/**
 * Save a fan's ballot for today (the league's day). One at a time per fan and ballot, so two
 * quick sends can't both count: once a day for a daily ballot, else once.
 */
export async function castBallotVote(b: Pick<BallotRow, 'id' | 'daily'>, userId: number, picks: Record<string, number[]>, tz: string, now: number = Date.now()): Promise<CastAnswer> {
  const today = todayIn(tz, now);
  return inTx(async tx => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`ballot:${b.id}:${userId}`}, 0))`);
    const had = await tx.select({ day: ballotVotes.day }).from(ballotVotes).where(and(eq(ballotVotes.ballotId, b.id), eq(ballotVotes.userId, userId)));
    if (!mayVote(b, had.map(r => r.day), today)) {
      return { ok: false as const, error: b.daily ? 'You voted today already. Come back tomorrow to vote again.' : 'You voted on this ballot already.' };
    }
    await tx.insert(ballotVotes).values({ ballotId: b.id, userId, day: today, picks, createdAt: new Date(now) });
    return { ok: true as const };
  });
}

export interface BallotTotals {
  /** ballots cast (a daily ballot counts each day's) */
  ballots: number;
  /** different fans who voted */
  voters: number;
  counts: { groupId: string; playerId: number; votes: number }[];
}

/** Votes for each player in each group, counted in the database. */
export async function ballotTotals(ballotId: number): Promise<BallotTotals> {
  const [[head], rows] = await Promise.all([
    db.select({ ballots: sql<number>`count(*)::int`, voters: sql<number>`count(distinct ${ballotVotes.userId})::int` }).from(ballotVotes).where(eq(ballotVotes.ballotId, ballotId)),
    db.execute<{ group_id: string; player_id: number; votes: number }>(sql`
      select g.key as group_id, (p.value)::int as player_id, count(*)::int as votes
      from ${ballotVotes} v
      cross join lateral jsonb_each(case when jsonb_typeof(v.picks) = 'object' then v.picks else '{}'::jsonb end) as g(key, value)
      cross join lateral jsonb_array_elements_text(case when jsonb_typeof(g.value) = 'array' then g.value else '[]'::jsonb end) as p(value)
      where v.ballot_id = ${ballotId} and p.value ~ '^[0-9]{1,9}$'
      group by 1, 2`),
  ]);
  return {
    ballots: head?.ballots ?? 0, voters: head?.voters ?? 0,
    counts: rows.rows.map(r => ({ groupId: r.group_id, playerId: Number(r.player_id), votes: Number(r.votes) })),
  };
}

/** Ballots cast and fans who voted, each day. */
export async function ballotDays(ballotId: number): Promise<{ day: string; ballots: number; voters: number }[]> {
  return db.select({ day: ballotVotes.day, ballots: sql<number>`count(*)::int`, voters: sql<number>`count(distinct ${ballotVotes.userId})::int` })
    .from(ballotVotes).where(eq(ballotVotes.ballotId, ballotId)).groupBy(ballotVotes.day).orderBy(asc(ballotVotes.day));
}

/** Votes for each player in each group, each day (the office's spreadsheet). */
export async function ballotDailyCounts(ballotId: number): Promise<{ groupId: string; playerId: number; day: string; votes: number }[]> {
  const rows = await db.execute<{ group_id: string; player_id: number; day: string; votes: number }>(sql`
    select g.key as group_id, (p.value)::int as player_id, v.day::text as day, count(*)::int as votes
    from ${ballotVotes} v
    cross join lateral jsonb_each(case when jsonb_typeof(v.picks) = 'object' then v.picks else '{}'::jsonb end) as g(key, value)
    cross join lateral jsonb_array_elements_text(case when jsonb_typeof(g.value) = 'array' then g.value else '[]'::jsonb end) as p(value)
    where v.ballot_id = ${ballotId} and p.value ~ '^[0-9]{1,9}$'
    group by 1, 2, 3`);
  return rows.rows.map(r => ({ groupId: r.group_id, playerId: Number(r.player_id), day: String(r.day), votes: Number(r.votes) }));
}

/** A slug for a new ballot that no other ballot of the league has. */
export async function freeBallotSlug(leagueId: number, want: string, exceptId?: number): Promise<string> {
  const base = cleanSlug(want) ?? 'ballot';
  const taken = new Set((await db.select({ slug: ballots.slug, id: ballots.id }).from(ballots).where(eq(ballots.leagueId, leagueId)))
    .filter(r => r.id !== exceptId).map(r => r.slug));
  if (!taken.has(base)) return base;
  for (let n = 2; ; n++) if (!taken.has(`${base}-${n}`)) return `${base}-${n}`;
}
