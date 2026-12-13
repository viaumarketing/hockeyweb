// Where the scoring console meets modules built separately.

/**
 * HOOK POINT (people module): the players serving a suspension in this game, who are left out of
 * the default lineups and can't be dressed. The people module provides
 * suspendedPlayerIds(leagueId, gameId) in src/lib/people/discipline.ts; wire it in here:
 *
 *   return suspendedPlayerIds(leagueId, gameId);
 *
 * Until then nobody counts as suspended, except players whose roster status is "suspended".
 */
export async function suspendedForGame(_leagueId: number, _gameId: number): Promise<number[]> {
  return [];
}
