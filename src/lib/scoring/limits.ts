// The league's roster limits as they apply to one game's lineups (settings.roster, Office → Rules →
// Roster): skaters and goalies dressed, overage and import players. The console lists the problems
// next to each team's lineup; with the limits set to block, the reducer refuses a change that dresses
// a player beyond one. The office's lineup page checks a team's lineup the same way. Pure.
import { lineupProblems, type RosterPlayerLike, type RosterProblem } from '@/lib/hockey/roster-rules';
import type { LineupRow, RosterPlayer, SheetLineupRules } from './types';

/** The players dressed for a team, as the roster limits count them. */
export function dressedPlayers(lineup: Pick<LineupRow, 'teamId' | 'playerId'>[], roster: RosterPlayer[], teamId: number): RosterPlayerLike[] {
  return lineup.filter(l => l.teamId === teamId).map(l => {
    const r = roster.find(x => x.playerId === l.playerId && x.teamId === teamId) ?? roster.find(x => x.playerId === l.playerId);
    return { playerId: l.playerId, position: r?.position ?? 'F', birthdate: r?.birthdate ?? null, isImport: !!r?.isImport };
  });
}

/** The limits these dressed players go over (none when the league sets none). */
export function dressedProblems(rules: SheetLineupRules | null | undefined, dressed: RosterPlayerLike[]): RosterProblem[] {
  if (!rules) return [];
  return lineupProblems(dressed, rules.limits, rules.startYear);
}

/**
 * The limit a change to a team's lineup newly goes over, or further over (null: it doesn't). Taking
 * players out of a lineup that is already over a limit is always allowed.
 */
export function limitBroken(rules: SheetLineupRules | null | undefined, before: RosterPlayerLike[], after: RosterPlayerLike[]): RosterProblem | null {
  if (!rules) return null;
  const was = new Map(dressedProblems(rules, before).map(p => [p.kind, p.count]));
  return dressedProblems(rules, after).find(p => p.count > (was.get(p.kind) ?? p.limit)) ?? null;
}

const WHO: Partial<Record<RosterProblem['kind'], [one: string, many: string]>> = {
  dressedSkaters: ['skater', 'skaters'],
  dressedGoalies: ['goalie', 'goalies'],
  overage: ['overage player', 'overage players'],
  imports: ['import player', 'import players'],
};

/** "At most 18 skaters can dress for a game in this league" */
export function limitText(p: RosterProblem): string {
  const who = WHO[p.kind];
  if (!who) return p.message;
  if (p.limit === 0) return `No ${who[1]} can dress for a game in this league`;
  return `At most ${p.limit} ${p.limit === 1 ? who[0] : who[1]} can dress for a game in this league`;
}

/** Why the console refuses to dress one more: what the limit is and how to make room. */
export function limitRefusal(p: RosterProblem): string {
  const who = WHO[p.kind];
  if (!who) return `${p.message}.`;
  const a = /^[aeiou]/.test(who[0]) ? 'an' : 'a';
  return p.limit === 0 ? `${limitText(p)}.` : `${limitText(p)}. Take ${a} ${who[0]} out of the lineup first.`;
}
