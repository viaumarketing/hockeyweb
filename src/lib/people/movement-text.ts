// Words and checks for player movement (trades, waivers, player lists, roster moves): pure, for the
// office, the league site and the tests.
import type { Tone } from '@/components/ui/Badge';

export const TRADE_STATUS: Record<string, string> = {
  pending: 'Waiting for the teams', league: 'Waiting for the league', approved: 'Approved', rejected: 'Turned down', cancelled: 'Withdrawn',
};
export const TRADE_TONE: Record<string, Tone> = { pending: 'amber', league: 'blue', approved: 'green', rejected: 'red', cancelled: 'neutral' };
export const ANSWER_TEXT: Record<string, string> = { pending: 'Hasn’t answered', accepted: 'Accepted', rejected: 'Turned it down' };

export const WAIVER_STATUS: Record<string, string> = {
  on: 'On waivers', decide: 'Claims to decide', claimed: 'Claimed', cleared: 'Released', cancelled: 'Waivers cancelled',
};
export const WAIVER_TONE: Record<string, Tone> = { on: 'amber', decide: 'blue', claimed: 'green', cleared: 'neutral', cancelled: 'neutral' };
export const CLAIM_STATUS: Record<string, string> = {
  pending: 'Waiting', approved: 'Approved', rejected: 'Turned down', withdrawn: 'Withdrawn', closed: 'Not awarded',
};
export const OPEN_WAIVER = ['on', 'decide'];

export const LIST_KINDS: Record<string, string> = { protected: 'Protected list', affiliate: 'Affiliate list', custom: 'Custom list' };
export const LIST_KIND_HINT: Record<string, string> = {
  protected: 'Players a team holds the rights to. Releasing one can put them on waivers.',
  affiliate: 'Players a team may call up to play as affiliates (AP).',
  custom: 'Any other list the league keeps.',
};
export const POSITIONS = ['C', 'LW', 'RW', 'F', 'D', 'G'];

/** A roster move, in words: "Signed", "Released", "Moved from the Ironwood Miners". */
export function moveText(kind: string, otherTeam?: string | null): string {
  if (kind === 'added') return 'Signed';
  if (kind === 'ap') return 'Called up as an affiliate player';
  if (kind === 'released') return 'Released';
  if (kind === 'moved') return otherTeam ? `Moved from the ${otherTeam}` : 'Moved from another team';
  return kind;
}

export interface TradeItemShape {
  kind: string;
  fromTeamId: number;
  toTeamId: number;
  /** the player, pick or list entry; the description for 'other' */
  ref: number | string;
}

/** What's wrong with a trade's teams and items, or null. */
export function tradeProblem(teamIds: number[], items: TradeItemShape[], teamName: (id: number) => string = id => `team ${id}`): string | null {
  const teams = [...new Set(teamIds)];
  if (teams.length < 2) return 'A trade needs at least two teams.';
  if (teams.length > 4) return 'A trade can have four teams at most.';
  if (!items.length) return 'Add at least one player, pick or other item to the trade.';
  const seen = new Set<string>();
  for (const i of items) {
    if (!teams.includes(i.fromTeamId) || !teams.includes(i.toTeamId) || i.fromTeamId === i.toTeamId) return 'Each item must go from one team in the trade to another.';
    const key = `${i.kind}:${i.ref}`;
    if (i.kind !== 'other' && seen.has(key)) return 'The same item is in the trade twice.';
    seen.add(key);
  }
  for (const t of teams) {
    if (!items.some(i => i.fromTeamId === t || i.toTeamId === t)) return `The ${teamName(t)} give and get nothing in this trade.`;
  }
  return null;
}

/** "Spring draft: round 2, pick 11 overall (IRW)": the team in brackets when the pick changed hands. */
export function pickLabel(p: { draftName: string; round: number; overall: number; teamId: number; originalTeamId: number }, abbr: (id: number) => string): string {
  const via = p.originalTeamId !== p.teamId ? ` (${abbr(p.originalTeamId)})` : '';
  return `${p.draftName}: round ${p.round}, pick ${p.overall} overall${via}`;
}

/** A birth date as people write it: "Mar 14, 2010" ('YYYY-MM-DD' in). */
export function bornText(day: string): string {
  const [y, m, d] = day.split('-').map(Number);
  return `${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][m - 1] ?? ''} ${d}, ${y}`;
}

/** "LW Alex Roy" */
export const playerItemText = (p: { position?: string | null; firstName: string; lastName: string }) =>
  `${p.position ? `${p.position} ` : ''}${p.firstName} ${p.lastName}`.trim();

/** What each team gets and gives. */
export function tradeSides<I extends { fromTeamId: number; toTeamId: number }>(teamIds: number[], items: I[]) {
  return teamIds.map(teamId => ({ teamId, gets: items.filter(i => i.toTeamId === teamId), gives: items.filter(i => i.fromTeamId === teamId) }));
}
