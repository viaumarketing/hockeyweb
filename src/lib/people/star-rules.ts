// Players of the week and of the month, the rules: what a week and a month are, how the stats rank
// the players for each pick, and how a pick reads. Pure: no database (src/lib/people/stars.ts has that).
import type { StarLine } from '@/db/schema/types';
import { addDays, dayOfWeek, MONTHS, MONTHS_LONG } from '@/lib/dates';

export type StarPeriod = 'week' | 'month';
export type StarSlot = 'forward' | 'defence' | 'rookie' | 'goalie';

export const PERIODS: StarPeriod[] = ['week', 'month'];
export const SLOTS: StarSlot[] = ['forward', 'defence', 'rookie', 'goalie'];
export const isPeriod = (v: unknown): v is StarPeriod => v === 'week' || v === 'month';
export const isSlot = (v: unknown): v is StarSlot => typeof v === 'string' && (SLOTS as string[]).includes(v);

/** Whether the league picks players of the week (or month): on unless the office turned it off. */
export const starsOn = (league: { settings?: { stars?: { week?: boolean; month?: boolean } } | null }, period: StarPeriod) => league.settings?.stars?.[period] !== false;

export const SLOT_LABEL: Record<StarSlot, string> = { forward: 'Forward', defence: 'Defence', rookie: 'Rookie', goalie: 'Goalie' };
export const PERIOD_TITLE: Record<StarPeriod, string> = { week: 'Players of the week', month: 'Players of the month' };
/** How the stats choose each pick, in words, for the office. */
export const SLOT_HOW: Record<StarSlot, string> = {
  forward: 'The forward with the most points, then goals.',
  defence: 'The defenceman with the most points, then goals.',
  rookie: 'The rookie skater with the most points who isn’t already a pick (a rookie goalie if no rookie skater scored).',
  goalie: 'The goalie with the most wins and shutouts, then the best save percentage. Goalies who played less than most of a game don’t count.',
};

const FORWARDS = new Set(['C', 'LW', 'RW', 'F']);
export const isForward = (position: string) => FORWARDS.has(position);

// ---- Weeks and months ----

export interface PeriodRange { start: string; end: string }

/** The week (Monday to Sunday) a day is in. */
export function weekOf(day: string): PeriodRange {
  const start = addDays(day, -((dayOfWeek(day) + 6) % 7));
  return { start, end: addDays(start, 6) };
}

/** The calendar month a day is in. */
export function monthOf(day: string): PeriodRange {
  const y = Number(day.slice(0, 4)), m = Number(day.slice(5, 7));
  const next = m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, '0')}-01`;
  return { start: `${day.slice(0, 7)}-01`, end: addDays(next, -1) };
}

export const periodOf = (period: StarPeriod, day: string): PeriodRange => (period === 'week' ? weekOf(day) : monthOf(day));

/** The latest week and month that are over, on the league's calendar. */
export function endedPeriods(today: string): Record<StarPeriod, PeriodRange> {
  return { week: weekOf(addDays(weekOf(today).start, -1)), month: monthOf(addDays(monthOf(today).start, -1)) };
}

/** The weeks or months that have games, newest first. */
export function periodsOf(period: StarPeriod, gameDays: Iterable<string>): PeriodRange[] {
  const m = new Map<string, PeriodRange>();
  for (const d of gameDays) {
    const r = periodOf(period, d);
    m.set(r.start, r);
  }
  return [...m.values()].sort((a, b) => b.start.localeCompare(a.start));
}

/** 'Dec 7–13, 2026', 'Nov 30 – Dec 6, 2026', 'Dec 28, 2026 – Jan 3, 2027'; 'December 2026'. */
export function periodName(period: StarPeriod, start: string, end?: string): string {
  const y1 = start.slice(0, 4), m1 = Number(start.slice(5, 7)) - 1, d1 = Number(start.slice(8, 10));
  if (period === 'month') return `${MONTHS_LONG[m1]} ${y1}`;
  const e = end ?? addDays(start, 6);
  const y2 = e.slice(0, 4), m2 = Number(e.slice(5, 7)) - 1, d2 = Number(e.slice(8, 10));
  if (y1 !== y2) return `${MONTHS[m1]} ${d1}, ${y1} – ${MONTHS[m2]} ${d2}, ${y2}`;
  if (m1 !== m2) return `${MONTHS[m1]} ${d1} – ${MONTHS[m2]} ${d2}, ${y2}`;
  return `${MONTHS[m1]} ${d1}–${d2}, ${y2}`;
}

/** 'Player of the week, Dec 7–13, 2026' style headline words: 'Forward of the week'. */
export const slotTitle = (slot: StarSlot, period: StarPeriod) => `${SLOT_LABEL[slot] === 'Defence' ? 'Defenceman' : SLOT_LABEL[slot]} of the ${period}`;

// ---- Ranking ----

export interface StarCandidate {
  playerId: number;
  teamId: number | null;
  name: string;
  lastName: string;
  position: string;
  rookie: boolean;
  line: StarLine;
}

/** Most points, then goals, game-winners, plus-minus; fewer games breaks what is left. */
export function bySkater(a: StarCandidate, b: StarCandidate): number {
  const x = a.line, y = b.line;
  return (y.pts ?? 0) - (x.pts ?? 0) || (y.g ?? 0) - (x.g ?? 0) || (y.gwg ?? 0) - (x.gwg ?? 0) || (y.pm ?? 0) - (x.pm ?? 0)
    || x.gp - y.gp || a.lastName.localeCompare(b.lastName) || a.playerId - b.playerId;
}

/** Most wins and shutouts, then save percentage, goals-against average, games. */
export function byGoalie(a: StarCandidate, b: StarCandidate): number {
  const x = a.line, y = b.line;
  return ((y.w ?? 0) + (y.so ?? 0)) - ((x.w ?? 0) + (x.so ?? 0)) || (y.svPct ?? -1) - (x.svPct ?? -1) || (x.gaa ?? 99) - (y.gaa ?? 99)
    || y.gp - x.gp || a.lastName.localeCompare(b.lastName) || a.playerId - b.playerId;
}

export type StarBoard = Record<StarSlot, StarCandidate[]>;

/**
 * Who can be each pick, best first. Skaters need a point; goalies need most of a game in net
 * (`minToi` seconds, given with each goalie's `toi`). The rookie list is the rookie skaters who
 * scored, then (behind them) the rookie goalies.
 */
export function rankBoard(skaters: StarCandidate[], goalies: (StarCandidate & { toi: number })[], minToi: number): StarBoard {
  const scored = skaters.filter(s => s.position !== 'G' && (s.line.pts ?? 0) > 0).sort(bySkater);
  const inNet = goalies.filter(g => g.toi >= minToi).sort(byGoalie).map(({ toi: _t, ...g }) => g);
  return {
    forward: scored.filter(s => isForward(s.position)),
    defence: scored.filter(s => s.position === 'D'),
    rookie: [...scored.filter(s => s.rookie), ...inNet.filter(g => g.rookie)],
    goalie: inNet,
  };
}

/**
 * The period's picks: four different players. `fixed`: the office's own choices, which stay (a
 * player no other pick can take, or null: the office left that pick out); the rest go, in this
 * order, to the best player not picked yet.
 */
export function pickStars(board: StarBoard, fixed: Partial<Record<StarSlot, number | null>> = {}): Partial<Record<StarSlot, StarCandidate>> {
  const taken = new Set(Object.values(fixed).filter((x): x is number => typeof x === 'number'));
  const out: Partial<Record<StarSlot, StarCandidate>> = {};
  for (const slot of ['forward', 'defence', 'goalie', 'rookie'] as StarSlot[]) {
    if (Object.hasOwn(fixed, slot)) continue;
    const c = board[slot].find(x => !taken.has(x.playerId));
    if (!c) continue;
    taken.add(c.playerId);
    out[slot] = c;
  }
  return out;
}

// ---- How a pick reads ----

const pct = (v: number | null | undefined) => (v == null ? '–' : v >= 1 ? '1.000' : v.toFixed(3).replace(/^0/, ''));
const signed = (n: number) => (n > 0 ? `+${n}` : String(n));

export const isGoalieLine = (line: StarLine) => line.w != null || line.sa != null;

/** The numbers a pick's card shows: label and value. */
export function starStats(line: StarLine): { k: string; v: string }[] {
  if (isGoalieLine(line)) {
    const rec = `${line.w ?? 0}-${line.l ?? 0}-${line.otl ?? 0}`;
    return [
      { k: 'GP', v: String(line.gp) }, { k: 'W-L-OT', v: rec }, { k: 'SV%', v: pct(line.svPct) }, { k: 'GAA', v: line.gaa == null ? '–' : line.gaa.toFixed(2) },
      ...(line.so ? [{ k: 'SO', v: String(line.so) }] : []),
    ];
  }
  return [
    { k: 'GP', v: String(line.gp) }, { k: 'G', v: String(line.g ?? 0) }, { k: 'A', v: String(line.a ?? 0) }, { k: 'PTS', v: String(line.pts ?? 0) },
    ...(line.pm ? [{ k: '+/-', v: signed(line.pm) }] : []),
  ];
}

/** A few words for a small space: '4 G, 3 A, 7 PTS' or '3-0-0, .951 SV%, 1 SO'. */
export function starShort(line: StarLine): string {
  if (isGoalieLine(line)) return `${line.w ?? 0}-${line.l ?? 0}-${line.otl ?? 0}, ${pct(line.svPct)} SV%${line.so ? `, ${line.so} SO` : ''}`;
  return `${line.g ?? 0} G, ${line.a ?? 0} A, ${line.pts ?? 0} PTS`;
}

/** One line of words: '4 goals and 3 assists in 3 games' or '3-0-0, .951, 1.33 GAA, 1 shutout in 3 games'. */
export function starSummary(line: StarLine): string {
  const games = `${line.gp} ${line.gp === 1 ? 'game' : 'games'}`;
  const n = (v: number | undefined, one: string) => `${v ?? 0} ${(v ?? 0) === 1 ? one : `${one}s`}`;
  if (isGoalieLine(line)) {
    const bits = [`${line.w ?? 0}-${line.l ?? 0}-${line.otl ?? 0}`, `${pct(line.svPct)} save percentage`, `${line.gaa == null ? '–' : line.gaa.toFixed(2)} GAA`];
    if (line.so) bits.push(n(line.so, 'shutout'));
    return `${bits.join(', ')} in ${games}`;
  }
  const pts = `${n(line.g, 'goal')} and ${n(line.a, 'assist')} (${n(line.pts, 'point')}) in ${games}`;
  return line.pm ? `${pts}, ${signed(line.pm)}` : pts;
}
