// How the console and the game sheet word things: players, events, times. Pure, for both.
import { classOf, sortedEvents } from './strength';
import { mmss, periodLabel, periodLen } from './time';
import type { RosterPlayer, Sheet, SheetEvent, SheetRules } from './types';

export type TimeMode = 'remaining' | 'elapsed';

export interface Names {
  /** "#12 Gagné" */
  short: (pid: number | null | undefined) => string;
  /** "#12 Olivier Gagné" */
  long: (pid: number | null | undefined) => string;
  /** "12" or "" */
  number: (pid: number | null | undefined) => string;
  player: (pid: number | null | undefined) => RosterPlayer | undefined;
}

/** Player names for a sheet: the number worn in this game, else the roster number. */
export function namesFor(sheet: Pick<Sheet, 'lineup'>, roster: RosterPlayer[]): Names {
  const byId = new Map<number, RosterPlayer>();
  for (const r of roster) if (!byId.has(r.playerId) || r.status !== 'off') byId.set(r.playerId, r);
  const num = (pid: number | null | undefined) => {
    if (!pid) return '';
    return sheet.lineup.find(l => l.playerId === pid)?.number ?? byId.get(pid)?.number ?? '';
  };
  const name = (pid: number | null | undefined, long: boolean) => {
    if (!pid) return '';
    const r = byId.get(pid);
    const n = num(pid);
    const label = r ? (long ? `${r.firstName} ${r.lastName}` : r.lastName) : `Player ${pid}`;
    return n ? `#${n} ${label}` : label;
  };
  return { short: pid => name(pid, false), long: pid => name(pid, true), number: num, player: pid => (pid ? byId.get(pid) : undefined) };
}

/** A moment as the scorekeeper reads it: the clock (time left) or time elapsed in the period. */
export function eventClock(rules: Pick<SheetRules, 'periodLengths'>, e: Pick<SheetEvent, 'period' | 'elapsed'>, mode: TimeMode): string {
  return mmss(mode === 'remaining' ? periodLen(rules, e.period) - e.elapsed : e.elapsed);
}

export function penaltyLength(rules: Pick<SheetRules, 'classes'>, e: Pick<SheetEvent, 'penaltyClassId' | 'pim' | 'infraction'>): string {
  const c = classOf(rules, e);
  const min = `${e.pim ?? 0}:00`;
  if (!c) return min;
  if (c.minutes === 2 || String(e.infraction || '').toLowerCase() === c.name.toLowerCase()) return min;
  return `${c.name} ${min}`;
}

export interface EventLine {
  title: string;
  detail: string;
  tag: string | null;
}

/** "Goal · #12 Gagné" / "#7 Roy, #3 Smith" / "PP" */
export function describeEvent(e: SheetEvent, rules: SheetRules, names: Names): EventLine {
  switch (e.type) {
    case 'goal': {
      const assists = [e.assist1Id, e.assist2Id].filter(Boolean).map(id => names.short(id));
      return {
        title: `Goal${e.playerId ? ` · ${names.short(e.playerId)}` : ''}`,
        detail: assists.length ? `Assists: ${assists.join(', ')}` : e.playerId ? 'Unassisted' : 'Scorer to be added',
        tag: e.strength && e.strength !== 'EV' ? e.strength : null,
      };
    }
    case 'penalty':
      return {
        title: `Penalty · ${e.playerId ? names.short(e.playerId) : 'Bench'}`,
        detail: `${e.infraction || 'Penalty'} · ${penaltyLength(rules, e)}${e.servedById ? ` · served by ${names.short(e.servedById)}` : ''}`,
        tag: e.pim != null && e.pim >= 5 ? `${e.pim}` : null,
      };
    case 'goalie':
      return e.playerId
        ? { title: `Goalie · ${names.short(e.playerId)}`, detail: e.period === 1 && e.elapsed === 0 ? 'Starting goalie' : 'In net', tag: null }
        : { title: 'Goalie pulled', detail: 'Empty net', tag: 'EN' };
    case 'timeout':
      return { title: 'Timeout', detail: '', tag: null };
  }
}

/** Events in game order, grouped by period. */
export function eventsByPeriod(sheet: Pick<Sheet, 'events'>): { period: number; events: SheetEvent[] }[] {
  const out: { period: number; events: SheetEvent[] }[] = [];
  for (const e of sortedEvents(sheet.events)) {
    let g = out.find(x => x.period === e.period);
    if (!g) {
      g = { period: e.period, events: [] };
      out.push(g);
    }
    g.events.push(e);
  }
  return out;
}

export function shotsFor(sheet: Pick<Sheet, 'shots'>, teamId: number, period?: number): number {
  return sheet.shots.filter(s => s.teamId === teamId && (period == null || s.period === period)).reduce((n, s) => n + s.shots, 0);
}

export { periodLabel };
