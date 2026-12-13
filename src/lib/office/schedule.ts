// The schedule builder's database side: generating a season (league game nights or the teams'
// home dates, from schedule-gen.ts), previewing it with its conflicts, creating every game in one
// transaction, importing a schedule from a spreadsheet, and the teams' home dates.
import { and, asc, eq, inArray, ne, sql } from 'drizzle-orm';
import { db } from '@/db';
import { withActor } from '@/db/actor';
import { games, homeDates, leagues, teams, venues } from '@/db/schema';
import { invalidateLeague } from '@/lib/cache';
import { addDays, dayOfWeek, formatDay, formatTime, isIsoDay, zonedToUtc } from '@/lib/dates';
import { emitGameEvent } from '@/lib/game-events';
import { seasonTeamList } from '@/lib/hockey/queries';
import type { League, SeasonRow } from '@/lib/leagues';
import { publish } from '@/lib/live/publish';
import { fold, words } from '@/lib/text';
import { actorFor, type Office } from './context';
import { parseCsv, headerKey } from './csv';
import { replaceableGames, type GameType } from './games';
import { hhmm, parseClock, readDay, TimeError } from './parse';
import {
  fromHomeDates, generateNights, normalizeMatchups, teamNeeds, type GenGame, type GenTeam, type Matchups, type TeamNeed,
} from './schedule-gen';

type TeamLike = { id: number; city: string; name: string; abbr: string; slug: string; homeVenueId?: number | null };

/** Find a team by what a spreadsheet calls it: abbreviation, address name, name, city, or "city name". */
export function teamFinder<T extends TeamLike>(list: T[]): (text: string) => T | null {
  const keys = new Map<string, T | null>();
  const add = (k: string, t: T) => {
    const key = words(k);
    if (!key) return;
    // a name two teams share finds neither
    keys.set(key, keys.has(key) && keys.get(key) !== t ? null : t);
  };
  for (const t of list) {
    add(t.abbr, t);
    add(t.slug.replace(/-/g, ' '), t);
    add(t.name, t);
    add(`${t.city} ${t.name}`, t);
    add(t.city, t);
  }
  return text => keys.get(words(text)) ?? null;
}

/** Find a venue by name. */
export function venueFinder(list: { id: number; name: string }[]): (text: string) => { id: number; name: string } | null {
  const m = new Map(list.map(v => [words(v.name), v]));
  return text => m.get(words(text)) ?? null;
}

// ---------------------------------------------------------------------------------------------
// The generator
// ---------------------------------------------------------------------------------------------

export interface GenParams {
  mode: 'nights' | 'homedates';
  gameType: GameType;
  teamIds: number[];
  matchups: Matchups;
  startDate: string;
  endDate: string | null;
  days: number[];
  times: Record<number, string>;
  skip: string[];
  seed: number;
  replace: boolean;
}

type Query = Record<string, string | string[] | undefined>;
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? '';
const many = (v: string | string[] | undefined) => (v == null ? [] : Array.isArray(v) ? v : [v]);

/** The generator's settings from the query string, with the league's defaults. */
export function readGenParams(q: Query, d: { teamIds: number[]; startDate: string; time: string; matchups: Matchups }): GenParams {
  const days = many(q.day).map(Number).filter(n => Number.isInteger(n) && n >= 0 && n <= 6);
  const times: Record<number, string> = {};
  for (let i = 0; i < 7; i++) {
    const t = one(q[`t${i}`]);
    times[i] = /^\d{2}:\d{2}$/.test(t) ? t : d.time;
  }
  const ids = many(q.team).map(Number).filter(n => Number.isInteger(n) && n > 0);
  const type = one(q.type);
  return {
    mode: one(q.mode) === 'homedates' ? 'homedates' : 'nights',
    gameType: type === 'exhibition' ? 'exhibition' : 'regular',
    teamIds: q.go ? ids : d.teamIds,
    matchups: normalizeMatchups({
      mode: one(q.mm) || d.matchups.mode, div: one(q.mdiv) || d.matchups.div, other: one(q.moth) || d.matchups.other, all: one(q.mall) || d.matchups.all,
    }),
    startDate: isIsoDay(one(q.start)) ? one(q.start) : d.startDate,
    endDate: isIsoDay(one(q.end)) ? one(q.end) : null,
    days: q.go ? days : [5, 6],
    times,
    skip: one(q.skip).split(/[\s,;]+/).map(s => readDay(s)).filter((s): s is string => !!s),
    seed: Math.max(1, Math.min(9999, Number(one(q.seed)) || 1)),
    replace: one(q.replace) === '1',
  };
}

export interface PreviewGame extends GenGame {
  key: string;
  conflicts: string[];
}

export interface Balance {
  teamId: number;
  games: number;
  home: number;
  away: number;
  need: TeamNeed | undefined;
}

export interface SchedulePreview {
  games: PreviewGame[];
  error?: string;
  warnings: string[];
  balance: Balance[];
  /** unplayed games "replace" would remove */
  replacing: number;
  unscheduled: number;
  teams: GenTeam[];
}

/** What the generator would create, with its conflicts with games already on the schedule. */
export async function previewSchedule(league: League, season: SeasonRow, p: GenParams): Promise<SchedulePreview> {
  const all = await seasonTeamList(league.id, season.id);
  const [teamRows, venueRows] = await Promise.all([
    db.select({ id: teams.id, homeVenueId: teams.homeVenueId }).from(teams).where(eq(teams.leagueId, league.id)),
    db.select({ id: venues.id, name: venues.name }).from(venues).where(eq(venues.leagueId, league.id)),
  ]);
  const venueOf = new Map(teamRows.map(t => [t.id, t.homeVenueId]));
  const findVenue = venueFinder(venueRows);
  const genTeams: GenTeam[] = all.filter(t => p.teamIds.includes(t.id)).map(t => ({ id: t.id, divisionId: t.divisionId, abbr: t.abbr || undefined, name: t.name }));
  const empty: SchedulePreview = { games: [], warnings: [], balance: [], replacing: 0, unscheduled: 0, teams: genTeams };
  if (genTeams.length < 2) return { ...empty, error: 'Pick at least two teams.' };

  const replaceIds = p.replace ? await replaceableGames(league.id, season.id, p.gameType) : [];
  const replacing = new Set(replaceIds);
  const existingRows = await db.select({
    id: games.id, date: games.date, time: games.time, homeTeamId: games.homeTeamId, awayTeamId: games.awayTeamId, venueId: games.venueId, gameType: games.gameType,
  }).from(games).where(and(eq(games.seasonId, season.id), ne(games.status, 'cancelled'), eq(games.autoCancelled, false)));
  const existing = existingRows.filter(g => !replacing.has(g.id));

  let generated: GenGame[] = [];
  let unscheduled = 0;
  const warnings: string[] = [];
  if (p.mode === 'nights') {
    const r = generateNights({ teams: genTeams, matchups: p.matchups, startDate: p.startDate, endDate: p.endDate, days: p.days, times: p.times, skip: p.skip, seed: p.seed });
    if (r.error) return { ...empty, replacing: replaceIds.length, error: r.error };
    generated = r.games.map(g => ({ ...g, venueId: venueOf.get(g.homeTeamId) ?? null }));
    unscheduled = r.unscheduled;
    if (r.unscheduled) warnings.push(`${r.unscheduled} games didn’t fit between ${formatDay(p.startDate, 'medium')} and ${p.endDate ? formatDay(p.endDate, 'medium') : 'a year later'}: add game days or move the last date.`);
  } else {
    const slots = await db.select().from(homeDates)
      .where(and(eq(homeDates.seasonId, season.id), inArray(homeDates.teamId, genTeams.map(t => t.id))))
      .orderBy(asc(homeDates.date));
    if (!slots.length) return { ...empty, replacing: replaceIds.length, error: 'No home dates for these teams yet. Add them on the Home dates tab first.' };
    const sameType = existing.filter(g => g.gameType === p.gameType);
    const r = fromHomeDates({
      teams: genTeams,
      slots: slots.map(s => ({ id: s.id, teamId: s.teamId, date: s.date, time: s.time ? hhmm(s.time) : null, venueName: s.venueName, opponentId: s.opponentId })),
      existing: sameType, blocked: existing.filter(g => g.gameType !== p.gameType), matchups: p.matchups, seed: p.seed,
    }, Date.now() + 8_000);
    if (r.error) return { ...empty, replacing: replaceIds.length, error: r.error };
    // a home date's place, when it names one of the league's venues, is that venue
    generated = r.games.map(g => {
      const v = g.venueName ? findVenue(g.venueName) : null;
      return { ...g, venueId: v ? v.id : g.venueName ? null : venueOf.get(g.homeTeamId) ?? null, venueName: v ? null : g.venueName ?? null };
    });
    unscheduled = r.unplacedCount;
    warnings.push(...r.warnings);
    if (r.unplacedCount) warnings.push(`${r.unplacedCount} games couldn’t be placed on a home date: ${r.unplaced.slice(0, 4).map(u => u.reason).join(' ')}`);
  }

  // conflicts with the games already there (and with each other at a venue)
  const busy = new Map<string, string>();
  const tm = new Map(all.map(t => [t.id, t]));
  const abbr = (id: number) => tm.get(id)?.abbr || '?';
  for (const g of existing) {
    const what = `${abbr(g.awayTeamId)} at ${abbr(g.homeTeamId)}${g.time ? ` ${formatTime(g.time)}` : ''}`;
    busy.set(`${g.date}:${g.homeTeamId}`, what);
    busy.set(`${g.date}:${g.awayTeamId}`, what);
  }
  const venueSlots = new Map<string, number>();
  for (const g of [...existing.map(e => ({ ...e, time: e.time ? hhmm(e.time) : null })), ...generated]) {
    if (!g.venueId || !g.time) continue;
    const k = `${g.date}:${g.time}:${g.venueId}`;
    venueSlots.set(k, (venueSlots.get(k) || 0) + 1);
  }
  const out: PreviewGame[] = generated.map((g, i) => {
    const conflicts: string[] = [];
    for (const t of [g.homeTeamId, g.awayTeamId]) {
      const b = busy.get(`${g.date}:${t}`);
      if (b) conflicts.push(`${abbr(t)} already plays (${b})`);
    }
    if (g.venueId && g.time && (venueSlots.get(`${g.date}:${g.time}:${g.venueId}`) || 0) > 1) conflicts.push('Venue booked twice at that time');
    return { ...g, key: String(i), conflicts };
  });
  const conflicted = out.filter(g => g.conflicts.length).length;
  if (conflicted) warnings.unshift(`${conflicted} game${conflicted === 1 ? '' : 's'} collide with the schedule (marked below).`);

  const needs = teamNeeds(genTeams, p.matchups);
  const balance: Balance[] = genTeams.map(t => {
    const mine = [...out, ...(p.mode === 'homedates' ? existing.filter(g => g.gameType === p.gameType) : [])].filter(g => g.homeTeamId === t.id || g.awayTeamId === t.id);
    return { teamId: t.id, games: mine.length, home: mine.filter(g => g.homeTeamId === t.id).length, away: mine.filter(g => g.awayTeamId === t.id).length, need: needs.get(t.id) };
  });
  return { games: out, warnings, balance, replacing: replaceIds.length, unscheduled, teams: genTeams };
}

/** One game of a generated plan as the commit form sends it back: [date, time, home, away, venueId, venueName, homeDateId]. */
export type PlanRow = [string, string | null, number, number, number | null, string | null, number | null];

export const planRow = (g: GenGame): PlanRow => [g.date, g.time, g.homeTeamId, g.awayTeamId, g.venueId ?? null, g.venueName ?? null, g.homeDateId ?? null];

/** Read a plan back from the form: every row checked (dates, times, the league's own teams and venues). */
export async function readPlan(leagueId: number, json: string): Promise<{ rows: PlanRow[]; error?: string }> {
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    return { rows: [], error: 'The schedule to create was lost. Preview it again.' };
  }
  if (!Array.isArray(raw) || !raw.length) return { rows: [], error: 'There are no games to create.' };
  if (raw.length > 3000) return { rows: [], error: 'That is too many games at once (3,000 at most).' };
  const [teamRows, venueRows] = await Promise.all([
    db.select({ id: teams.id }).from(teams).where(eq(teams.leagueId, leagueId)),
    db.select({ id: venues.id }).from(venues).where(eq(venues.leagueId, leagueId)),
  ]);
  const teamIds = new Set(teamRows.map(t => t.id));
  const venueIds = new Set(venueRows.map(v => v.id));
  const rows: PlanRow[] = [];
  for (const r of raw) {
    if (!Array.isArray(r)) return { rows: [], error: 'The schedule to create is damaged. Preview it again.' };
    const [date, time, home, away, venue, venueName, homeDateId] = r as unknown[];
    const t = typeof time === 'string' && /^\d{2}:\d{2}$/.test(time) ? time : null;
    if (!isIsoDay(date) || !teamIds.has(Number(home)) || !teamIds.has(Number(away)) || Number(home) === Number(away)) {
      return { rows: [], error: 'The schedule to create names a team or date that isn’t valid. Preview it again.' };
    }
    rows.push([
      date as string, t, Number(home), Number(away),
      venue != null && venueIds.has(Number(venue)) ? Number(venue) : null,
      typeof venueName === 'string' && venueName.trim() ? venueName.trim().slice(0, 120) : null,
      Number.isInteger(homeDateId) ? Number(homeDateId) : null,
    ]);
  }
  return { rows };
}

/** Create a whole plan in one transaction (and, with replace, remove the unplayed games it replaces). */
export async function commitPlan(o: Office, season: SeasonRow, gameType: GameType, rows: PlanRow[], opts: { replace: boolean; matchups?: Matchups; via: string }): Promise<{ created: number; removed: number }> {
  const replaceIds = opts.replace ? await replaceableGames(o.league.id, season.id, gameType) : [];
  const ids = await withActor(await actorFor(o, opts.via), async tx => {
    if (replaceIds.length) await tx.delete(games).where(and(inArray(games.id, replaceIds), eq(games.leagueId, o.league.id)));
    const created: number[] = [];
    for (let i = 0; i < rows.length; i += 500) {
      const chunk = rows.slice(i, i + 500);
      const res = await tx.insert(games).values(chunk.map(([date, time, home, away, venueId, venueName]) => ({
        leagueId: o.league.id, seasonId: season.id, gameType, date, time, startsAt: zonedToUtc(date, time, o.league.timezone),
        homeTeamId: home, awayTeamId: away, venueId, venueName,
      }))).returning({ id: games.id });
      created.push(...res.map(r => r.id));
    }
    // home dates used by the plan remember their visitor
    for (const [, , , away, , , homeDateId] of rows) {
      if (homeDateId) await tx.update(homeDates).set({ opponentId: away }).where(and(eq(homeDates.id, homeDateId), eq(homeDates.leagueId, o.league.id)));
    }
    if (opts.matchups) {
      await tx.update(leagues).set({ settings: sql`${leagues.settings} || ${JSON.stringify({ scheduleMatchups: opts.matchups })}::jsonb` }).where(eq(leagues.id, o.league.id));
    }
    return created;
  });
  invalidateLeague(o.league.id);
  await publish([`league:${o.league.id}`], 'schedule', { leagueId: o.league.id, seasonId: season.id, created: ids.length, removed: replaceIds.length }).catch(() => {});
  for (const id of ids) await emitGameEvent({ kind: 'scheduled', gameId: id, leagueId: o.league.id, actorId: o.viewer.id }).catch(() => {});
  return { created: ids.length, removed: replaceIds.length };
}

// ---------------------------------------------------------------------------------------------
// Importing a schedule from a spreadsheet
// ---------------------------------------------------------------------------------------------

export interface ImportGameRow {
  line: number;
  ok: boolean;
  date: string | null;
  time: string | null;
  homeTeamId: number | null;
  awayTeamId: number | null;
  venueId: number | null;
  venueName: string | null;
  gameType: GameType;
  gameNumber: string | null;
  problems: string[];
  warnings: string[];
}

const HOME = ['home', 'home_team', 'host'];
const AWAY = ['away', 'away_team', 'visitor', 'visitors', 'visiting_team', 'guest'];
const pick = (row: Record<string, string>, keys: string[]) => {
  for (const k of keys) if (row[k] != null && row[k].trim() !== '') return row[k].trim();
  return '';
};

/** Read a schedule spreadsheet: home, away (or visitor), date, time, venue, type, game number. */
export async function planScheduleImport(league: League, season: SeasonRow, text: string, defaultType: GameType): Promise<{ rows: ImportGameRow[]; error?: string }> {
  const table = parseCsv(text);
  if (table.length < 2) return { rows: [], error: 'Paste the schedule with a heading row, then one game per row.' };
  const head = table[0].map(headerKey);
  if (!head.some(h => HOME.includes(h)) || !head.some(h => AWAY.includes(h)) || !head.includes('date')) {
    return { rows: [], error: `The first row needs the headings Home, Away (or Visitor) and Date. It has: ${table[0].filter(Boolean).join(', ') || 'nothing'}.` };
  }
  const [teamRows, venueRows] = await Promise.all([
    db.select().from(teams).where(eq(teams.leagueId, league.id)),
    db.select({ id: venues.id, name: venues.name }).from(venues).where(eq(venues.leagueId, league.id)),
  ]);
  const findTeam = teamFinder(teamRows);
  const findVenue = venueFinder(venueRows);
  const out: ImportGameRow[] = [];
  for (let i = 1; i < table.length; i++) {
    const cells = table[i];
    if (cells.every(c => !String(c).trim())) continue;
    const row: Record<string, string> = {};
    head.forEach((h, j) => {
      if (h && row[h] == null) row[h] = String(cells[j] ?? '');
    });
    const r: ImportGameRow = { line: i + 1, ok: false, date: null, time: null, homeTeamId: null, awayTeamId: null, venueId: null, venueName: null, gameType: defaultType, gameNumber: null, problems: [], warnings: [] };
    out.push(r);
    const homeText = pick(row, HOME);
    const awayText = pick(row, AWAY);
    const home = homeText ? findTeam(homeText) : null;
    const away = awayText ? findTeam(awayText) : null;
    if (!home) r.problems.push(homeText ? `No team called “${homeText}”.` : 'No home team.');
    if (!away) r.problems.push(awayText ? `No team called “${awayText}”.` : 'No visitor.');
    if (home && away && home.id === away.id) r.problems.push('A team can’t play itself.');
    r.homeTeamId = home?.id ?? null;
    r.awayTeamId = away?.id ?? null;
    const dateText = pick(row, ['date', 'day']);
    r.date = readDay(dateText);
    if (!r.date) r.problems.push(dateText ? `“${dateText}” isn’t a date (write 2026-10-03).` : 'No date.');
    try {
      r.time = parseClock(pick(row, ['time', 'start', 'start_time', 'puck_drop'])) ?? null;
    } catch (err) {
      if (err instanceof TimeError) r.problems.push(err.message);
      else throw err;
    }
    const venueText = pick(row, ['venue', 'arena', 'rink', 'location']);
    if (venueText) {
      const v = findVenue(venueText);
      if (v) r.venueId = v.id;
      else {
        r.venueName = venueText.slice(0, 120);
        r.warnings.push(`“${venueText}” isn’t one of the league’s venues: it’s kept as written.`);
      }
    } else if (home) r.venueId = home.homeVenueId ?? null;
    const typeText = fold(pick(row, ['type', 'game_type']));
    if (typeText) {
      if (typeText.startsWith('reg')) r.gameType = 'regular';
      else if (typeText.startsWith('play') || typeText === 'po') r.gameType = 'playoff';
      else if (typeText.startsWith('ex') || typeText.startsWith('pre')) r.gameType = 'exhibition';
      else r.warnings.push(`Type “${typeText}” wasn’t understood: imported as ${defaultType}.`);
    }
    r.gameNumber = pick(row, ['game', 'number', 'game_number', 'game_no', 'no', '#']).slice(0, 20) || null;
    if (season.startDate && r.date && r.date < addDays(season.startDate, -120)) r.warnings.push('Long before the season starts.');
  }
  // games already there, and two games of a team on one day in the file
  const dates = [...new Set(out.map(r => r.date).filter((d): d is string => !!d))];
  const there = dates.length
    ? await db.select({ date: games.date, homeTeamId: games.homeTeamId, awayTeamId: games.awayTeamId }).from(games)
      .where(and(eq(games.leagueId, league.id), inArray(games.date, dates), ne(games.status, 'cancelled')))
    : [];
  const sameDay = new Map<string, number>();
  for (const r of out) {
    if (r.problems.length || !r.date) continue;
    if (there.some(g => g.date === r.date && g.homeTeamId === r.homeTeamId && g.awayTeamId === r.awayTeamId)) {
      r.problems.push('Already on the schedule.');
      continue;
    }
    for (const t of [r.homeTeamId!, r.awayTeamId!]) {
      const k = `${r.date}:${t}`;
      sameDay.set(k, (sameDay.get(k) || 0) + 1);
      if (there.some(g => g.date === r.date && (g.homeTeamId === t || g.awayTeamId === t))) r.warnings.push('A team already plays that day.');
    }
  }
  for (const r of out) {
    if (!r.problems.length && r.date && [r.homeTeamId!, r.awayTeamId!].some(t => (sameDay.get(`${r.date}:${t}`) || 0) > 1)) {
      r.warnings.push('A team plays twice that day in the file.');
    }
    r.warnings = [...new Set(r.warnings)];
    r.ok = !r.problems.length;
  }
  return { rows: out };
}

/** Create the importable rows in one transaction. */
export async function applyScheduleImport(o: Office, season: SeasonRow, rows: ImportGameRow[]): Promise<number> {
  const ok = rows.filter(r => r.ok);
  if (!ok.length) return 0;
  const ids = await withActor(await actorFor(o, 'schedule/import'), async tx => {
    const res = await tx.insert(games).values(ok.map(r => ({
      leagueId: o.league.id, seasonId: season.id, gameType: r.gameType, gameNumber: r.gameNumber, date: r.date!, time: r.time,
      startsAt: zonedToUtc(r.date!, r.time, o.league.timezone), homeTeamId: r.homeTeamId!, awayTeamId: r.awayTeamId!, venueId: r.venueId, venueName: r.venueName,
    }))).returning({ id: games.id });
    return res.map(x => x.id);
  });
  invalidateLeague(o.league.id);
  await publish([`league:${o.league.id}`], 'schedule', { leagueId: o.league.id, seasonId: season.id, created: ids.length }).catch(() => {});
  for (const id of ids) await emitGameEvent({ kind: 'scheduled', gameId: id, leagueId: o.league.id, actorId: o.viewer.id }).catch(() => {});
  return ids.length;
}

// ---------------------------------------------------------------------------------------------
// Home dates
// ---------------------------------------------------------------------------------------------

export type HomeDateRow = typeof homeDates.$inferSelect;

/** Every given weekday between two dates, minus skipped dates. */
export function weeklyDates(weekday: number, from: string, to: string, skip: string[] = []): string[] {
  if (!isIsoDay(from) || !isIsoDay(to) || to < from) return [];
  const s = new Set(skip);
  const out: string[] = [];
  let d = from;
  while (dayOfWeek(d) !== weekday) d = addDays(d, 1);
  for (; d <= to && out.length < 200; d = addDays(d, 7)) if (!s.has(d)) out.push(d);
  return out;
}

export function homeDatesFor(leagueId: number, seasonId: number): Promise<HomeDateRow[]> {
  return db.select().from(homeDates).where(and(eq(homeDates.leagueId, leagueId), eq(homeDates.seasonId, seasonId))).orderBy(asc(homeDates.date), asc(homeDates.time));
}

/** Add home dates (a date already there gets the new time and place). */
export async function addHomeDates(o: Office, seasonId: number, teamId: number, rows: { date: string; time: string | null; venueName: string | null; notes?: string | null; opponentId?: number | null }[]): Promise<number> {
  if (!rows.length) return 0;
  await withActor(await actorFor(o, 'schedule/home-dates'), async tx => {
    for (let i = 0; i < rows.length; i += 200) {
      await tx.insert(homeDates).values(rows.slice(i, i + 200).map(r => ({
        leagueId: o.league.id, seasonId, teamId, date: r.date, time: r.time, venueName: r.venueName, notes: r.notes ?? null, opponentId: r.opponentId ?? null,
      }))).onConflictDoUpdate({
        target: [homeDates.seasonId, homeDates.teamId, homeDates.date],
        set: { time: sql`excluded.time`, venueName: sql`excluded.venue_name`, notes: sql`coalesce(excluded.notes, ${homeDates.notes})`, opponentId: sql`coalesce(excluded.opponent_id, ${homeDates.opponentId})` },
      });
    }
  });
  return rows.length;
}

export interface HomeDateSummary {
  teamId: number;
  have: number;
  need: TeamNeed | undefined;
  state: 'none' | 'short' | 'extra' | 'ok';
}

/** Home dates against the home games the matchups need, per team. */
export function homeDateSummary(teamList: GenTeam[], dates: { teamId: number }[], matchups: Matchups): HomeDateSummary[] {
  const needs = teamNeeds(teamList, matchups);
  return teamList.map(t => {
    const have = dates.filter(d => d.teamId === t.id).length;
    const need = needs.get(t.id);
    const state = !have ? 'none' : need && have < need.homeMin ? 'short' : need && have > need.homeMax + 2 ? 'extra' : 'ok';
    return { teamId: t.id, have, need, state };
  });
}

/** Read a home dates spreadsheet: team, date, time, venue, opponent, notes. */
export async function planHomeDatesImport(leagueId: number, text: string): Promise<{ rows: { line: number; teamId: number | null; date: string | null; time: string | null; venueName: string | null; opponentId: number | null; notes: string | null; problems: string[] }[]; error?: string }> {
  const table = parseCsv(text);
  if (table.length < 2) return { rows: [], error: 'Paste the home dates with a heading row, then one date per row.' };
  const head = table[0].map(headerKey);
  if (!head.includes('team') || !head.includes('date')) return { rows: [], error: 'The first row needs the headings Team and Date (and, if you like, Time, Venue, Opponent, Notes).' };
  const teamRows = await db.select().from(teams).where(eq(teams.leagueId, leagueId));
  const find = teamFinder(teamRows);
  const rows = [];
  for (let i = 1; i < table.length; i++) {
    const cells = table[i];
    if (cells.every(c => !String(c).trim())) continue;
    const row: Record<string, string> = {};
    head.forEach((h, j) => {
      if (h && row[h] == null) row[h] = String(cells[j] ?? '');
    });
    const problems: string[] = [];
    const team = row.team?.trim() ? find(row.team) : null;
    if (!team) problems.push(row.team?.trim() ? `No team called “${row.team.trim()}”.` : 'No team.');
    const date = readDay(row.date);
    if (!date) problems.push(row.date?.trim() ? `“${row.date.trim()}” isn’t a date.` : 'No date.');
    let time: string | null = null;
    try {
      time = parseClock(row.time) ?? null;
    } catch (err) {
      if (err instanceof TimeError) problems.push(err.message);
      else throw err;
    }
    const oppText = pick(row, ['opponent', 'visitor', 'away', 'vs']);
    const opp = oppText ? find(oppText) : null;
    if (oppText && !opp) problems.push(`No team called “${oppText}”.`);
    rows.push({
      line: i + 1, teamId: team?.id ?? null, date, time, venueName: pick(row, ['venue', 'arena', 'rink']).slice(0, 120) || null,
      opponentId: opp?.id ?? null, notes: (row.notes || '').trim().slice(0, 200) || null, problems,
    });
  }
  return { rows };
}
