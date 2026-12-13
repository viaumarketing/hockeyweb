// Where the scoring console meets modules built separately.
import { suspendedPlayerIds, suspensionsForGame } from '@/lib/people/discipline';
import { gameNote } from '@/lib/people/suspensions';
import type { ConsoleSuspension } from './types';

/**
 * The players serving a suspension in this game (the discipline office keeps them): left out of
 * the default lineups and can't be dressed. Players whose roster status is "suspended" are
 * handled by the console itself.
 */
export async function suspendedForGame(leagueId: number, gameId: number): Promise<number[]> {
  return [...(await suspendedPlayerIds(leagueId, gameId))];
}

/** Everyone serving a suspension in this game, players and staff, with why: for the console's checks. */
export async function suspensionsInGame(leagueId: number, gameId: number): Promise<ConsoleSuspension[]> {
  return (await suspensionsForGame(leagueId, gameId)).map(x => ({
    teamId: x.teamId, playerId: x.s.playerId, staffId: x.s.staffId, who: x.s.who, note: gameNote(x.s, x.nth), why: x.s.infraction,
  }));
}
