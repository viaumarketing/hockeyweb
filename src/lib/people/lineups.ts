// Lineups the teams send before their games (settings.lineups, Office → Lineups; saved in
// lineup_submissions): the games a person sends lineups for, the form to send one (the team's
// season roster with who is suspended, AP games and the league's limits on the players dressed),
// and saving it. The scoring console offers a sent lineup to the scorekeeper (scoring/server.ts).
// The rules for what a lineup holds and when it locks are in scoring/submissions.ts.
import 'server-only';
import { and, asc, eq, gte, inArray, lte, ne, or } from 'drizzle-orm';
import { db } from '@/db';
import { games, lineupSubmissions, teams, venues } from '@/db/schema';
import type { LineupPlayer } from '@/db/schema/types';
import { addDays, todayIn } from '@/lib/dates';
import { apGamesPlayed, apGamesText } from '@/lib/hockey/ap-games';
import type { RosterProblem } from '@/lib/hockey/roster-rules';
import type { League } from '@/lib/leagues';
import { publish, tickerOf } from '@/lib/live/publish';
import { audited, type Office } from '@/lib/people/context';
import { loadContext, loadDefaultStarters, loadSheet, userNames, type GameRow } from '@/lib/scoring/server';
import {
  checkLineup, lineupLock, lineupSettings, type LineupDraft, type LineupLock, type LineupSettings, type PickPlayer,
} from '@/lib/scoring/submissions';
import type { SheetLineupRules } from '@/lib/scoring/types';

/** How far ahead the list of games goes. */
export const LINEUP_DAYS = 14;

const OFF_ROSTER = ['released', 'traded', 'off'];

export interface LineupTeam {
  id: number;
  city: string;
  name: string;
  abbr: string;
  primaryColor: string;
  secondaryColor: string;
  logoKey: string | null;
}

export interface SentLineup {
  players: LineupPlayer[];
  note: string | null;
  by: string;
  at: Date;
  appliedAt: Date | null;
  appliedBy: string | null;
}

export interface LineupSide {
  team: LineupTeam;
  sent: SentLineup | null;
  lock: LineupLock;
}

export interface LineupGame {
  id: number;
  date: string;
  time: string | null;
  status: string;
  gameNumber: string | null;
  venueName: string | null;
  home: LineupTeam;
  away: LineupTeam;
  /** the teams this person sends lineups for in this game, away team first */
  sides: LineupSide[];
}

export function leagueLineups(league: Pick<League, 'settings'>): LineupSettings {
  return lineupSettings(league.settings?.lineups);
}

/** A game as the lock rules see it: its start only when it has a start time. */
function lockGame(g: Pick<GameRow, 'status' | 'time' | 'startsAt' | 'date'>, today: string) {
  return { status: g.status, startsAt: g.time && g.startsAt ? g.startsAt.getTime() : null, dayPassed: String(g.date) < today };
}

async function sentFor(gameIds: number[]): Promise<Map<string, SentLineup>> {
  const out = new Map<string, SentLineup>();
  if (!gameIds.length) return out;
  const rows = await db.select().from(lineupSubmissions).where(inArray(lineupSubmissions.gameId, gameIds));
  const names = await userNames(db, rows.flatMap(r => [r.submittedBy, r.appliedBy]));
  for (const r of rows) {
    out.set(`${r.gameId}:${r.teamId}`, {
      players: r.players ?? [],
      note: r.note,
      by: (r.submittedBy && names.get(r.submittedBy)) || 'the team manager',
      at: r.submittedAt,
      appliedAt: r.appliedAt,
      appliedBy: r.appliedAt ? (r.appliedBy && names.get(r.appliedBy)) || 'the scorekeeper' : null,
    });
  }
  return out;
}

/** The games in the next two weeks for these teams ('all': every team), with each team's lineup. */
export async function lineupGames(league: League, teamIds: number[] | 'all', now = Date.now()): Promise<LineupGame[]> {
  if (teamIds !== 'all' && !teamIds.length) return [];
  const today = todayIn(league.timezone, now);
  const rows = await db.select({
    id: games.id, date: games.date, time: games.time, startsAt: games.startsAt, status: games.status, gameNumber: games.gameNumber,
    venueName: games.venueName, venue: venues.name, homeTeamId: games.homeTeamId, awayTeamId: games.awayTeamId,
  }).from(games).leftJoin(venues, eq(venues.id, games.venueId))
    .where(and(
      eq(games.leagueId, league.id), gte(games.date, today), lte(games.date, addDays(today, LINEUP_DAYS)), ne(games.status, 'cancelled'),
      teamIds === 'all' ? undefined : or(inArray(games.homeTeamId, teamIds), inArray(games.awayTeamId, teamIds)),
    ))
    .orderBy(asc(games.date), asc(games.time), asc(games.id))
    .limit(300);
  if (!rows.length) return [];
  const teamRows = await db.select({
    id: teams.id, city: teams.city, name: teams.name, abbr: teams.abbr, primaryColor: teams.primaryColor, secondaryColor: teams.secondaryColor, logoKey: teams.logoKey,
  }).from(teams).where(inArray(teams.id, [...new Set(rows.flatMap(r => [r.homeTeamId, r.awayTeamId]))]));
  const team = (id: number): LineupTeam => teamRows.find(t => t.id === id)
    ?? { id, city: '', name: 'Team', abbr: 'TBD', primaryColor: '#334155', secondaryColor: '#94a3b8', logoKey: null };
  const sent = await sentFor(rows.map(r => r.id));
  const { lockMinutes } = leagueLineups(league);
  return rows.map(r => {
    const mine = [r.awayTeamId, r.homeTeamId].filter(id => teamIds === 'all' || teamIds.includes(id));
    return {
      id: r.id, date: String(r.date), time: r.time ? String(r.time).slice(0, 5) : null, status: r.status, gameNumber: r.gameNumber,
      venueName: r.venueName || r.venue || null, home: team(r.homeTeamId), away: team(r.awayTeamId),
      sides: mine.map(id => {
        const s = sent.get(`${r.id}:${id}`) ?? null;
        return { team: team(id), sent: s, lock: lineupLock(lockGame(r, today), s?.appliedAt?.getTime() ?? null, lockMinutes, now) };
      }),
    };
  });
}

/** A player on the form: the roster's player with their number, letter and AP games. */
export interface FormPlayer extends PickPlayer {
  /** the roster's C or A */
  letter: 'C' | 'A' | null;
  /** "3 of 5 AP games" for an affiliate player */
  apText: string | null;
}

export interface LineupForm {
  game: { id: number; date: string; time: string | null; status: string; gameNumber: string | null; venueName: string | null };
  team: LineupTeam;
  opponent: LineupTeam;
  home: boolean;
  players: FormPlayer[];
  limits: SheetLineupRules;
  sent: SentLineup | null;
  /** the lineup the form starts from: the one sent, else the usual one */
  start: LineupDraft;
  lock: LineupLock;
  settings: LineupSettings;
}

const letterOf = (v: string | null | undefined): 'C' | 'A' | null => (v === 'C' || v === 'A' ? v : null);

/** The form to send a team's lineup for a game (null: not a game of this league, or the team isn't in it). */
export async function lineupForm(league: League, gameId: number, teamId: number, now = Date.now()): Promise<LineupForm | null> {
  const loaded = await loadSheet(db, gameId);
  if (!loaded || loaded.row.leagueId !== league.id) return null;
  const { row, sheet } = loaded;
  if (teamId !== row.homeTeamId && teamId !== row.awayTeamId) return null;
  const [ctx, teamRows, venue, sent, ap] = await Promise.all([
    loadContext(db, row, sheet),
    db.select({
      id: teams.id, city: teams.city, name: teams.name, abbr: teams.abbr, primaryColor: teams.primaryColor, secondaryColor: teams.secondaryColor, logoKey: teams.logoKey,
    }).from(teams).where(inArray(teams.id, [row.homeTeamId, row.awayTeamId])),
    row.venueId ? db.select({ name: venues.name }).from(venues).where(eq(venues.id, row.venueId)).limit(1) : Promise.resolve([] as { name: string }[]),
    sentFor([row.id]).then(m => m.get(`${row.id}:${teamId}`) ?? null),
    apGamesPlayed(db, { seasonId: row.seasonId, teamIds: [teamId], excludeGameId: row.id }),
  ]);
  const team = (id: number): LineupTeam => teamRows.find(t => t.id === id)
    ?? { id, city: '', name: 'Team', abbr: 'TBD', primaryColor: '#334155', secondaryColor: '#94a3b8', logoKey: null };
  const apLimit = league.rules.apGameLimit;
  const players: FormPlayer[] = ctx.roster
    .filter(r => r.teamId === teamId && !OFF_ROSTER.includes(r.status))
    .map(r => ({
      playerId: r.playerId, firstName: r.firstName, lastName: r.lastName, position: r.position, number: r.number, status: r.status,
      suspended: r.suspended, birthdate: r.birthdate ?? null, isImport: !!r.isImport, letter: letterOf(r.letter),
      apText: r.status === 'ap' ? apGamesText(ap.get(`${teamId}:${r.playerId}`) ?? 0, apLimit) : null,
    }));
  const today = todayIn(league.timezone, now);
  const settings = leagueLineups(league);
  let start: LineupDraft;
  if (sent) {
    const known = new Set(players.map(p => p.playerId));
    const list = sent.players.filter(p => known.has(p.playerId));
    start = {
      players: list.map(p => ({ playerId: p.playerId, number: p.number ?? null, letter: letterOf(p.letter) })),
      starterId: list.find(p => p.starter)?.playerId ?? null,
      note: sent.note,
    };
  } else {
    // the usual lineup: the active players, with their roster numbers and letters, and the usual starting goalie
    const usual = players.filter(p => p.status === 'active' && !p.suspended);
    const starters = await loadDefaultStarters(db, row, ctx.roster);
    start = {
      players: usual.map(p => ({ playerId: p.playerId, number: p.number, letter: p.position === 'G' ? null : p.letter })),
      starterId: starters[teamId] ?? null,
      note: null,
    };
  }
  return {
    game: {
      id: row.id, date: String(row.date), time: row.time ? String(row.time).slice(0, 5) : null, status: row.status, gameNumber: row.gameNumber,
      venueName: row.venueName || venue[0]?.name || null,
    },
    team: team(teamId),
    opponent: team(teamId === row.homeTeamId ? row.awayTeamId : row.homeTeamId),
    home: teamId === row.homeTeamId,
    players,
    limits: ctx.rules.lineup ?? { limits: league.rules.roster, startYear: new Date(now).getFullYear() },
    sent,
    start,
    lock: lineupLock(lockGame(row, today), sent?.appliedAt?.getTime() ?? null, settings.lockMinutes, now),
    settings,
  };
}

export class LineupError extends Error {}

/**
 * Save a team's lineup for a game, replacing one sent before (the change history keeps both). The
 * game row is locked while it saves, so it can't cross the scorekeeper putting the lineup on the
 * game sheet. Refused once the lineup is locked, or when it doesn't hold up (checkLineup).
 */
export async function saveLineup(
  o: Office, gameId: number, teamId: number, draft: LineupDraft, now = Date.now(),
): Promise<{ problems: RosterProblem[]; replaced: boolean; players: number }> {
  const settings = leagueLineups(o.league);
  if (!settings.teams) throw new LineupError('Team lineups are off. The league office turns them on under Lineups.');
  const out = await audited(o, 'lineups', async tx => {
    const loaded = await loadSheet(tx, gameId, true);
    if (!loaded || loaded.row.leagueId !== o.league.id) throw new LineupError('That game was not found.');
    const { row, sheet } = loaded;
    if (teamId !== row.homeTeamId && teamId !== row.awayTeamId) throw new LineupError('That team doesn’t play in this game.');
    const [was] = await tx.select({ appliedAt: lineupSubmissions.appliedAt }).from(lineupSubmissions)
      .where(and(eq(lineupSubmissions.gameId, gameId), eq(lineupSubmissions.teamId, teamId))).limit(1).for('update');
    const lock = lineupLock(lockGame(row, todayIn(o.league.timezone, now)), was?.appliedAt?.getTime() ?? null, settings.lockMinutes, now);
    if (lock.locked) throw new LineupError(lock.reason ?? 'This lineup is locked.');
    const ctx = await loadContext(tx, row, sheet);
    const roster: PickPlayer[] = ctx.roster.filter(r => r.teamId === teamId && r.status !== 'off').map(r => ({
      playerId: r.playerId, firstName: r.firstName, lastName: r.lastName, position: r.position, number: r.number, status: r.status,
      suspended: r.suspended, birthdate: r.birthdate ?? null, isImport: !!r.isImport,
    }));
    const check = checkLineup(draft, roster, ctx.rules.lineup ?? { limits: o.league.rules.roster, startYear: new Date(now).getFullYear() });
    if (check.errors.length) throw new LineupError(check.errors.join(' '));
    const vals = { players: check.players, note: check.note, submittedBy: o.viewer.id, submittedAt: new Date(now), appliedAt: null, appliedBy: null };
    await tx.insert(lineupSubmissions).values({ gameId, teamId, leagueId: o.league.id, ...vals })
      .onConflictDoUpdate({ target: [lineupSubmissions.gameId, lineupSubmissions.teamId], set: vals });
    return { problems: check.problems, replaced: !!was, players: check.players.length, row };
  });
  // open scorekeeping consoles load it (the game itself is as it was: a 'game' message with change 'lineup')
  await publish([`game:${gameId}`], 'game', { ...tickerOf(out.row), change: 'lineup', teamId })
    .catch(err => console.error('[lineups] live update failed:', (err as Error).message));
  return { problems: out.problems, replaced: out.replaced, players: out.players };
}
