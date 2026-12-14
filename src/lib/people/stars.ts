// Players of the week and of the month, from the database: who played in a period and their numbers,
// the picks the stats suggest for the league's office to approve, and the approved picks the site
// shows. The rules (weeks, months, ranking) are in star-rules.ts; a job in src/server/tasks/people.ts
// suggests the week and the month that just ended, and keeps the stats' picks up to date with games
// scored late until the office approves them.
import 'server-only';
import { and, asc, desc, eq, isNotNull, isNull } from 'drizzle-orm';
import { db, type Tx } from '@/db';
import { inTx } from '@/db/actor';
import { leagues, seasons, starPicks } from '@/db/schema';
import type { StarLine } from '@/db/schema/types';
import { cached, scopes } from '@/lib/cache';
import { todayIn } from '@/lib/dates';
import { env } from '@/lib/env';
import { leaguePlayers, leagueTeams, rookieIds, rosterIndex, seasonData } from '@/lib/hockey/queries';
import { combineGoalies, combineSkaters, goalieTotals, skaterTotals, type GoalieTotals, type SkaterTotals } from '@/lib/hockey/stats';
import { leaguesByIds, type League } from '@/lib/leagues';
import {
  endedPeriods, PERIOD_TITLE, periodName, periodOf, periodsOf, pickStars, rankBoard, SLOT_LABEL, SLOTS, starsOn, starSummary,
  type PeriodRange, type StarBoard, type StarCandidate, type StarPeriod, type StarSlot,
} from './star-rules';
import { adminsOf, leagueStaff, toStaff } from './staff-alerts';

export type StarPick = typeof starPicks.$inferSelect;
type Run = <T>(fn: (tx: Tx) => Promise<T>) => Promise<T>;

export { starsOn } from './star-rules';

// ---------------------------------------------------------------------------------------------
// A period's numbers
// ---------------------------------------------------------------------------------------------

export interface PeriodBoard {
  games: number;
  /** who can be each pick, best first */
  board: StarBoard;
  /** everyone who played, for the office's own choices */
  everyone: Map<number, StarCandidate>;
}

const EMPTY: StarBoard = { forward: [], defence: [], rookie: [], goalie: [] };

/** The regular-season games of a week or month, added up for each player. */
export async function periodBoard(league: League, seasonId: number, range: PeriodRange): Promise<PeriodBoard> {
  const sd = await seasonData(league, seasonId, 'regular');
  const inRange = sd.games.filter(g => g.date >= range.start && g.date <= range.end);
  if (!inRange.length) return { games: 0, board: EMPTY, everyone: new Map() };
  const part = { ...sd, games: inRange };
  const [people, rookies] = await Promise.all([leaguePlayers(league.id), rookieIds(league.id, seasonId)]);
  const gameLen = league.rules.periods.count * league.rules.periods.minutes * 60;
  const who = (playerId: number, teamId: number, line: StarLine): StarCandidate | null => {
    const p = people.get(playerId);
    return p ? { playerId, teamId, name: p.name, lastName: p.lastName, position: p.position, rookie: rookies.has(playerId), line } : null;
  };
  // a player traded during the period: one line, for the team they ended it with
  const byPlayer = <T extends { playerId: number }>(rows: T[]) => {
    const m = new Map<number, T[]>();
    for (const r of rows) m.set(r.playerId, [r, ...(m.get(r.playerId) || [])]);
    return [...m.values()];
  };
  const skaters: StarCandidate[] = [];
  for (const rows of byPlayer<SkaterTotals>(skaterTotals(part, league.rules.periods.count))) {
    const t = combineSkaters(rows);
    const c = who(t.playerId, t.teamId, { gp: t.gp, g: t.g, a: t.a, pts: t.pts, pm: t.pm, gwg: t.gwg, ppg: t.ppg, shg: t.shg });
    if (c) skaters.push(c);
  }
  const goalies: (StarCandidate & { toi: number })[] = [];
  for (const rows of byPlayer<GoalieTotals>(goalieTotals(part, league.rules))) {
    const t = combineGoalies(rows, gameLen);
    const c = who(t.playerId, t.teamId, { gp: t.gp, w: t.w, l: t.l, otl: t.otl + t.sol, so: t.so, sa: t.sa, ga: t.ga, svPct: t.svPct, gaa: t.gaa });
    if (c) goalies.push({ ...c, toi: t.toi });
  }
  const everyone = new Map<number, StarCandidate>(skaters.filter(s => s.position !== 'G').map(s => [s.playerId, s]));
  for (const { toi: _t, ...g } of goalies) everyone.set(g.playerId, g);
  return { games: inRange.length, board: rankBoard(skaters, goalies, Math.round(gameLen * 0.6)), everyone };
}

// ---------------------------------------------------------------------------------------------
// Picks
// ---------------------------------------------------------------------------------------------

export function periodPicks(leagueId: number, period: StarPeriod, start: string): Promise<StarPick[]> {
  return db.select().from(starPicks).where(and(eq(starPicks.leagueId, leagueId), eq(starPicks.period, period), eq(starPicks.startsOn, start)));
}

const sameLine = (a: StarLine | null, b: StarLine | null) => JSON.stringify(a) === JSON.stringify(b);

export interface Suggested {
  /** the period had games */
  games: number;
  /** picks made for a period that had none */
  created: boolean;
  /** a pick was made, changed or dropped */
  changed: boolean;
  /** the office approved the period already: nothing changes */
  approved: boolean;
}

/**
 * The stats' picks for a week or month: made if the period has none, or brought up to date (games
 * scored late, a player's numbers changed). Once the office approves the period nothing changes;
 * picks the office chose itself (or left out) stay, with their numbers brought up to date.
 */
export async function suggestStars(league: League, seasonId: number, period: StarPeriod, day: string, run: Run = inTx): Promise<Suggested> {
  const range = periodOf(period, day);
  const rows = await periodPicks(league.id, period, range.start);
  if (rows.some(r => r.approvedAt)) return { games: 0, created: false, changed: false, approved: true };
  const { games, board, everyone } = await periodBoard(league, seasonId, range);
  const bySlot = new Map(rows.map(r => [r.slot as StarSlot, r]));
  const fixed: Partial<Record<StarSlot, number | null>> = {};
  for (const r of rows) if (!r.auto) fixed[r.slot as StarSlot] = r.playerId;
  const picks = pickStars(board, fixed);
  let changed = false;
  await run(async tx => {
    for (const slot of SLOTS) {
      const was = bySlot.get(slot);
      const now = picks[slot];
      if (was && !was.auto) {
        const c = was.playerId ? everyone.get(was.playerId) : null;
        if (c && !sameLine(c.line, was.line)) {
          await tx.update(starPicks).set({ line: c.line, updatedAt: new Date() }).where(eq(starPicks.id, was.id));
          changed = true;
        }
        continue;
      }
      if (!now) {
        if (was) {
          await tx.delete(starPicks).where(eq(starPicks.id, was.id));
          changed = true;
        }
        continue;
      }
      if (!was) {
        const made = await tx.insert(starPicks).values({
          leagueId: league.id, seasonId, period, startsOn: range.start, endsOn: range.end, slot, playerId: now.playerId, teamId: now.teamId, line: now.line,
        }).onConflictDoNothing().returning({ id: starPicks.id });
        if (made.length) changed = true;
      } else if (was.playerId !== now.playerId || was.teamId !== now.teamId || !sameLine(was.line, now.line)) {
        await tx.update(starPicks).set({ playerId: now.playerId, teamId: now.teamId, line: now.line, updatedAt: new Date() }).where(eq(starPicks.id, was.id));
        changed = true;
      }
    }
  });
  return { games, created: rows.length === 0 && changed, changed, approved: false };
}

// ---------------------------------------------------------------------------------------------
// The job: the week and month that just ended
// ---------------------------------------------------------------------------------------------

/** For every league playing a season: suggest the week and month that just ended; tell the admins about new ones. */
export async function suggestDueStars(now: Date | number = Date.now(), onlyLeague?: number | null): Promise<number> {
  const current = await db.select({ leagueId: leagues.id, seasonId: seasons.id })
    .from(leagues).innerJoin(seasons, and(eq(seasons.leagueId, leagues.id), eq(seasons.isCurrent, true)))
    .where(and(eq(leagues.status, 'active'), onlyLeague ? eq(leagues.id, onlyLeague) : undefined));
  if (!current.length) return 0;
  const byId = new Map((await leaguesByIds(current.map(c => c.leagueId))).map(l => [l.id, l]));
  let made = 0;
  for (const c of current) {
    const league = byId.get(c.leagueId);
    if (!league) continue;
    const ended = endedPeriods(todayIn(league.timezone, now));
    for (const period of ['week', 'month'] as StarPeriod[]) {
      if (!starsOn(league, period)) continue;
      const range = ended[period];
      const r = await suggestStars(league, c.seasonId, period, range.start);
      if (!r.created) continue;
      made++;
      await tellAdmins(league, period, range).catch(err => console.error('[stars] alert failed', league.slug, err));
    }
  }
  return made;
}

async function tellAdmins(league: League, period: StarPeriod, range: PeriodRange): Promise<void> {
  const admins = adminsOf(await leagueStaff(league.id));
  if (!admins.length) return;
  const rows = await periodPicks(league.id, period, range.start);
  const people = await leaguePlayers(league.id);
  const name = periodName(period, range.start, range.end);
  const lines = SLOTS.flatMap(slot => {
    const r = rows.find(x => x.slot === slot);
    const p = r?.playerId ? people.get(r.playerId) : null;
    return p && r?.line ? [`${SLOT_LABEL[slot]}: ${p.name}, ${starSummary(r.line)}`] : [];
  });
  const title = PERIOD_TITLE[period];
  await toStaff(admins, {
    key: `stars:${league.id}:${period}:${range.start}`,
    kind: 'office-stars',
    leagueId: league.id,
    subject: `${title} to approve: ${name}`,
    heading: `${title}, ${name}`,
    lines: ['The stats picked these players. Swap any of them, then approve them to put them on the site.', ...lines],
    button: { label: 'Review and approve', url: `${env.appUrl}/office/${league.slug}/awards/stars?period=${period}` },
    push: { title: `${title} to approve`, body: name },
  });
}

// ---------------------------------------------------------------------------------------------
// What the office and the site show
// ---------------------------------------------------------------------------------------------

export interface ShownPick {
  slot: StarSlot;
  playerId: number;
  name: string;
  firstName: string;
  lastName: string;
  position: string;
  photoKey: string | null;
  number: string | null;
  team: { id: number; slug: string; city: string | null; name: string; abbr: string | null; logoKey: string | null; primaryColor: string | null } | null;
  line: StarLine;
}

export interface ShownPeriod {
  period: StarPeriod;
  start: string;
  end: string;
  name: string;
  seasonId: number;
  picks: ShownPick[];
}

/** Picks with their player and team, grouped by period, newest first, in slot order. */
async function shown(league: League, rows: StarPick[]): Promise<ShownPeriod[]> {
  if (!rows.length) return [];
  const [people, teams] = await Promise.all([leaguePlayers(league.id), leagueTeams(league.id)]);
  const seasonsSeen = [...new Set(rows.map(r => r.seasonId))];
  const numbers = new Map(await Promise.all(seasonsSeen.map(async s => [s, await rosterIndex(league.id, s)] as const)));
  const out = new Map<string, ShownPeriod>();
  for (const r of rows) {
    const key = `${r.period}:${r.startsOn}`;
    let p = out.get(key);
    if (!p) {
      p = { period: r.period as StarPeriod, start: r.startsOn, end: r.endsOn, name: periodName(r.period as StarPeriod, r.startsOn, r.endsOn), seasonId: r.seasonId, picks: [] };
      out.set(key, p);
    }
    const who = r.playerId ? people.get(r.playerId) : null;
    if (!who || !r.line) continue;
    const t = r.teamId ? teams.get(r.teamId) : null;
    p.picks.push({
      slot: r.slot as StarSlot, playerId: who.id, name: who.name, firstName: who.firstName, lastName: who.lastName, position: who.position, photoKey: who.photoKey,
      number: (r.teamId && numbers.get(r.seasonId)?.get(`${r.teamId}:${who.id}`)?.number) || null,
      team: t ? { id: t.id, slug: t.slug, city: t.city, name: t.name, abbr: t.abbr, logoKey: t.logoKey, primaryColor: t.primaryColor } : null,
      line: r.line,
    });
  }
  const order = (s: StarSlot) => SLOTS.indexOf(s);
  for (const p of out.values()) p.picks.sort((a, b) => order(a.slot) - order(b.slot));
  return [...out.values()].filter(p => p.picks.length).sort((a, b) => b.start.localeCompare(a.start));
}

/** The approved weeks (or months) of a season, newest first: what the site shows. */
export function approvedStars(league: League, period: StarPeriod, seasonId: number): Promise<ShownPeriod[]> {
  return cached(`stars:${league.id}:${period}:${seasonId}`, [scopes.league(league.id)], async () => {
    const rows = await db.select().from(starPicks).where(and(
      eq(starPicks.leagueId, league.id), eq(starPicks.period, period), eq(starPicks.seasonId, seasonId), isNotNull(starPicks.approvedAt),
    )).orderBy(desc(starPicks.startsOn));
    return shown(league, rows);
  });
}

/** The latest approved week, else month, for the home page. */
export function latestStars(league: League): Promise<ShownPeriod | null> {
  return cached(`stars:${league.id}:latest`, [scopes.league(league.id)], async () => {
    for (const period of ['week', 'month'] as StarPeriod[]) {
      if (!starsOn(league, period)) continue;
      const [last] = await db.select({ startsOn: starPicks.startsOn }).from(starPicks)
        .where(and(eq(starPicks.leagueId, league.id), eq(starPicks.period, period), isNotNull(starPicks.approvedAt), isNotNull(starPicks.playerId)))
        .orderBy(desc(starPicks.startsOn)).limit(1);
      if (!last) continue;
      const [p] = await shown(league, await periodPicks(league.id, period, last.startsOn));
      if (p) return p;
    }
    return null;
  });
}

/** The seasons that have approved picks, for the site's season menu. */
export async function starSeasonIds(leagueId: number): Promise<number[]> {
  const rows = await db.selectDistinct({ seasonId: starPicks.seasonId }).from(starPicks).where(and(eq(starPicks.leagueId, leagueId), isNotNull(starPicks.approvedAt)));
  return rows.map(r => r.seasonId);
}

/** A player's honours, for their page: the approved weeks and months they were picked. */
export async function playerStars(leagueId: number, playerId: number): Promise<Array<{ period: StarPeriod; slot: StarSlot; seasonId: number; start: string; end: string; name: string }>> {
  const rows = await db.select({ period: starPicks.period, slot: starPicks.slot, seasonId: starPicks.seasonId, start: starPicks.startsOn, end: starPicks.endsOn }).from(starPicks)
    .where(and(eq(starPicks.leagueId, leagueId), eq(starPicks.playerId, playerId), isNotNull(starPicks.approvedAt))).orderBy(desc(starPicks.startsOn), asc(starPicks.period));
  return rows.map(r => ({ ...r, period: r.period as StarPeriod, slot: r.slot as StarSlot, name: periodName(r.period as StarPeriod, r.start, r.end) }));
}

export interface OfficePeriod {
  range: PeriodRange;
  name: string;
  approved: Date | null;
  rows: StarPick[];
}

/** The office's list: every week (or month) of the season that has games and is over, newest first, with its picks. */
export async function officePeriods(league: League, seasonId: number, period: StarPeriod, today: string): Promise<OfficePeriod[]> {
  const [sd, rows] = await Promise.all([
    seasonData(league, seasonId, 'regular'),
    db.select().from(starPicks).where(and(eq(starPicks.leagueId, league.id), eq(starPicks.period, period), eq(starPicks.seasonId, seasonId))).orderBy(asc(starPicks.id)),
  ]);
  const ranges = periodsOf(period, sd.games.map(g => g.date)).filter(r => r.end < today);
  const seen = new Set(ranges.map(r => r.start));
  // picks for a period with no final games now (games deleted or moved) still show, to be cleaned up
  for (const r of rows) if (!seen.has(r.startsOn)) {
    seen.add(r.startsOn);
    ranges.push({ start: r.startsOn, end: r.endsOn });
  }
  ranges.sort((a, b) => b.start.localeCompare(a.start));
  return ranges.map(range => {
    const mine = rows.filter(r => r.startsOn === range.start);
    return { range, name: periodName(period, range.start, range.end), approved: mine.find(r => r.approvedAt)?.approvedAt ?? null, rows: mine };
  });
}

/** Picks still waiting for the office, for its dashboard. */
export async function starsToApprove(leagueId: number): Promise<number> {
  const rows = await db.selectDistinct({ period: starPicks.period, start: starPicks.startsOn }).from(starPicks)
    .where(and(eq(starPicks.leagueId, leagueId), isNull(starPicks.approvedAt), isNotNull(starPicks.playerId)));
  return rows.length;
}

