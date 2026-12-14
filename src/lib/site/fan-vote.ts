// Fans' player of the game (settings.fanVote = { game, hours }): signed-in fans vote for one player
// who dressed, from puck drop until `hours` (24 unless the office chose otherwise) after the game; one
// vote per account and game (game_fan_votes). Results show to a fan once they voted, and to everyone
// once voting closes, with the fans' player of the game.
//
// Games keep no time they ended, so a game is taken to end three hours after its start (a game and
// its intermissions): the vote closes `hours` after that, and stays open while a game is still live.
import 'server-only';
import { and, eq, sql } from 'drizzle-orm';
import { db } from '@/db';
import { gameFanVotes, gameLineups } from '@/db/schema';
import { zonedToUtc } from '@/lib/dates';
import { leaguePlayers, teamRoster, type GameDetail, type GameRow, type TeamLite } from '@/lib/hockey/queries';
import type { League } from '@/lib/leagues';

export const DEFAULT_HOURS = 24;
export const MAX_HOURS = 168;
/** a game with its intermissions, from puck drop */
export const GAME_LENGTH_MS = 3 * 3_600_000;

export interface FanVoteSettings { on: boolean; hours: number }

/** The league's fan vote: on or off, and the hours it stays open after a game (1 to 168, 24 by default). */
export function fanVoteSettings(league: Pick<League, 'settings'>): FanVoteSettings {
  const fv = league.settings?.fanVote;
  const h = Number(fv?.hours);
  return { on: fv?.game === true, hours: Number.isInteger(h) && h >= 1 && h <= MAX_HOURS ? h : DEFAULT_HOURS };
}

type GameTimes = Pick<GameRow, 'status' | 'date' | 'time' | 'startsAt'>;

/** Puck drop: the game's start, or its date and time in the league's time zone (7 PM without a time). */
export function gameStart(g: Pick<GameRow, 'date' | 'time' | 'startsAt'>, tz: string): Date {
  return g.startsAt ?? zonedToUtc(g.date, g.time ?? '19:00', tz);
}

/** When the vote opens (puck drop) and closes (`hours` after the game's end). */
export function voteWindow(g: Pick<GameRow, 'date' | 'time' | 'startsAt'>, tz: string, hours: number): { opensAt: Date; closesAt: Date } {
  const opensAt = gameStart(g, tz);
  return { opensAt, closesAt: new Date(opensAt.getTime() + GAME_LENGTH_MS + hours * 3_600_000) };
}

export type FanVoteState = 'before' | 'open' | 'closed';

/**
 * Where a game's vote stands: open while it's live, and from puck drop until the vote closes (a game
 * the league scores afterwards, as final or still scheduled); closed for postponed and cancelled games.
 */
export function fanVoteState(g: GameTimes, tz: string, hours: number, now: number = Date.now()): FanVoteState {
  if (g.status === 'live') return 'open';
  if (g.status !== 'final' && g.status !== 'scheduled') return 'closed';
  const w = voteWindow(g, tz, hours);
  if (now >= w.closesAt.getTime()) return 'closed';
  if (g.status === 'scheduled' && now < w.opensAt.getTime()) return 'before';
  return 'open';
}

export interface VoteShare { playerId: number; votes: number; share: number }

/** The votes, most first (ties by player id), each with its share; the winners are the players with the most. */
export function voteShares(rows: { playerId: number; votes: number }[]): { total: number; rows: VoteShare[]; winners: number[] } {
  const total = rows.reduce((n, r) => n + r.votes, 0);
  const sorted = rows.filter(r => r.votes > 0).sort((a, b) => b.votes - a.votes || a.playerId - b.playerId)
    .map(r => ({ ...r, share: total ? r.votes / total : 0 }));
  const top = sorted[0]?.votes ?? 0;
  return { total, rows: sorted, winners: top ? sorted.filter(r => r.votes === top).map(r => r.playerId) : [] };
}

/** 38%: whole numbers that a list of them may not add up to 100. */
export const voteShareText = (s: number): string => (s > 0 && s < 0.005 ? '<1%' : `${Math.round(s * 100)}%`);

// ---------------------------------------------------------------------------------------------
// The database
// ---------------------------------------------------------------------------------------------

export interface VoteChoice {
  playerId: number;
  teamId: number;
  name: string;
  short: string;
  number: string | null;
  position: string;
  photoKey: string | null;
}

/**
 * The players fans can vote for, by team (away first): the ones who dressed (the game's lineup, and
 * anyone on the game sheet). A team without a lineup offers its active roster for the season.
 */
export async function voteChoices(league: League, d: Pick<GameDetail, 'game' | 'home' | 'away' | 'lineups'>): Promise<{ team: TeamLite; players: VoteChoice[] }[]> {
  const g = d.game;
  const withLineup = new Set((await db.selectDistinct({ teamId: gameLineups.teamId }).from(gameLineups).where(eq(gameLineups.gameId, g.id))).map(r => r.teamId));
  const posOrder: Record<string, number> = { C: 0, LW: 0, RW: 0, F: 0, D: 1, G: 2 };
  const out: { team: TeamLite; players: VoteChoice[] }[] = [];
  for (const team of [d.away, d.home]) {
    const list: VoteChoice[] = (d.lineups[team.id] ?? []).map(p => ({
      playerId: p.id, teamId: team.id, name: p.name, short: p.short, number: p.number, position: p.position, photoKey: p.photoKey,
    }));
    if (!withLineup.has(team.id)) {
      const have = new Set(list.map(p => p.playerId));
      for (const r of await teamRoster(league.id, g.seasonId, team.id)) {
        if (r.status !== 'active' || have.has(r.player.id)) continue;
        const name = `${r.player.firstName} ${r.player.lastName}`.trim();
        list.push({
          playerId: r.player.id, teamId: team.id, name, short: `${r.player.firstName.charAt(0)}. ${r.player.lastName}`.trim(), number: r.number,
          position: r.player.position, photoKey: r.player.photoKey,
        });
      }
      list.sort((a, b) => (posOrder[a.position] ?? 0) - (posOrder[b.position] ?? 0)
        || (Number.parseInt(a.number || '', 10) || 99) - (Number.parseInt(b.number || '', 10) || 99) || a.name.localeCompare(b.name));
    }
    out.push({ team, players: list });
  }
  return out;
}

export async function gameVoteCounts(gameId: number): Promise<{ playerId: number; votes: number }[]> {
  return db.select({ playerId: gameFanVotes.playerId, votes: sql<number>`count(*)::int` }).from(gameFanVotes)
    .where(eq(gameFanVotes.gameId, gameId)).groupBy(gameFanVotes.playerId);
}

export async function myGameVote(gameId: number, userId: number): Promise<number | null> {
  const [r] = await db.select({ playerId: gameFanVotes.playerId }).from(gameFanVotes)
    .where(and(eq(gameFanVotes.gameId, gameId), eq(gameFanVotes.userId, userId))).limit(1);
  return r?.playerId ?? null;
}

/** Save a fan's vote; false when they voted in this game already. */
export async function castGameVote(leagueId: number, gameId: number, userId: number, playerId: number): Promise<boolean> {
  const made = await db.insert(gameFanVotes).values({ leagueId, gameId, userId, playerId }).onConflictDoNothing().returning({ gameId: gameFanVotes.gameId });
  return made.length > 0;
}

export interface FanVoteResult extends VoteShare { name: string; team: TeamLite | null; photoKey: string | null }

export interface FanVoteView {
  state: 'open' | 'closed';
  closesAt: Date;
  total: number;
  results: FanVoteResult[];
  /** once voting closes: the fans' player (or players, when tied) of the game */
  winners: FanVoteResult[];
}

/**
 * A game's fan vote, for its page and the API: null when the league doesn't run it, before puck
 * drop, and once it closed with no votes.
 */
export async function gameFanVote(league: League, d: Pick<GameDetail, 'game' | 'home' | 'away' | 'lineups'>, now: number = Date.now()): Promise<FanVoteView | null> {
  const s = fanVoteSettings(league);
  if (!s.on) return null;
  const state = fanVoteState(d.game, league.timezone, s.hours, now);
  if (state === 'before') return null;
  const counts = await gameVoteCounts(d.game.id);
  const { total, rows, winners } = voteShares(counts);
  if (state === 'closed' && !total) return null;
  const people = await leaguePlayers(league.id);
  const teamOf = new Map<number, TeamLite>();
  for (const t of [d.away, d.home]) for (const p of d.lineups[t.id] ?? []) teamOf.set(p.id, t);
  const results = rows.map(r => {
    const p = people.get(r.playerId);
    return { ...r, name: p?.name ?? 'A player', team: teamOf.get(r.playerId) ?? null, photoKey: p?.photoKey ?? null };
  });
  return {
    state, closesAt: voteWindow(d.game, league.timezone, s.hours).closesAt, total, results,
    winners: state === 'closed' ? results.filter(r => winners.includes(r.playerId)) : [],
  };
}

/** The vote in the game's API answer: while it's open, how many voted; once closed, the results and the winners. */
export function fanVoteJson(v: FanVoteView | null) {
  if (!v) return null;
  // like the rest of the game's answer: the player, and the team by its abbreviation
  const row = (r: FanVoteResult) => ({ player: { id: r.playerId, name: r.name }, team: r.team?.abbr ?? null, votes: r.votes, share: Math.round(r.share * 1000) / 1000 });
  return {
    open: v.state === 'open',
    closesAt: v.closesAt.toISOString(),
    votes: v.total,
    results: v.state === 'closed' ? v.results.map(row) : null,
    winners: v.state === 'closed' ? v.winners.map(row) : null,
  };
}
