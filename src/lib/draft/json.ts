// Drafts in the public API (camelCase, like the rest of v2). No birth dates: prospects are minors.
import 'server-only';
import { teamJson } from '@/lib/site/api';
import type { Board, BoardPick, DraftRow } from './read';

/** Seconds an answer may be cached: never while the draft runs. */
export const draftMaxAge = (status: string): number => (status === 'live' || status === 'paused' ? 0 : status === 'complete' ? 300 : 60);

export function draftJson(d: DraftRow & { picks?: number; made?: number }, site: string, api: string) {
  return {
    id: d.id,
    name: d.name,
    slug: d.slug,
    status: d.status,
    date: d.draftAt?.toISOString() ?? null,
    rounds: d.rounds,
    orderType: d.orderType,
    pickSeconds: d.pickSeconds,
    ...(d.picks != null ? { picks: d.picks, made: d.made ?? 0 } : {}),
    url: `${site}/draft/${d.slug}`,
    api: `${api}/drafts/${d.slug}`,
  };
}

export function pickJson(k: BoardPick) {
  return {
    id: k.id,
    round: k.round,
    pick: k.pick,
    overall: k.overall,
    team: k.team ? teamJson(k.team) : null,
    /** the team the pick first belonged to, when it was traded */
    fromTeam: k.from ? teamJson(k.from) : null,
    player: k.playerName ? { id: k.playerId, name: k.playerName, position: k.position, hometown: k.hometown, currentTeam: k.currentTeam } : null,
    passed: k.skipped,
    madeAt: k.madeAt?.toISOString() ?? null,
  };
}

/** The pick on the clock while the draft runs, with the seconds left (null without a pick clock). */
export function onTheClockJson(b: Board) {
  const k = b.current;
  if (!k || (b.draft.status !== 'live' && b.draft.status !== 'paused')) return null;
  return {
    pickId: k.id, round: k.round, pick: k.pick, overall: k.overall, team: k.team ? teamJson(k.team) : null,
    secondsLeft: b.secondsLeft == null ? null : Math.ceil(b.secondsLeft), clockRunning: b.draft.status === 'live',
  };
}
