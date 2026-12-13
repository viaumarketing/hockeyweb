// The league's rules as the office saves them. leagues.settings keeps only what a league changed
// from the platform's defaults, so a default improved later reaches every league that never
// changed it. Keys other modules keep in settings (video, waivers, demo...) are never touched.
import type { LeagueSettings } from '@/db/schema/types';
import { DEFAULT_SETTINGS, type ResolvedSettings } from '@/lib/hockey/settings';
import { TIEBREAKER_BY_KEY, TIEBREAKERS, type H2HMap, type StandingsRow } from '@/lib/hockey/standings';

/** The rules the Rules & standings page edits. */
export type RulesPatch = Pick<
  ResolvedSettings,
  'points' | 'periods' | 'tiebreakers' | 'clinch' | 'apGameLimit' | 'reviewMinutes' | 'recaps' | 'defaultGameTime'
>;

const OBJECTS = ['points', 'periods', 'clinch', 'recaps'] as const;
const SCALARS = ['apGameLimit', 'reviewMinutes', 'defaultGameTime'] as const;

const sameList = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((x, i) => x === b[i]);

/** The stored settings with the patch applied: what differs from the defaults is kept, the rest removed. */
export function applyRules(current: LeagueSettings | null | undefined, patch: Partial<RulesPatch>): LeagueSettings {
  const out: Record<string, unknown> = { ...(current || {}) };
  const D = DEFAULT_SETTINGS as unknown as Record<string, unknown>;

  for (const k of OBJECTS) {
    const v = patch[k] as Record<string, unknown> | undefined;
    if (v === undefined) continue;
    const d = D[k] as Record<string, unknown>;
    // members the patch doesn't mention keep their stored value
    const merged: Record<string, unknown> = { ...((out[k] as Record<string, unknown>) || {}), ...v };
    const diff: Record<string, unknown> = {};
    for (const [kk, vv] of Object.entries(merged)) if (vv !== undefined && vv !== d[kk]) diff[kk] = vv;
    if (Object.keys(diff).length) out[k] = diff;
    else delete out[k];
  }

  if (patch.tiebreakers !== undefined) {
    const keys = cleanTiebreakers(patch.tiebreakers);
    if (!keys.length || sameList(keys, DEFAULT_SETTINGS.tiebreakers)) delete out.tiebreakers;
    else out.tiebreakers = keys;
  }

  for (const k of SCALARS) {
    if (!(k in patch)) continue;
    const v = patch[k];
    if (v === undefined || v === D[k]) delete out[k];
    else out[k] = v;
  }
  return out as LeagueSettings;
}

/** Known tiebreaker keys, each once, in the order given. */
export function cleanTiebreakers(keys: readonly unknown[]): string[] {
  const known = new Set(TIEBREAKERS.map(t => t.key));
  const out: string[] = [];
  for (const k of keys) {
    const s = String(k ?? '').trim();
    if (known.has(s) && !out.includes(s)) out.push(s);
  }
  return out;
}

/** "2-1-1-1" style summary of a points system. */
export function pointsText(p: ResolvedSettings['points']): string {
  return `${p.win}-${p.otl}-${p.sol}-${p.tie}`;
}

/** Why one team sits above the next one in the standings. */
export interface Decided {
  /** the tiebreaker that separated them; null when only the names did (still level on every item) */
  key: string | null;
  label: string;
  /** 0: the first ranking item; higher: a tiebreaker was needed */
  index: number;
}

const sortName = (t: { city?: string | null; name: string }) => `${t.city || ''} ${t.name}`.trim();

/**
 * The standings order and, for each team, what put it above the team just below it. Ranks exactly
 * as the standings do (rankRows): a group that is level is split by the next item in order.
 */
export function explainRanking<R extends StandingsRow>(rows: R[], keys: string[], h: H2HMap): { order: R[]; decided: Map<number, Decided> } {
  const order: R[] = [];
  const decided = new Map<number, Decided>();
  const byName = (a: R, b: R) => sortName(a.team).localeCompare(sortName(b.team));
  const go = (list: R[], i: number) => {
    if (list.length < 2) {
      order.push(...list);
      return;
    }
    if (i >= keys.length) {
      const sorted = [...list].sort(byName);
      for (let j = 0; j + 1 < sorted.length; j++) decided.set(sorted[j].team.id, { key: null, label: 'Name order (level on every item)', index: keys.length });
      order.push(...sorted);
      return;
    }
    const tb = TIEBREAKER_BY_KEY.get(keys[i]);
    if (!tb) return go(list, i + 1);
    const ids = new Set(list.map(r => r.team.id));
    const v = new Map(list.map(r => [r, tb.val(r, ids, h)]));
    const sorted = [...list].sort((a, b) => v.get(b)! - v.get(a)! || byName(a, b));
    for (let j = 0; j < sorted.length;) {
      let k = j + 1;
      while (k < sorted.length && v.get(sorted[k]) === v.get(sorted[j])) k++;
      go(sorted.slice(j, k), i + 1);
      // the bottom team of this run (as it finally ranks) sits above the next run because of this item
      if (k < sorted.length) decided.set(order[order.length - 1].team.id, { key: tb.key, label: tb.label, index: i });
      j = k;
    }
  };
  go(rows, 0);
  return { order, decided };
}
