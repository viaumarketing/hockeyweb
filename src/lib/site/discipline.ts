// What the public site shows of a league's discipline: the suspensions the league published (never
// rescinded ones, nor automatic ones waiting for the office), with the game it came from and the
// next game the person misses. The office works from people/discipline.ts directly; this is the
// fan's view of the same list.
import 'server-only';
import { and, eq, inArray } from 'drizzle-orm';
import { db } from '@/db';
import { games } from '@/db/schema';
import { addDays } from '@/lib/dates';
import { leagueSuspensions, suspensionsForGame } from '@/lib/people/discipline';
import { gameNote, type Suspension } from '@/lib/people/suspensions';

/** Published, not rescinded and not waiting for the office to confirm it: what fans may see. */
export const isPublic = (s: Pick<Suspension, 'public' | 'state'>) => s.public && s.state !== 'rescinded' && s.state !== 'pending';

export interface GameBrief { id: number; date: string; homeTeamId: number; awayTeamId: number }

export interface ShownSuspension extends Suspension {
  /** the game it came from */
  incident: GameBrief | null;
  /** the next game the person misses (current suspensions) */
  nextGame: GameBrief | null;
  /** "until a date" suspensions: the first day the person may play again */
  eligibleDate: string | null;
}

/** "vs ABC" when the team was at home, "@ ABC" when away. */
export function versus(g: Pick<GameBrief, 'homeTeamId' | 'awayTeamId'>, teamId: number, abbr: (id: number) => string): string {
  return g.homeTeamId === teamId ? `vs ${abbr(g.awayTeamId)}` : `@ ${abbr(g.homeTeamId)}`;
}

/** The next game a suspension takes away: the first one it covers that isn't played yet. */
export const nextMissed = (s: Pick<Suspension, 'covered' | 'current'>) => (s.current ? s.covered.find(g => !g.served) ?? null : null);

async function briefs(leagueId: number, ids: number[]): Promise<Map<number, GameBrief>> {
  const want = [...new Set(ids)];
  if (!want.length) return new Map();
  const rows = await db.select({ id: games.id, date: games.date, homeTeamId: games.homeTeamId, awayTeamId: games.awayTeamId })
    .from(games).where(and(eq(games.leagueId, leagueId), inArray(games.id, want)));
  return new Map(rows.map(g => [g.id, g]));
}

/**
 * The published suspensions of a league, newest first: of one team (the team it started with or
 * the team it is served with now), one player, or everyone.
 */
export async function publicSuspensions(leagueId: number, o: { teamId?: number | null; playerId?: number | null } = {}): Promise<ShownSuspension[]> {
  const list = (await leagueSuspensions(leagueId)).filter(s => isPublic(s)
    && (!o.teamId || s.teamId === o.teamId || s.servingTeamId === o.teamId)
    && (!o.playerId || s.playerId === o.playerId));
  const games = await briefs(leagueId, list.flatMap(s => [s.gameId, nextMissed(s)?.id].filter((x): x is number => !!x)));
  return list.map(s => {
    const next = nextMissed(s);
    return {
      ...s,
      incident: s.gameId ? games.get(s.gameId) ?? null : null,
      nextGame: next ? games.get(next.id) ?? null : null,
      eligibleDate: s.kind === 'date' && s.endDate ? addDays(s.endDate, 1) : null,
    };
  });
}

/** Current published suspensions by player id: for the SUSP mark on rosters. */
export async function suspendedNow(leagueId: number): Promise<Map<number, Suspension>> {
  const m = new Map<number, Suspension>();
  for (const s of await leagueSuspensions(leagueId)) if (s.current && s.playerId && isPublic(s) && !m.has(s.playerId)) m.set(s.playerId, s);
  return m;
}

export interface GameSuspension {
  id: number;
  teamId: number;
  playerId: number | null;
  staff: boolean;
  name: string;
  role: string | null;
  reason: string;
  /** "Game 2 of 3", "Through Jan 4, 2027", "Indefinite" */
  note: string;
  served: boolean;
}

export interface GameDiscipline {
  /** players and staff serving a published suspension in this game */
  serving: GameSuspension[];
  /** published suspensions that came out of this game: by penalty event id, or "p<player id>" */
  fromPenalty: Map<number | string, Suspension>;
  /** the suspensions that came out of this game */
  fromGame: Suspension[];
}

/** Who sat out this game on a suspension, and which of its penalties led to one. */
export async function gameDiscipline(leagueId: number, gameId: number): Promise<GameDiscipline> {
  const [serving, all] = await Promise.all([suspensionsForGame(leagueId, gameId), leagueSuspensions(leagueId)]);
  const fromPenalty = new Map<number | string, Suspension>();
  const fromGame: Suspension[] = [];
  for (const s of all) {
    if (s.gameId !== gameId || !isPublic(s)) continue;
    fromGame.push(s);
    if (s.eventId) fromPenalty.set(s.eventId, s);
    else if (s.playerId) fromPenalty.set(`p${s.playerId}`, s);
  }
  return {
    serving: serving.filter(x => isPublic(x.s)).map(x => ({
      id: x.s.id, teamId: x.teamId, playerId: x.s.playerId, staff: x.s.personType !== 'player', name: x.s.personName, role: x.s.personRole,
      reason: x.s.infraction, note: gameNote(x.s, x.nth), served: x.served,
    })).sort((a, b) => Number(a.staff) - Number(b.staff) || a.name.localeCompare(b.name)),
    fromPenalty,
    fromGame: fromGame.reverse(),
  };
}

/** The suspension a penalty led to, if any. */
export function penaltySuspension(d: Pick<GameDiscipline, 'fromPenalty'>, eventId: number, playerId: number | null | undefined): Suspension | null {
  return d.fromPenalty.get(eventId) ?? (playerId ? d.fromPenalty.get(`p${playerId}`) ?? null : null);
}
