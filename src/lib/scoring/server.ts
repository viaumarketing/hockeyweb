// The scoring console on the server (route handlers, pages and jobs only). A command is checked
// and applied in one transaction: the game row is locked, the device's request id is recorded (a
// repeat is answered without saving twice), the sheet is loaded, the reducer runs (the same code
// the console ran to show the change at once) and only what changed is saved, with the game's
// version bumped. After the commit, live pages, caches and the modules that act on game events
// (alerts, recaps) hear about it.
import { and, asc, eq, inArray, isNotNull, isNull, lt, ne, notInArray, sql } from 'drizzle-orm';
import { db, type Executor } from '@/db';
import { type Actor, inTx, withActor } from '@/db/actor';
import {
  consoleRequests, gameEvents, gameLineups, gameOfficials, gamePlayerStats, games, gameShots, gameSignoffs, goalOnIce,
  leagues, lineupSubmissions, officials, penaltyClasses, penaltyLinks, penaltyTypes, players, rosterEntries, rosterMoves, seasons,
  shootoutAttempts, shotLocations, staff, teams, users, venues,
} from '@/db/schema';
import {
  canScoreGame, displayName, isLeagueAdmin, isLeagueStaff, isPlatformAdmin, managedTeamIds, roleLabel, rolesIn, type Viewer,
} from '@/lib/auth/permissions';
import { invalidate, invalidateLeague, scopes } from '@/lib/cache';
import { todayIn } from '@/lib/dates';
import { emitGameEvent } from '@/lib/game-events';
import { apGamesPlayed } from '@/lib/hockey/ap-games';
import { seasonStartYear } from '@/lib/hockey/roster-rules';
import { type ResolvedSettings, resolveSettings } from '@/lib/hockey/settings';
import { TRACKED_INPUTS, type TrackedInput, trackedInputs } from '@/lib/hockey/stat-catalog';
import { publishGame } from '@/lib/live/publish';
import { fileIncidentReport, leagueToday, queueIncidentAlert, ReportError, reportLockFor, reportsForGame } from '@/lib/people/reports';
import { fold, playerSearchName } from '@/lib/text';
import type { Command, CommandOf } from './commands';
import { suspendedForGame, suspensionsInGame } from './hooks';
import { applyCommand, CommandError, cleanNumber } from './reducer';
import { lineupLock, lineupSettings } from './submissions';
import { periodLengths } from './time';
import {
  type ChangeKind, type ConsoleReport, type ConsoleState, type ConsoleSubmission, type ConsoleTeam, type Effect, type FinalType,
  type LineupRow, type OnIceRow, type PlayerStatRow, type RosterPlayer, type Sheet, type SheetEvent, type SheetGame, type SheetRules,
  type ShootoutRow, type ShotRow, type ShotSpot, type SignoffRow, type SignSide, SPOT_KINDS, type SpotKind,
} from './types';

export type GameRow = typeof games.$inferSelect;

const EVENT_TYPES = ['goal', 'penalty', 'goalie', 'timeout'] as const;
const OFF_TEAM = ['released', 'traded'];

type Thunks<T extends unknown[]> = { [K in keyof T]: () => Promise<T[K]> };

/** Run queries side by side on the pool; one after another in a transaction (one connection). */
async function gather<T extends unknown[]>(ex: Executor, ...fns: Thunks<T>): Promise<T> {
  if (ex === db) return Promise.all(fns.map(f => f())) as Promise<T>;
  const out: unknown[] = [];
  for (const f of fns) out.push(await f());
  return out as T;
}

// ---------------------------------------------------------------------------------------------
// Who may use the console
// ---------------------------------------------------------------------------------------------

/**
 * full: scores the game (canScoreGame). signoff: a team manager whose game is final, signing the
 * game sheet before the referee does. null: neither.
 */
export function consoleAccess(v: Viewer | null | undefined, g: Pick<GameRow, 'leagueId' | 'homeTeamId' | 'awayTeamId' | 'status' | 'officialAt'>): 'full' | 'signoff' | null {
  if (!v) return null;
  if (canScoreGame(v, g)) return 'full';
  const mine = managedTeamIds(v, g.leagueId);
  if (g.status === 'final' && !g.officialAt && (mine.includes(g.homeTeamId) || mine.includes(g.awayTeamId))) return 'signoff';
  return null;
}

/**
 * May send an incident report about the game from the console: the league office, a scorekeeper,
 * or a manager of either team. A report doesn't change the game sheet, so it still goes through
 * after the referee signed (the officials often write it once the sheet is signed).
 */
export function canReportGame(v: Viewer, g: Pick<GameRow, 'leagueId' | 'homeTeamId' | 'awayTeamId'>): boolean {
  if (isLeagueAdmin(v, g.leagueId) || rolesIn(v, g.leagueId).includes('scorekeeper')) return true;
  const mine = managedTeamIds(v, g.leagueId);
  return mine.includes(g.homeTeamId) || mine.includes(g.awayTeamId);
}

/** Why this person may not run this command on this game (null: they may). */
function deniedReason(v: Viewer | null, row: GameRow, cmd: Command): string | null {
  if (!v) return null; // the platform itself (the demo simulator)
  if (cmd.type === 'report.file') return canReportGame(v, row) ? null : "Your account can't send a report about this game.";
  const access = consoleAccess(v, row);
  if (!access) {
    return row.officialAt
      ? 'The referee signed this game sheet: only the league office can change it now.'
      : "Your account can't score this game.";
  }
  if (access === 'signoff') {
    if (cmd.type !== 'signoff' && cmd.type !== 'signoff.remove') return 'This game is final: you can sign the game sheet.';
    // a team manager signs for their own team, never for the other team or the referee
    const mine = managedTeamIds(v, row.leagueId);
    const team = cmd.side === 'home' ? row.homeTeamId : cmd.side === 'away' ? row.awayTeamId : null;
    if (!team || !mine.includes(team)) return 'You can sign the game sheet for your own team.';
  }
  const office = isLeagueAdmin(v, row.leagueId);
  const keeper = rolesIn(v, row.leagueId).includes('scorekeeper');
  if (cmd.type === 'game.reopen' && !office && !keeper) return 'Only the league office or a scorekeeper can reopen a final game.';
  if (cmd.type === 'roster.add' && !office && !keeper && !managedTeamIds(v, row.leagueId).includes(cmd.teamId)) {
    return "Only the league office, a scorekeeper or the team's manager can add a player to the team.";
  }
  return null;
}

// ---------------------------------------------------------------------------------------------
// Loading the sheet and what it is checked against
// ---------------------------------------------------------------------------------------------

function toSheetGame(r: GameRow): SheetGame {
  return {
    id: r.id,
    leagueId: r.leagueId,
    seasonId: r.seasonId,
    gameType: r.gameType,
    status: r.status,
    period: r.period ?? 0,
    intermission: !!r.intermission,
    clockMode: r.clockMode === 'arena' ? 'arena' : 'run',
    clockRemainingMs: r.clockRemainingMs,
    clockRunning: !!r.clockRunning,
    clockStartedAt: r.clockStartedAt ? r.clockStartedAt.getTime() : null,
    homeTeamId: r.homeTeamId,
    awayTeamId: r.awayTeamId,
    homeScore: r.homeScore ?? 0,
    awayScore: r.awayScore ?? 0,
    finalType: r.finalType === 'REG' || r.finalType === 'OT' || r.finalType === 'SO' ? (r.finalType as FinalType) : null,
    soWinnerTeamId: r.soWinnerTeamId,
    attendance: r.attendance,
    notes: r.notes,
    officials: r.officials,
    star1Id: r.star1Id,
    star2Id: r.star2Id,
    star3Id: r.star3Id,
    officialAt: r.officialAt ? r.officialAt.getTime() : null,
    version: r.version,
  };
}

/** A game's sheet, as saved. lock: hold the game row until the transaction ends. */
export async function loadSheet(ex: Executor, gameId: number, lock = false): Promise<{ row: GameRow; sheet: Sheet } | null> {
  const q = ex.select().from(games).where(eq(games.id, gameId)).limit(1);
  const [row] = lock ? await q.for('update') : await q;
  if (!row) return null;
  const [ev, oi, sh, lu, ps, so, sg, sp] = await gather(ex,
    () => ex.select().from(gameEvents)
      .where(and(eq(gameEvents.gameId, gameId), inArray(gameEvents.type, [...EVENT_TYPES])))
      .orderBy(asc(gameEvents.period), asc(gameEvents.elapsed), asc(gameEvents.id)),
    () => ex.select({ eventId: goalOnIce.eventId, teamId: goalOnIce.teamId, playerId: goalOnIce.playerId })
      .from(goalOnIce).innerJoin(gameEvents, eq(gameEvents.id, goalOnIce.eventId))
      .where(eq(gameEvents.gameId, gameId)),
    () => ex.select({ teamId: gameShots.teamId, period: gameShots.period, shots: gameShots.shots })
      .from(gameShots).where(eq(gameShots.gameId, gameId)).orderBy(asc(gameShots.period), asc(gameShots.teamId)),
    () => ex.select({ teamId: gameLineups.teamId, playerId: gameLineups.playerId, number: gameLineups.number, starter: gameLineups.starter })
      .from(gameLineups).where(eq(gameLineups.gameId, gameId)),
    () => ex.select({
      playerId: gamePlayerStats.playerId, teamId: gamePlayerStats.teamId, shots: gamePlayerStats.shots, toiSeconds: gamePlayerStats.toiSeconds,
      hits: gamePlayerStats.hits, blocks: gamePlayerStats.blocks, faceoffsWon: gamePlayerStats.faceoffsWon, faceoffsLost: gamePlayerStats.faceoffsLost,
      takeaways: gamePlayerStats.takeaways, giveaways: gamePlayerStats.giveaways,
    }).from(gamePlayerStats).where(eq(gamePlayerStats.gameId, gameId)),
    () => ex.select().from(shootoutAttempts).where(eq(shootoutAttempts.gameId, gameId))
      .orderBy(asc(shootoutAttempts.round), asc(shootoutAttempts.id)),
    () => ex.select().from(gameSignoffs).where(eq(gameSignoffs.gameId, gameId)),
    () => ex.select({
      id: shotLocations.id, teamId: shotLocations.teamId, playerId: shotLocations.playerId, eventId: shotLocations.eventId,
      period: shotLocations.period, elapsed: shotLocations.elapsed, x: shotLocations.x, y: shotLocations.y, kind: shotLocations.kind,
    }).from(shotLocations).where(eq(shotLocations.gameId, gameId)).orderBy(asc(shotLocations.id)),
  );
  const sheet: Sheet = {
    game: toSheetGame(row),
    events: ev.map((e): SheetEvent => ({
      id: e.id,
      type: e.type as SheetEvent['type'],
      teamId: e.teamId,
      period: e.period,
      elapsed: e.elapsed,
      playerId: e.playerId,
      assist1Id: e.assist1Id,
      assist2Id: e.assist2Id,
      strength: (e.strength as SheetEvent['strength']) ?? null,
      penaltyClassId: e.penaltyClassId,
      infraction: e.infraction,
      pim: e.pim,
      servedById: e.servedById,
      linkedToId: e.linkedToId,
      note: e.note,
    })),
    onIce: oi,
    shots: sh,
    lineup: lu,
    pstats: ps,
    shootout: so.map((s): ShootoutRow => ({ id: s.id, teamId: s.teamId, round: s.round, shooterId: s.shooterId, goalieId: s.goalieId, scored: s.scored })),
    signoffs: sg
      .filter(s => s.side === 'away' || s.side === 'home' || s.side === 'referee')
      .map((s): SignoffRow => ({ side: s.side as SignSide, name: s.name, title: s.title, signature: s.signature, signedAt: s.signedAt.getTime() })),
    spots: sp
      .filter(s => (SPOT_KINDS as string[]).includes(s.kind))
      .map((s): ShotSpot => ({ ...s, kind: s.kind as SpotKind })),
  };
  return { row, sheet };
}

/**
 * The game's rules for the console: period lengths, shootout, the league's penalties, its roster
 * limits on the players dressed (with the season, for overage players) and whether it records where
 * shots come from.
 */
export async function loadRules(
  ex: Executor, row: Pick<GameRow, 'leagueId' | 'gameType'> & { seasonId?: number }, settings?: ResolvedSettings,
): Promise<{ rules: SheetRules; settings: ResolvedSettings }> {
  // settings.shotMap isn't part of the resolved settings: read from the league's own
  const [lg] = await ex.select({ settings: leagues.settings }).from(leagues).where(eq(leagues.id, row.leagueId)).limit(1);
  const st = settings ?? resolveSettings(lg?.settings);
  const [season] = row.seasonId
    ? await ex.select({ name: seasons.name, startDate: seasons.startDate }).from(seasons).where(eq(seasons.id, row.seasonId)).limit(1)
    : [];
  const [classes, types, links] = await gather(ex,
    () => ex.select().from(penaltyClasses).where(eq(penaltyClasses.leagueId, row.leagueId)).orderBy(asc(penaltyClasses.minutes), asc(penaltyClasses.id)),
    () => ex.select({ id: penaltyTypes.id, name: penaltyTypes.name, classId: penaltyTypes.classId, active: penaltyTypes.active })
      .from(penaltyTypes).where(eq(penaltyTypes.leagueId, row.leagueId)).orderBy(asc(penaltyTypes.name)),
    () => ex.select().from(penaltyLinks).where(eq(penaltyLinks.leagueId, row.leagueId)).orderBy(asc(penaltyLinks.id)),
  );
  const typeName = new Map(types.map(t => [t.id, t.name]));
  const inUse = new Set(classes.filter(c => c.active).map(c => c.id));
  const p = st.periods;
  return {
    settings: st,
    rules: {
      regulation: p.count,
      periodLengths: periodLengths(p.count, p.minutes, p.otMinutes, p.playoffOtMinutes, row.gameType),
      shootout: p.shootout && row.gameType !== 'playoff',
      classes: classes.map(c => ({ id: c.id, name: c.name, minutes: c.minutes, powerPlay: c.powerPlay, review: c.review, active: c.active })),
      types: types.map(t => ({ name: t.name, classId: t.classId, active: t.active })),
      stats: { inputs: trackedInputs(st.playerStats.skater), plusMinus: st.playerStats.skater.includes('pm') },
      // a length no longer in use brings nothing with it
      links: links.filter(l => inUse.has(l.addClassId)).map(l => ({
        infraction: l.typeId ? typeName.get(l.typeId) ?? null : null,
        classId: l.classId,
        addClassId: l.addClassId,
        addInfraction: l.addTypeId ? typeName.get(l.addTypeId) ?? null : null,
      })),
      lineup: { limits: st.roster, startYear: seasonStartYear(season ?? {}) },
      shotMap: lg?.settings?.shotMap === true,
    },
  };
}

const numberOrder = (n: string | null) => {
  const v = Number.parseInt(n || '', 10);
  return Number.isFinite(v) ? v : 1000;
};

/** Both teams' rosters for the game's season, and anyone else already on the sheet. */
export async function loadRoster(ex: Executor, row: GameRow, sheet: Sheet, suspended: Set<number>): Promise<RosterPlayer[]> {
  const H = row.homeTeamId;
  const A = row.awayTeamId;
  const rows = await ex.select({
    playerId: rosterEntries.playerId, teamId: rosterEntries.teamId, number: rosterEntries.number, status: rosterEntries.status,
    letter: rosterEntries.letter, firstName: players.firstName, lastName: players.lastName, position: players.position,
    birthdate: players.birthdate, isImport: players.isImport,
  }).from(rosterEntries).innerJoin(players, eq(players.id, rosterEntries.playerId))
    .where(and(eq(rosterEntries.seasonId, row.seasonId), inArray(rosterEntries.teamId, [H, A])));
  const out: RosterPlayer[] = rows.map(r => ({ ...r, suspended: suspended.has(r.playerId) || r.status === 'suspended' }));

  // players on the sheet who are on neither roster (released since, or a game imported from V1)
  const known = new Set(out.map(r => r.playerId));
  const extra = new Map<number, number>();
  const note = (pid: number | null | undefined, tid: number) => {
    if (pid && !known.has(pid) && !extra.has(pid)) extra.set(pid, tid);
  };
  for (const l of sheet.lineup) note(l.playerId, l.teamId);
  for (const e of sheet.events) for (const pid of [e.playerId, e.assist1Id, e.assist2Id, e.servedById]) note(pid, e.teamId);
  for (const s of sheet.shootout) {
    note(s.shooterId, s.teamId);
    note(s.goalieId, s.teamId === H ? A : H);
  }
  if (extra.size) {
    const ps = await ex.select({
      id: players.id, firstName: players.firstName, lastName: players.lastName, position: players.position,
      birthdate: players.birthdate, isImport: players.isImport,
    }).from(players).where(inArray(players.id, [...extra.keys()]));
    for (const p of ps) {
      out.push({
        playerId: p.id, teamId: extra.get(p.id)!, firstName: p.firstName, lastName: p.lastName,
        number: sheet.lineup.find(l => l.playerId === p.id)?.number ?? null, position: p.position, status: 'off', letter: null, suspended: false,
        birthdate: p.birthdate, isImport: p.isImport,
      });
    }
  }
  out.sort((x, y) => x.teamId - y.teamId || numberOrder(x.number) - numberOrder(y.number) || x.lastName.localeCompare(y.lastName));
  return out;
}

/** Each team's usual starting goalie: the most starts this season, then the lowest number (never a suspended one). */
export async function loadDefaultStarters(ex: Executor, row: GameRow, roster: RosterPlayer[]): Promise<Record<number, number | null>> {
  const teamIds = [row.homeTeamId, row.awayTeamId];
  const starts = await ex.select({ teamId: gameEvents.teamId, playerId: gameEvents.playerId, n: sql<number>`count(*)::int` })
    .from(gameEvents).innerJoin(games, eq(games.id, gameEvents.gameId))
    .where(and(
      eq(games.seasonId, row.seasonId), eq(gameEvents.type, 'goalie'), inArray(gameEvents.teamId, teamIds),
      eq(gameEvents.period, 1), eq(gameEvents.elapsed, 0), isNotNull(gameEvents.playerId), ne(games.id, row.id),
    ))
    .groupBy(gameEvents.teamId, gameEvents.playerId);
  const n = (tid: number, pid: number) => starts.find(s => s.teamId === tid && s.playerId === pid)?.n ?? 0;
  const out: Record<number, number | null> = {};
  for (const tid of teamIds) {
    const goalies = roster
      .filter(r => r.teamId === tid && r.position === 'G' && r.status === 'active' && !r.suspended)
      .sort((x, y) => n(tid, y.playerId) - n(tid, x.playerId) || numberOrder(x.number) - numberOrder(y.number));
    out[tid] = goalies[0]?.playerId ?? null;
  }
  return out;
}

export interface LoadedContext {
  rules: SheetRules;
  settings: ResolvedSettings;
  roster: RosterPlayer[];
  defaultStarters: Record<number, number | null>;
}

export async function loadContext(ex: Executor, row: GameRow, sheet: Sheet, opts: { starters?: boolean } = {}): Promise<LoadedContext> {
  const { rules, settings } = await loadRules(ex, row);
  const suspended = await suspendedForGame(row.leagueId, row.id);
  const roster = await loadRoster(ex, row, sheet, new Set(suspended));
  const defaultStarters = opts.starters ? await loadDefaultStarters(ex, row, roster) : {};
  return { rules, settings, roster, defaultStarters };
}

// ---------------------------------------------------------------------------------------------
// Saving what a command changed
// ---------------------------------------------------------------------------------------------

const GAME_FIELDS = [
  'status', 'period', 'intermission', 'clockMode', 'clockRemainingMs', 'clockRunning', 'homeScore', 'awayScore', 'finalType',
  'soWinnerTeamId', 'attendance', 'notes', 'officials', 'star1Id', 'star2Id', 'star3Id',
] as const;
const EVENT_FIELDS = [
  'type', 'teamId', 'period', 'elapsed', 'playerId', 'assist1Id', 'assist2Id', 'strength', 'penaltyClassId', 'infraction', 'pim',
  'servedById', 'note',
] as const;
const SPOT_FIELDS = ['teamId', 'playerId', 'eventId', 'period', 'elapsed', 'x', 'y', 'kind'] as const;

function eventValues(e: SheetEvent, real: (id: number) => number | null) {
  return {
    type: e.type, teamId: e.teamId, period: e.period, elapsed: e.elapsed, playerId: e.playerId, assist1Id: e.assist1Id,
    assist2Id: e.assist2Id, strength: e.strength, penaltyClassId: e.penaltyClassId, infraction: e.infraction, pim: e.pim,
    servedById: e.servedById, linkedToId: e.linkedToId == null ? null : real(e.linkedToId), note: e.note,
  };
}

/** The signature's person, when the typed name matches the game's referee or a team's staff. */
async function signerIds(tx: Executor, row: GameRow, s: SignoffRow): Promise<{ officialId: number | null; staffId: number | null }> {
  const name = fold(s.name).replace(/\s+/g, ' ').trim();
  if (s.side === 'referee') {
    const crew = await tx.select({ id: officials.id, first: officials.firstName, last: officials.lastName })
      .from(gameOfficials).innerJoin(officials, eq(officials.id, gameOfficials.officialId)).where(eq(gameOfficials.gameId, row.id));
    return { officialId: crew.find(o => fold(`${o.first} ${o.last}`) === name)?.id ?? null, staffId: null };
  }
  const tid = s.side === 'home' ? row.homeTeamId : row.awayTeamId;
  const people = await tx.select({ id: staff.id, name: staff.name }).from(staff).where(eq(staff.teamId, tid));
  return { officialId: null, staffId: people.find(p => fold(p.name) === name)?.id ?? null };
}

/** Save the difference between two sheets. Returns the ids rows got (temporary id → saved id). */
async function persistDiff(tx: Executor, row: GameRow, b: Sheet, a: Sheet, userId: number | null): Promise<Map<number, number>> {
  const ids = new Map<number, number>();
  const real = (id: number) => (id < 0 ? ids.get(id) ?? null : id);
  const gameId = row.id;

  // the game itself (always: its version moves on)
  const G = a.game;
  const B = b.game;
  const set: Partial<typeof games.$inferInsert> = { version: G.version };
  for (const k of GAME_FIELDS) if (G[k] !== B[k]) (set as Record<string, unknown>)[k] = G[k];
  if (G.clockStartedAt !== B.clockStartedAt) set.clockStartedAt = G.clockStartedAt == null ? null : new Date(G.clockStartedAt);
  if (G.officialAt !== B.officialAt) {
    set.officialAt = G.officialAt == null ? null : new Date(G.officialAt);
    set.officialBy = G.officialAt == null ? null : userId;
  }
  await tx.update(games).set(set).where(eq(games.id, gameId));

  // events (deleting one takes its on-ice rows with it)
  const evBefore = new Map(b.events.map(e => [e.id, e]));
  const evAfter = new Set(a.events.map(e => e.id));
  const evGone = b.events.filter(e => !evAfter.has(e.id)).map(e => e.id);
  if (evGone.length) await tx.delete(gameEvents).where(and(eq(gameEvents.gameId, gameId), inArray(gameEvents.id, evGone)));
  // new rows: a penalty that came with another goes in after it, so the other's id is known
  const fresh = a.events.filter(e => e.id < 0);
  const later = (e: SheetEvent) => e.linkedToId != null && e.linkedToId < 0;
  for (const e of [...fresh.filter(x => !later(x)), ...fresh.filter(later)]) {
    const [r] = await tx.insert(gameEvents).values({ ...eventValues(e, real), leagueId: row.leagueId, gameId, createdBy: userId }).returning({ id: gameEvents.id });
    ids.set(e.id, r.id);
  }
  for (const e of a.events) {
    if (e.id < 0) continue;
    const was = evBefore.get(e.id);
    if (was && EVENT_FIELDS.some(k => was[k] !== e[k])) {
      await tx.update(gameEvents).set(eventValues(e, real)).where(and(eq(gameEvents.id, e.id), eq(gameEvents.gameId, gameId)));
    }
  }

  // skaters on the ice for goals
  const group = (rows: OnIceRow[]) => {
    const m = new Map<number, string>();
    for (const id of new Set(rows.map(r => r.eventId))) {
      m.set(id, rows.filter(r => r.eventId === id).map(r => `${r.teamId}:${r.playerId}`).sort().join(','));
    }
    return m;
  };
  const oiBefore = group(b.onIce);
  const oiAfter = group(a.onIce);
  for (const id of new Set([...oiBefore.keys(), ...oiAfter.keys()])) {
    if (id > 0 && !evAfter.has(id)) continue;
    if ((oiBefore.get(id) ?? '') === (oiAfter.get(id) ?? '')) continue;
    const rid = real(id);
    if (!rid) continue;
    if (id > 0) await tx.delete(goalOnIce).where(eq(goalOnIce.eventId, rid));
    const rows = a.onIce.filter(r => r.eventId === id);
    if (rows.length) await tx.insert(goalOnIce).values(rows.map(r => ({ eventId: rid, teamId: r.teamId, playerId: r.playerId }))).onConflictDoNothing();
  }

  // shots by period
  const shotKey = (r: ShotRow) => `${r.teamId}:${r.period}`;
  const shBefore = new Map(b.shots.map(r => [shotKey(r), r]));
  const shAfter = new Map(a.shots.map(r => [shotKey(r), r]));
  for (const [k, r] of shAfter) {
    if (shBefore.get(k)?.shots === r.shots) continue;
    await tx.insert(gameShots).values({ gameId, teamId: r.teamId, period: r.period, shots: r.shots })
      .onConflictDoUpdate({ target: [gameShots.gameId, gameShots.teamId, gameShots.period], set: { shots: r.shots } });
  }
  for (const [k, r] of shBefore) {
    if (!shAfter.has(k)) await tx.delete(gameShots).where(and(eq(gameShots.gameId, gameId), eq(gameShots.teamId, r.teamId), eq(gameShots.period, r.period)));
  }

  // lineups
  const luBefore = new Map(b.lineup.map(r => [r.playerId, r]));
  const luAfter = new Map(a.lineup.map(r => [r.playerId, r]));
  const luGone = [...luBefore.keys()].filter(p => !luAfter.has(p));
  if (luGone.length) await tx.delete(gameLineups).where(and(eq(gameLineups.gameId, gameId), inArray(gameLineups.playerId, luGone)));
  const luNew: LineupRow[] = [];
  for (const r of luAfter.values()) {
    const was = luBefore.get(r.playerId);
    if (!was) luNew.push(r);
    else if (was.teamId !== r.teamId || was.number !== r.number || was.starter !== r.starter) {
      await tx.update(gameLineups).set({ teamId: r.teamId, number: r.number, starter: r.starter })
        .where(and(eq(gameLineups.gameId, gameId), eq(gameLineups.playerId, r.playerId)));
    }
  }
  if (luNew.length) {
    await tx.insert(gameLineups).values(luNew.map(r => ({ gameId, teamId: r.teamId, playerId: r.playerId, number: r.number, starter: r.starter })))
      .onConflictDoUpdate({
        target: [gameLineups.gameId, gameLineups.playerId],
        set: { teamId: sql`excluded.team_id`, number: sql`excluded.number`, starter: sql`excluded.starter` },
      });
  }

  // the numbers typed in for each player: shots, time on ice, hits, faceoffs, ...
  const psBefore = new Map(b.pstats.map(r => [r.playerId, r]));
  const psAfter = new Map(a.pstats.map(r => [r.playerId, r]));
  const psGone = [...psBefore.keys()].filter(p => !psAfter.has(p));
  if (psGone.length) await tx.delete(gamePlayerStats).where(and(eq(gamePlayerStats.gameId, gameId), inArray(gamePlayerStats.playerId, psGone)));
  for (const r of psAfter.values()) {
    const was: PlayerStatRow | undefined = psBefore.get(r.playerId);
    if (was && was.teamId === r.teamId && TRACKED_INPUTS.every(k => (was[k] ?? null) === (r[k] ?? null))) continue;
    const nums = Object.fromEntries(TRACKED_INPUTS.map(k => [k, r[k] ?? null])) as Pick<PlayerStatRow, TrackedInput>;
    await tx.insert(gamePlayerStats).values({ gameId, playerId: r.playerId, teamId: r.teamId, ...nums })
      .onConflictDoUpdate({
        target: [gamePlayerStats.gameId, gamePlayerStats.playerId],
        set: { teamId: r.teamId, ...nums },
      });
  }

  // shootout attempts
  const soBefore = new Map(b.shootout.map(r => [r.id, r]));
  const soAfter = new Set(a.shootout.map(r => r.id));
  const soGone = b.shootout.filter(r => !soAfter.has(r.id)).map(r => r.id);
  if (soGone.length) await tx.delete(shootoutAttempts).where(and(eq(shootoutAttempts.gameId, gameId), inArray(shootoutAttempts.id, soGone)));
  for (const r of a.shootout) {
    const vals = { teamId: r.teamId, round: r.round, shooterId: r.shooterId, goalieId: r.goalieId, scored: r.scored };
    if (r.id < 0) {
      const [x] = await tx.insert(shootoutAttempts).values({ ...vals, leagueId: row.leagueId, gameId }).returning({ id: shootoutAttempts.id });
      ids.set(r.id, x.id);
      continue;
    }
    const was = soBefore.get(r.id);
    if (was && (was.teamId !== r.teamId || was.round !== r.round || was.shooterId !== r.shooterId || was.goalieId !== r.goalieId || was.scored !== r.scored)) {
      await tx.update(shootoutAttempts).set(vals).where(and(eq(shootoutAttempts.id, r.id), eq(shootoutAttempts.gameId, gameId)));
    }
  }

  // where shots came from (after the events: a goal's spot needs its goal's saved id; deleting a
  // goal already took its spot with it)
  const spBefore = new Map((b.spots ?? []).map(r => [r.id, r]));
  const spAfter = new Set((a.spots ?? []).map(r => r.id));
  const spGone = (b.spots ?? []).filter(r => r.id > 0 && !spAfter.has(r.id)).map(r => r.id);
  if (spGone.length) await tx.delete(shotLocations).where(and(eq(shotLocations.gameId, gameId), inArray(shotLocations.id, spGone)));
  for (const r of a.spots ?? []) {
    const eventId = r.eventId == null ? null : real(r.eventId);
    if (r.eventId != null && !eventId) continue;
    const vals = { teamId: r.teamId, playerId: r.playerId, eventId, period: r.period, elapsed: r.elapsed, x: r.x, y: r.y, kind: r.kind };
    if (r.id < 0) {
      const [x] = await tx.insert(shotLocations).values({ ...vals, leagueId: row.leagueId, gameId, createdBy: userId }).returning({ id: shotLocations.id });
      ids.set(r.id, x.id);
      continue;
    }
    const was = spBefore.get(r.id);
    if (was && SPOT_FIELDS.some(k => was[k] !== r[k])) {
      await tx.update(shotLocations).set(vals).where(and(eq(shotLocations.id, r.id), eq(shotLocations.gameId, gameId)));
    }
  }

  // signatures
  const sgBefore = new Map(b.signoffs.map(r => [r.side, r]));
  const sgAfter = new Map(a.signoffs.map(r => [r.side, r]));
  const sgGone = [...sgBefore.keys()].filter(s => !sgAfter.has(s));
  if (sgGone.length) await tx.delete(gameSignoffs).where(and(eq(gameSignoffs.gameId, gameId), inArray(gameSignoffs.side, sgGone)));
  for (const r of sgAfter.values()) {
    const was = sgBefore.get(r.side);
    if (was && was.signedAt === r.signedAt && was.name === r.name && was.title === r.title && was.signature === r.signature) continue;
    const who = await signerIds(tx, row, r);
    const vals = { name: r.name, title: r.title, signature: r.signature, signedAt: new Date(r.signedAt), userId, ...who };
    await tx.insert(gameSignoffs).values({ gameId, side: r.side, ...vals })
      .onConflictDoUpdate({ target: [gameSignoffs.gameId, gameSignoffs.side], set: vals });
  }

  return ids;
}

/** The sheet with temporary ids swapped for the saved ones. */
function withSavedIds(s: Sheet, real: (id: number) => number | null): Sheet {
  return {
    ...s,
    events: s.events.map(e => ({ ...e, id: real(e.id) ?? e.id, linkedToId: e.linkedToId == null ? null : real(e.linkedToId) ?? e.linkedToId })),
    onIce: s.onIce.map(o => ({ ...o, eventId: real(o.eventId) ?? o.eventId })),
    shootout: s.shootout.map(x => ({ ...x, id: real(x.id) ?? x.id })),
    spots: s.spots?.map(x => ({ ...x, id: real(x.id) ?? x.id, eventId: x.eventId == null ? null : real(x.eventId) ?? x.eventId })),
  };
}

// ---------------------------------------------------------------------------------------------
// A player added to a team for this game
// ---------------------------------------------------------------------------------------------

const cleanName = (v: string | null | undefined) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, 60);

/**
 * Put a player on the team's roster for the season (someone already in the league, or someone
 * new), as an active player or an affiliate call-up (AP), and return the command that dresses
 * them. A player on another team's roster this season is the league office's to add: it's a move
 * between teams. A new player named like someone already in the league is added only when the
 * console says it's someone else, so nobody gets a second profile by mistake.
 */
async function addToRoster(tx: Executor, row: GameRow, c: CommandOf<'roster.add'>, viewer: Viewer | null): Promise<CommandOf<'lineup.add'>> {
  const H = row.homeTeamId;
  const A = row.awayTeamId;
  if (c.teamId !== H && c.teamId !== A) throw new CommandError('That team is not in this game');
  const opp = c.teamId === H ? A : H;
  const status = c.status === 'ap' ? 'ap' : 'active';
  const number = c.number === undefined ? undefined : cleanNumber(c.number);
  const office = !viewer || isLeagueAdmin(viewer, row.leagueId);
  let pid = c.playerId ?? 0;
  if (pid) {
    const [p] = await tx.select({ first: players.firstName, last: players.lastName }).from(players)
      .where(and(eq(players.id, pid), eq(players.leagueId, row.leagueId))).limit(1);
    if (!p) throw new CommandError('That player was not found in this league');
    const [onOpp] = await tx.select({ id: rosterEntries.id }).from(rosterEntries).where(and(
      eq(rosterEntries.seasonId, row.seasonId), eq(rosterEntries.teamId, opp), eq(rosterEntries.playerId, pid), notInArray(rosterEntries.status, OFF_TEAM),
    )).limit(1);
    const [inOppLineup] = await tx.select({ id: gameLineups.playerId }).from(gameLineups)
      .where(and(eq(gameLineups.gameId, row.id), eq(gameLineups.teamId, opp), eq(gameLineups.playerId, pid))).limit(1);
    if (onOpp || inOppLineup) throw new CommandError(`${p.first} ${p.last} plays for the other team in this game`);
    const [elsewhere] = await tx.select({ city: teams.city, name: teams.name }).from(rosterEntries)
      .innerJoin(teams, eq(teams.id, rosterEntries.teamId))
      .where(and(eq(rosterEntries.seasonId, row.seasonId), eq(rosterEntries.playerId, pid), ne(rosterEntries.teamId, c.teamId), notInArray(rosterEntries.status, OFF_TEAM)))
      .limit(1);
    if (elsewhere && !office) {
      throw new CommandError(`${p.first} ${p.last} is on the ${elsewhere.city} ${elsewhere.name} roster this season. Ask the league office to add them.`);
    }
  } else {
    const first = cleanName(c.firstName);
    const last = cleanName(c.lastName);
    if (!first || !last) throw new CommandError('A new player needs a first and a last name');
    const search = playerSearchName(first, last);
    const same = await tx.select({ id: players.id, birthdate: players.birthdate }).from(players)
      .where(and(eq(players.leagueId, row.leagueId), eq(players.searchName, search))).limit(5);
    if (same.length && !c.newPerson) {
      const born = same.map(p => (p.birthdate ? `born ${String(p.birthdate).slice(0, 4)}` : null)).filter(Boolean);
      throw new CommandError(`${first} ${last} is already in the league${born.length ? ` (${born.join('; ')})` : ''}. Find them by name to add them, or add a new player only if this is someone else.`);
    }
    const [ins] = await tx.insert(players).values({
      leagueId: row.leagueId, firstName: first, lastName: last, searchName: search, position: c.position ?? 'F',
    }).returning({ id: players.id });
    pid = ins.id;
  }
  const [was] = await tx.select().from(rosterEntries)
    .where(and(eq(rosterEntries.seasonId, row.seasonId), eq(rosterEntries.teamId, c.teamId), eq(rosterEntries.playerId, pid))).limit(1);
  const joined = async () => {
    await tx.insert(rosterMoves).values({
      leagueId: row.leagueId, seasonId: row.seasonId, teamId: c.teamId, playerId: pid, kind: status === 'ap' ? 'ap' : 'added',
      date: row.date, createdBy: viewer?.id ?? null,
    });
  };
  if (!was) {
    await tx.insert(rosterEntries).values({ leagueId: row.leagueId, seasonId: row.seasonId, teamId: c.teamId, playerId: pid, number: number ?? null, status });
    await joined();
  } else if (OFF_TEAM.includes(was.status)) {
    // back on the team: released earlier, or traded away and back
    await tx.update(rosterEntries).set({ status, number: number ?? was.number }).where(eq(rosterEntries.id, was.id));
    await joined();
  } else if (number != null && number !== was.number) {
    await tx.update(rosterEntries).set({ number }).where(eq(rosterEntries.id, was.id));
  }
  return { type: 'lineup.add', teamId: c.teamId, playerId: pid, ...(number === undefined ? {} : { number }) };
}

// ---------------------------------------------------------------------------------------------
// Running a command
// ---------------------------------------------------------------------------------------------

export interface RunOptions {
  gameId: number;
  /** the device's id for this command: a repeat is answered without saving it twice */
  requestId: string;
  command: Command;
  /** the person scoring; null: the platform itself (the demo simulator), not in the change history */
  viewer: Viewer | null;
  ip?: string | null;
  /** the time the command takes effect (tests and the simulator); default now */
  now?: number;
  /** no game events but 'final' (a demo game played out at once: no goal alerts in a burst) */
  quiet?: boolean;
}

export interface RunOutcome {
  /** the request was saved before: nothing changed now */
  repeat: boolean;
  /** the event, shootout attempt or shot's spot the command made (the player, for roster.add) */
  createdId: number | null;
  sheet: Sheet;
  /** the rosters, when the command changed them */
  roster: RosterPlayer[] | null;
  change: ChangeKind | null;
  effects: Effect[];
  /** after an incident report: the reports this person sees about the game */
  reports: ConsoleReport[] | null;
  /** after a team's lineup was used: the lineups the teams sent, as this person sees them */
  submissions?: ConsoleSubmission[] | null;
}

/** Why the league's plan stops the console (sign-up not finished, or the plan ended past its grace period). */
async function planStops(leagueId: number, viewer: Viewer | null | undefined): Promise<string | null> {
  const { leaguePlanState } = await import('@/lib/billing/standing');
  if (viewer && isPlatformAdmin(viewer)) return null;
  const { standing } = await leaguePlanState(leagueId);
  if (!standing.officeLocked) return null;
  return standing.kind === 'setup'
    ? "The league's sign-up isn't finished: a league admin can finish it under Plan & billing."
    : "The league's plan has ended: a league admin can renew it under Plan & billing.";
}

export async function runCommand(o: RunOptions): Promise<RunOutcome> {
  const [head] = await db.select({ leagueId: games.leagueId }).from(games).where(eq(games.id, o.gameId)).limit(1);
  if (!head) throw new CommandError('That game was not found', 404);
  const stop = await planStops(head.leagueId, o.viewer);
  if (stop) throw new CommandError(stop, 403);
  const actor: Actor | null = o.viewer
    ? { userId: o.viewer.id, name: displayName(o.viewer), role: roleLabel(o.viewer, head.leagueId), leagueId: head.leagueId, via: `console: game ${o.gameId}`, ip: o.ip ?? null }
    : null;

  const work = async (tx: Executor) => {
    const loaded = await loadSheet(tx, o.gameId, true);
    if (!loaded) throw new CommandError('That game was not found', 404);
    const { row, sheet } = loaded;
    const denied = deniedReason(o.viewer, row, o.command);
    if (denied) throw new CommandError(denied, 403);

    const fresh = await tx.insert(consoleRequests).values({ gameId: row.id, requestId: o.requestId }).onConflictDoNothing()
      .returning({ requestId: consoleRequests.requestId });
    if (!fresh.length) {
      const [prev] = await tx.select({ eventId: consoleRequests.eventId }).from(consoleRequests)
        .where(and(eq(consoleRequests.gameId, row.id), eq(consoleRequests.requestId, o.requestId))).limit(1);
      return { row, repeat: true, createdId: prev?.eventId ?? null, sheet, before: sheet.game, roster: null, change: null, effects: [] as Effect[], report: o.command.type === 'report.file' };
    }

    // an incident report: saved on its own (the game sheet doesn't change), checked against the game
    if (o.command.type === 'report.file') {
      const c = o.command;
      const office = !o.viewer || isLeagueAdmin(o.viewer, row.leagueId);
      const lock = reportLockFor({ status: row.status, date: String(row.date) }, office, await leagueToday(row.leagueId));
      if (lock) throw new CommandError(lock);
      let reportId: number;
      try {
        reportId = await fileIncidentReport(tx, row.leagueId, {
          gameId: row.id, kind: c.kind, body: c.body, officialId: c.officialId, reporter: c.reporter, teamId: c.teamId, playerId: c.playerId,
          staffId: c.staffId, personName: c.personName, eventId: c.eventId != null && c.eventId > 0 ? c.eventId : null, createdBy: o.viewer?.id ?? null,
        });
      } catch (err) {
        if (err instanceof ReportError) throw new CommandError(err.message);
        throw err;
      }
      await tx.update(consoleRequests).set({ eventId: reportId })
        .where(and(eq(consoleRequests.gameId, row.id), eq(consoleRequests.requestId, o.requestId)));
      return { row, repeat: false, createdId: reportId, sheet, before: sheet.game, roster: null, change: null, effects: [] as Effect[], report: true };
    }

    let cmd = o.command;
    let rosterChanged = false;
    if (cmd.type === 'roster.add') {
      cmd = await addToRoster(tx, row, cmd, o.viewer);
      rosterChanged = true;
    }
    const ctx = await loadContext(tx, row, sheet, { starters: cmd.type === 'game.start' });
    let tmp = 0;
    const res = applyCommand(sheet, cmd, { ...ctx, now: o.now ?? Date.now(), newId: () => --tmp });
    const ids = await persistDiff(tx, row, sheet, res.sheet, o.viewer?.id ?? null);
    const real = (id: number) => (id < 0 ? ids.get(id) ?? null : id);
    // the lineup a team sent, put on the game sheet: marked as used (the one sent at that time:
    // a lineup sent again since stays for the scorekeeper to look at)
    if (cmd.type === 'lineup.set' && cmd.submitted) {
      await tx.update(lineupSubmissions).set({ appliedAt: new Date(), appliedBy: o.viewer?.id ?? null }).where(and(
        eq(lineupSubmissions.gameId, row.id), eq(lineupSubmissions.teamId, cmd.teamId), isNull(lineupSubmissions.appliedAt),
        sql`abs(extract(epoch from ${lineupSubmissions.submittedAt}) * 1000 - ${cmd.submitted}) < 1`,
      ));
    }
    const createdId = rosterChanged && cmd.type === 'lineup.add' ? cmd.playerId : res.createdId == null ? null : real(res.createdId);
    await tx.update(consoleRequests).set({ eventId: createdId })
      .where(and(eq(consoleRequests.gameId, row.id), eq(consoleRequests.requestId, o.requestId)));
    return {
      row,
      repeat: false,
      createdId,
      sheet: withSavedIds(res.sheet, real),
      before: sheet.game,
      roster: rosterChanged ? ctx.roster : null,
      change: res.change,
      effects: res.effects.map(e => ({ ...e, eventId: e.eventId == null ? null : real(e.eventId) })),
      report: false,
    };
  };

  const out = actor ? await withActor(actor, work) : await inTx(work);
  if (out.report) {
    if (!out.repeat && out.createdId) await queueIncidentAlert(out.createdId, o.viewer?.id ?? null);
    const reports = o.viewer ? await reportsSeenBy(o.viewer, out.row) : await reportsForGame(db, out.row.id);
    return { repeat: out.repeat, createdId: out.createdId, sheet: out.sheet, roster: null, change: null, effects: [], reports };
  }
  if (!out.repeat) {
    await announce({
      gameId: o.gameId, leagueId: out.row.leagueId, change: out.change ?? 'edit',
      effects: o.quiet ? out.effects.filter(e => e.kind === 'final') : out.effects,
      results: out.before.status === 'final' || out.sheet.game.status === 'final' || !!out.roster, actorId: o.viewer?.id ?? null,
    });
  }
  const used = o.command.type === 'lineup.set' && !!o.command.submitted;
  const submissions = used ? await consoleSubmissions(db, out.row, o.viewer) : null;
  return { repeat: out.repeat, createdId: out.createdId, sheet: out.sheet, roster: out.roster, change: out.change, effects: out.effects, reports: null, submissions };
}

/** The reports about a game this person sees at the console: all of them for the league office and scorekeepers, their own for a team manager. */
function reportsSeenBy(v: Viewer, row: GameRow): Promise<ConsoleReport[]> {
  const all = isLeagueAdmin(v, row.leagueId) || rolesIn(v, row.leagueId).includes('scorekeeper');
  return reportsForGame(db, row.id, all ? undefined : v.id);
}

/** People's names by user id ("Cole Coach"). */
export async function userNames(ex: Executor, ids: (number | null | undefined)[]): Promise<Map<number, string>> {
  const want = [...new Set(ids.filter((x): x is number => !!x))];
  if (!want.length) return new Map();
  const rows = await ex.select({ id: users.id, name: users.name, email: users.email }).from(users).where(inArray(users.id, want));
  return new Map(rows.map(r => [r.id, displayName(r)]));
}

/**
 * The lineups the teams sent for this game (Office → Lineups), as this person sees them at the
 * console: the league office, scorekeepers and league staff see both; a team manager sees their own
 * team's, and the other team's once it is locked (the other team can't change it any more).
 */
export async function consoleSubmissions(ex: Executor, row: GameRow, viewer: Viewer | null, tz?: string, now = Date.now()): Promise<ConsoleSubmission[]> {
  const rows = await ex.select().from(lineupSubmissions).where(eq(lineupSubmissions.gameId, row.id)).orderBy(asc(lineupSubmissions.teamId));
  if (!rows.length) return [];
  const all = !viewer || isLeagueAdmin(viewer, row.leagueId) || rolesIn(viewer, row.leagueId).some(r => r !== 'team');
  const mine = viewer ? managedTeamIds(viewer, row.leagueId) : [];
  let visible = rows;
  if (!all) {
    const [lg] = await ex.select({ settings: leagues.settings, timezone: leagues.timezone }).from(leagues).where(eq(leagues.id, row.leagueId)).limit(1);
    const { lockMinutes } = lineupSettings(lg?.settings?.lineups);
    const today = todayIn(tz ?? lg?.timezone ?? 'America/Toronto');
    const game = { status: row.status, startsAt: row.time && row.startsAt ? row.startsAt.getTime() : null, dayPassed: String(row.date) < today };
    visible = rows.filter(r => mine.includes(r.teamId) || lineupLock(game, r.appliedAt?.getTime() ?? null, lockMinutes, now).locked);
  }
  const names = await userNames(ex, visible.flatMap(r => [r.submittedBy, r.appliedBy]));
  return visible
    .filter(r => r.teamId === row.homeTeamId || r.teamId === row.awayTeamId)
    .map((r): ConsoleSubmission => ({
      teamId: r.teamId,
      players: (r.players ?? []).filter(p => p && Number.isInteger(p.playerId)).map(p => ({
        playerId: p.playerId, number: p.number ?? null, starter: !!p.starter, letter: p.letter === 'C' || p.letter === 'A' ? p.letter : null,
      })),
      note: r.note,
      by: (r.submittedBy && names.get(r.submittedBy)) || 'the team manager',
      at: r.submittedAt.getTime(),
      appliedAt: r.appliedAt ? r.appliedAt.getTime() : null,
      appliedBy: r.appliedAt ? (r.appliedBy && names.get(r.appliedBy)) || 'the scorekeeper' : null,
    }));
}

/** After the commit: the live pages, the caches and the game-event listeners. */
async function announce(o: { gameId: number; leagueId: number; change: ChangeKind; effects: Effect[]; results: boolean; actorId: number | null }) {
  invalidate(scopes.game(o.gameId));
  // standings, stats and rosters follow final games
  if (o.results) invalidateLeague(o.leagueId);
  await publishGame(o.gameId, o.change).catch(err => console.error('[score] live update failed:', (err as Error).message));
  for (const e of o.effects) {
    await emitGameEvent({ kind: e.kind, gameId: o.gameId, leagueId: o.leagueId, eventId: e.eventId ?? null, actorId: o.actorId })
      .catch(err => console.error('[score] game event failed:', (err as Error).message));
  }
}

/** Request ids are kept long enough for any device to come back online and resend. */
export async function pruneConsoleRequests(days = 14): Promise<void> {
  await db.delete(consoleRequests).where(lt(consoleRequests.createdAt, new Date(Date.now() - days * 86_400_000)));
}

// ---------------------------------------------------------------------------------------------
// What the console page loads
// ---------------------------------------------------------------------------------------------

export type ConsoleLoad = { state: ConsoleState } | { error: string; status: 401 | 403 | 404 };

export async function loadConsoleState(gameId: number, viewer: Viewer | null): Promise<ConsoleLoad> {
  if (!viewer) return { error: 'Sign in to score this game.', status: 401 };
  const loaded = await loadSheet(db, gameId);
  if (!loaded) return { error: 'That game was not found.', status: 404 };
  const mode = consoleAccess(viewer, loaded.row);
  if (!mode) return { error: "Your account can't score this game.", status: 403 };
  const stop = await planStops(loaded.row.leagueId, viewer);
  if (stop) return { error: stop, status: 403 };
  return { state: await buildState(loaded.row, loaded.sheet, viewer, mode) };
}

export type SheetLoad = { state: ConsoleState; scorer: boolean } | { error: string; status: 401 | 403 | 404 };

/** The game sheet to read and print: for the people who score the game and the league's staff. */
export async function loadGameSheet(gameId: number, viewer: Viewer | null): Promise<SheetLoad> {
  if (!viewer) return { error: 'Sign in to see this game sheet.', status: 401 };
  const loaded = await loadSheet(db, gameId);
  if (!loaded) return { error: 'That game was not found.', status: 404 };
  const mode = consoleAccess(viewer, loaded.row);
  if (!mode && !isLeagueStaff(viewer, loaded.row.leagueId)) return { error: "Your account can't see this game sheet.", status: 403 };
  return { state: await buildState(loaded.row, loaded.sheet, viewer, mode ?? 'signoff'), scorer: mode != null };
}

async function buildState(row: GameRow, sheet: Sheet, viewer: Viewer, mode: 'full' | 'signoff'): Promise<ConsoleState> {
  const [ctx, [league], teamRows, [season], crew, venue, staffRows, suspensions, reports, ap] = await Promise.all([
    loadContext(db, row, sheet, { starters: true }),
    db.select({ id: leagues.id, slug: leagues.slug, name: leagues.name, shortName: leagues.shortName, abbreviation: leagues.abbreviation, timezone: leagues.timezone })
      .from(leagues).where(eq(leagues.id, row.leagueId)).limit(1),
    db.select({
      id: teams.id, city: teams.city, name: teams.name, abbr: teams.abbr, primaryColor: teams.primaryColor, secondaryColor: teams.secondaryColor, logoKey: teams.logoKey,
    }).from(teams).where(inArray(teams.id, [row.homeTeamId, row.awayTeamId])),
    db.select({ name: seasons.name }).from(seasons).where(eq(seasons.id, row.seasonId)).limit(1),
    db.select({ officialId: officials.id, first: officials.firstName, last: officials.lastName, role: gameOfficials.role, number: officials.number })
      .from(gameOfficials).innerJoin(officials, eq(officials.id, gameOfficials.officialId))
      .where(eq(gameOfficials.gameId, row.id)).orderBy(asc(gameOfficials.slot), asc(officials.lastName)),
    row.venueId ? db.select({ name: venues.name }).from(venues).where(eq(venues.id, row.venueId)).limit(1) : Promise.resolve([] as { name: string }[]),
    db.select({ id: staff.id, teamId: staff.teamId, name: staff.name, role: staff.role }).from(staff)
      .where(inArray(staff.teamId, [row.homeTeamId, row.awayTeamId])).orderBy(asc(staff.sortOrder), asc(staff.name)),
    suspensionsInGame(row.leagueId, row.id),
    canReportGame(viewer, row) ? reportsSeenBy(viewer, row) : Promise.resolve([] as ConsoleReport[]),
    apGamesPlayed(db, { seasonId: row.seasonId, teamIds: [row.homeTeamId, row.awayTeamId], excludeGameId: row.id }),
  ]);
  const team = (id: number): ConsoleTeam => {
    const t = teamRows.find(x => x.id === id);
    return t ?? { id, city: '', name: 'Team', abbr: 'TBD', primaryColor: '#334155', secondaryColor: '#94a3b8', logoKey: null };
  };
  const office = isLeagueAdmin(viewer, row.leagueId);
  const keeper = rolesIn(viewer, row.leagueId).includes('scorekeeper');
  const mine = managedTeamIds(viewer, row.leagueId);
  const apGames: Record<number, number> = {};
  for (const r of ctx.roster) if (r.status === 'ap') apGames[r.playerId] = ap.get(`${r.teamId}:${r.playerId}`) ?? 0;
  const tz = league?.timezone || 'America/Toronto';
  const submissions = await consoleSubmissions(db, row, viewer, tz);
  return {
    sheet,
    rules: ctx.rules,
    roster: ctx.roster,
    defaultStarters: ctx.defaultStarters,
    home: team(row.homeTeamId),
    away: team(row.awayTeamId),
    league: league ?? { id: row.leagueId, slug: '', name: 'League', shortName: null, abbreviation: '', timezone: 'America/Toronto' },
    info: {
      date: String(row.date),
      time: row.time ? String(row.time).slice(0, 5) : null,
      venueName: row.venueName || venue[0]?.name || null,
      gameNumber: row.gameNumber,
      seasonName: season?.name ?? '',
    },
    crew: crew.map(c => ({ officialId: c.officialId, name: `${c.first} ${c.last}`, role: c.role, number: c.number })),
    perms: {
      mode,
      reopen: office || keeper,
      office,
      roster: {
        [row.homeTeamId]: office || keeper || mine.includes(row.homeTeamId),
        [row.awayTeamId]: office || keeper || mine.includes(row.awayTeamId),
      },
    },
    staff: staffRows,
    suspensions,
    reports,
    reportLock: canReportGame(viewer, row) ? reportLockFor({ status: row.status, date: String(row.date) }, office, todayIn(tz)) : "Your account can't send a report about this game.",
    apGames,
    apLimit: ctx.settings.apGameLimit,
    submissions,
    serverNow: Date.now(),
  };
}
