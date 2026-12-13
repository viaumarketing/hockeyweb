// Penalties and manpower, worked out from the game sheet: who is in the box and until when, how
// many skaters each team has, and so the strength a goal was scored at. The console uses it to
// suggest EV / PP / SH / EN and to show the penalty clocks; the demo simulator uses it to score
// power-play goals.
//
// Every penalty is a window of game time. A power-play goal ends the short-handed team's minor
// that runs out first (in the first half of a double minor, it ends that half). Penalties of the
// same length given to both teams at one stoppage offset: substitutes go on and nobody is short,
// except one minor each with nothing else on the penalty clocks, which is played 4 on 4.
import { gameTime } from './time';
import type { PenaltyClassLite, Sheet, SheetEvent, SheetRules, Strength } from './types';

export interface PenWindow {
  event: SheetEvent;
  teamId: number;
  pim: number;
  /** game time (seconds) */
  start: number;
  end: number;
  /** the team plays short-handed for it */
  counts: boolean;
  minor: boolean;
  double: boolean;
  /** a double minor cut to its second half by a power-play goal */
  cut: boolean;
  /** offset by the other team's penalty */
  offset: boolean;
  /** order in the sheet, for events at the same moment */
  order: number;
}

/** Events in game order (unsaved ones, which have negative ids, after saved ones at the same moment). */
export function sortedEvents(events: SheetEvent[]): SheetEvent[] {
  return [...events].sort((a, b) => a.period - b.period || a.elapsed - b.elapsed
    || (a.id < 0 ? 1 : 0) - (b.id < 0 ? 1 : 0) || Math.abs(a.id) - Math.abs(b.id));
}

export function classOf(rules: Pick<SheetRules, 'classes'>, e: Pick<SheetEvent, 'penaltyClassId' | 'pim'>): PenaltyClassLite | null {
  const byId = e.penaltyClassId != null ? rules.classes.find(c => c.id === e.penaltyClassId) : undefined;
  if (byId) return byId;
  const pim = Number(e.pim);
  return rules.classes.find(c => c.minutes === pim && c.active) || rules.classes.find(c => c.minutes === pim) || null;
}

/** Does this penalty leave the team short-handed? */
export function penaltyCounts(rules: Pick<SheetRules, 'classes'>, e: Pick<SheetEvent, 'penaltyClassId' | 'pim'>): boolean {
  const pim = Number(e.pim) || 0;
  if (pim <= 0) return false;
  const c = classOf(rules, e);
  return c ? c.powerPlay : pim !== 10 && pim < 20;
}

export function penaltyWindows(sheet: Pick<Sheet, 'events'>, rules: SheetRules, skipId?: number | null): PenWindow[] {
  const pens: PenWindow[] = [];
  const goals: { e: SheetEvent; order: number; t: number }[] = [];
  const times = new Set<number>();
  sortedEvents(sheet.events).forEach((e, order) => {
    if (skipId != null && e.id === skipId) return;
    const t = gameTime(rules, e.period, e.elapsed);
    if (e.type === 'penalty') {
      const pim = Number(e.pim) || 0;
      const counts = penaltyCounts(rules, e);
      pens.push({
        event: e, teamId: e.teamId, pim, start: t, end: t + pim * 60, counts,
        minor: counts && pim <= 4, double: counts && pim === 4, cut: false, offset: false, order,
      });
    } else if (e.type === 'goal' && e.strength === 'PP') {
      goals.push({ e, order, t });
    } else {
      return;
    }
    times.add(t);
  });
  for (const t of [...times].sort((a, b) => a - b)) {
    for (const gl of goals) {
      if (gl.t !== t) continue;
      let best: PenWindow | null = null;
      for (const p of pens) {
        if (p.teamId !== gl.e.teamId && p.minor && (p.start < t || p.order < gl.order) && t < p.end && (!best || p.end < best.end)) best = p;
      }
      if (!best) continue;
      if (best.double && !best.cut && t - best.start < 120) {
        best.end = t + 120;
        best.cut = true;
      } else {
        best.end = t;
      }
    }
    offsetAt(pens, t);
  }
  return pens;
}

function offsetAt(pens: PenWindow[], t: number) {
  const list = pens.filter(p => p.counts && p.start === t && p.end > t);
  const teams = [...new Set(list.map(p => p.teamId))];
  if (teams.length !== 2) return;
  const side = (tid: number, major: boolean) => list.filter(p => p.teamId === tid && !p.offset && (p.pim >= 5) === major);
  const pair = (major: boolean) => {
    for (const p of side(teams[0], major)) {
      const q = side(teams[1], major).find(x => x.pim === p.pim);
      if (q) {
        p.offset = q.offset = true;
        p.counts = q.counts = p.minor = q.minor = false;
      }
    }
  };
  pair(true);
  const a = side(teams[0], false);
  const b = side(teams[1], false);
  const busy = list.some(p => p.counts && p.pim >= 5) || pens.some(p => p.counts && p.start < t && t < p.end);
  if (a.length === 1 && b.length === 1 && a[0].pim === b[0].pim && !busy) return; // 4 on 4
  pair(false);
}

/** Skaters a team has at a moment (5, 4 or 3). */
export function manpowerAt(teamId: number, t: number, pens: PenWindow[]): number {
  let n = 0;
  for (const p of pens) if (p.teamId === teamId && p.counts && p.start <= t && t < p.end) n++;
  return 5 - Math.min(2, n);
}

/** The goalie in a team's net at a moment: an id, null for an empty net, undefined when none is recorded. */
export function goalieAt(sheet: Pick<Sheet, 'events'>, rules: SheetRules, teamId: number, t: number): number | null | undefined {
  let g: number | null | undefined;
  for (const e of sortedEvents(sheet.events)) {
    if (e.type === 'goalie' && e.teamId === teamId && gameTime(rules, e.period, e.elapsed) <= t) g = e.playerId ?? null;
  }
  return g;
}

/** The goalie in net now (after every change on the sheet). */
export function currentGoalie(sheet: Pick<Sheet, 'events'>, teamId: number): number | null | undefined {
  let g: number | null | undefined;
  for (const e of sortedEvents(sheet.events)) if (e.type === 'goalie' && e.teamId === teamId) g = e.playerId ?? null;
  return g;
}

/** The last goalie who was in a team's net (to put back after an empty net). */
export function lastRealGoalie(sheet: Pick<Sheet, 'events'>, teamId: number): number | null {
  let g: number | null = null;
  for (const e of sortedEvents(sheet.events)) if (e.type === 'goalie' && e.teamId === teamId && e.playerId) g = e.playerId;
  return g;
}

export interface StrengthGuess {
  strength: Strength;
  /** "5 on 4", "their net was empty" */
  why: string;
}

/** The strength a goal by teamId at this moment was scored at. */
export function suggestStrength(
  sheet: Pick<Sheet, 'events' | 'game'>, rules: SheetRules, teamId: number, period: number, elapsed: number, skipId?: number | null,
): StrengthGuess {
  const other = teamId === sheet.game.homeTeamId ? sheet.game.awayTeamId : sheet.game.homeTeamId;
  const t = gameTime(rules, period, elapsed);
  if (goalieAt(sheet, rules, other, t) === null) return { strength: 'EN', why: 'their net was empty' };
  const pens = penaltyWindows(sheet, rules, skipId);
  const a = manpowerAt(teamId, t, pens);
  const b = manpowerAt(other, t, pens);
  if (a > b) return { strength: 'PP', why: `${a} on ${b}` };
  if (a < b) return { strength: 'SH', why: `${a} on ${b}` };
  return { strength: 'EV', why: a === 5 ? 'full strength' : `${a} on ${b}` };
}

export interface BoxEntry {
  window: PenWindow;
  /** seconds of the penalty left */
  left: number;
}

/** Who is in the penalty box at a moment, per team, the soonest out first. */
export function penaltyBox(sheet: Pick<Sheet, 'events'>, rules: SheetRules, t: number): Record<number, BoxEntry[]> {
  const out: Record<number, BoxEntry[]> = {};
  for (const w of penaltyWindows(sheet, rules)) {
    if (w.start <= t && t < w.end) (out[w.teamId] ??= []).push({ window: w, left: w.end - t });
  }
  for (const k of Object.keys(out)) out[Number(k)].sort((a, b) => a.left - b.left);
  return out;
}

/** The power play on now, if any: which team, how many on how many, and seconds left. */
export function powerPlayNow(sheet: Pick<Sheet, 'events' | 'game'>, rules: SheetRules, t: number): { teamId: number; skaters: string; left: number } | null {
  const pens = penaltyWindows(sheet, rules);
  const H = sheet.game.homeTeamId;
  const A = sheet.game.awayTeamId;
  const h = manpowerAt(H, t, pens);
  const a = manpowerAt(A, t, pens);
  if (h === a) return null;
  const teamId = h > a ? H : A;
  const shortTeam = teamId === H ? A : H;
  // it lasts until the short-handed team's first penalty that counts runs out
  const left = Math.min(...pens.filter(p => p.teamId === shortTeam && p.counts && p.start <= t && t < p.end).map(p => p.end - t));
  return { teamId, skaters: `${Math.max(h, a)} on ${Math.min(h, a)}`, left: Number.isFinite(left) ? left : 0 };
}
