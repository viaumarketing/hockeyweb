// Where the scoring console meets modules built separately.
import { suspendedPlayerIds } from '@/lib/people/discipline';

/**
 * The players serving a suspension in this game (the discipline office keeps them): left out of
 * the default lineups and can't be dressed. Players whose roster status is "suspended" are
 * handled by the console itself.
 */
export async function suspendedForGame(leagueId: number, gameId: number): Promise<number[]> {
  return [...(await suspendedPlayerIds(leagueId, gameId))];
}
