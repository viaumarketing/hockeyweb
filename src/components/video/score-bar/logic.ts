// The score bar for live streams: what it shows and when, as pure functions shared by the overlay
// page (a browser source in OBS or vMix), the bar over the watch page's player and the office box
// that gives the address. No React and no database, so it is tested on its own. The bar's words
// are in the league's language: pass its translator (English when none is given).
import { translator, type Translator } from '@/lib/i18n';
import { endOfPeriod, finalText, periodText } from '@/lib/site/i18n';

/** Where the bar sits on the 1920×1080 page: ?pos= */
export const POSITIONS = ['top-left', 'top-right', 'bottom-left', 'bottom-right', 'top'] as const;
export type Position = (typeof POSITIONS)[number];

export const POSITION_LABEL: Record<Position, string> = {
  'top-left': 'Top left',
  'top-right': 'Top right',
  'bottom-left': 'Bottom left',
  'bottom-right': 'Bottom right',
  top: 'Top centre',
};

const first = (v: unknown) => (Array.isArray(v) ? v[0] : v);

/** ?pos=, top left unless it names one of the positions. */
export function readPosition(v: unknown): Position {
  const s = String(first(v) ?? '').toLowerCase();
  return (POSITIONS as readonly string[]).includes(s) ? (s as Position) : 'top-left';
}

/** ?shots=1 */
export function readFlag(v: unknown): boolean {
  return ['1', 'true', 'yes', 'on'].includes(String(first(v) ?? '').toLowerCase());
}

/** The address with its options (the default position needs none). */
export function withOptions(address: string, o: { pos: Position; shots: boolean }): string {
  const q = new URLSearchParams();
  if (o.pos !== 'top-left') q.set('pos', o.pos);
  if (o.shots) q.set('shots', '1');
  const s = q.toString();
  return s ? `${address}?${s}` : address;
}

export interface ScoreBarTeam {
  id: number;
  /** "HAW" */
  abbr: string;
  /** "Brandon Hawks" */
  fullName: string;
  /** its colour, and the text colour that reads on it */
  color: string;
  text: string;
  /** /media/... or null */
  logo: string | null;
}

/** A penalty that leaves a team short-handed, in seconds from the opening face-off. */
export interface PenaltySpan {
  teamId: number;
  start: number;
  end: number;
}

export interface ScoreBarState {
  id: number;
  leagueId: number;
  status: string;
  period: number;
  intermission: boolean;
  clockMode: string;
  clockRemainingMs: number | null;
  clockRunning: boolean;
  /** ms since the epoch, on the server's clock */
  clockStartedAt: number | null;
  homeScore: number;
  awayScore: number;
  finalType: string | null;
  version: number;
  regulation: number;
  /** seconds in each period: index 1 is the 1st (as the scoring console has them) */
  periodLengths: number[];
  /** what shows before puck drop: "7:30 PM", or the day when it isn't today */
  start: string;
  home: ScoreBarTeam;
  away: ScoreBarTeam;
  shots: { home: number; away: number };
  /** live games only */
  pens: PenaltySpan[];
  /** goals in the shootout so far, while one is going */
  shootout: { home: number; away: number } | null;
}

/** What the state addresses answer. game is null when there is nothing to show (a camera between games). */
export interface ScoreBarPayload {
  serverNow: number;
  game: ScoreBarState | null;
}

type Clock = Pick<ScoreBarState, 'status' | 'period' | 'intermission' | 'clockMode' | 'clockRemainingMs' | 'clockRunning' | 'clockStartedAt' | 'periodLengths'>;

function lengthOf(s: Pick<ScoreBarState, 'periodLengths'>, p: number): number {
  const a = s.periodLengths;
  return a[p] ?? a[a.length - 1] ?? 1200;
}

/**
 * Milliseconds left in the period at `now` (the server's time). Null when the bar shows no clock:
 * the game isn't on, or it is timed on the arena clock.
 */
export function clockLeftMs(s: Clock, now: number): number | null {
  if (s.status !== 'live' || s.clockMode === 'arena') return null;
  if (s.intermission) return 0;
  const base = s.clockRemainingMs ?? lengthOf(s, s.period || 1) * 1000;
  if (!s.clockRunning || s.clockStartedAt == null) return Math.max(0, base);
  return Math.max(0, base - Math.max(0, now - s.clockStartedAt));
}

/** "12:34", or "0:42.3" in the last minute. Rounded up, so it reads 0:00.0 only at the horn. */
export function clockShown(ms: number): string {
  const tenths = Math.ceil(Math.max(0, ms) / 100);
  if (tenths < 600) return `0:${(tenths / 10).toFixed(1).padStart(4, '0')}`;
  const s = Math.ceil(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** The status end of the bar: the period, and the clock when there is one. */
export function statusOf(s: ScoreBarState, now: number, t: Translator = translator('en')): { period: string; clock: string | null } {
  switch (s.status) {
    case 'final':
      return { period: finalText(t, s.finalType), clock: null };
    case 'live': {
      if (s.shootout) return { period: t('Shootout|bar'), clock: null };
      const p = periodText(t, s.period || 1, s.regulation) || periodText(t, 1);
      if (s.intermission) return { period: endOfPeriod(t, p), clock: null };
      const ms = clockLeftMs(s, now);
      return { period: p, clock: ms == null ? null : clockShown(ms) };
    }
    case 'postponed':
      return { period: t('Postponed'), clock: null };
    case 'cancelled':
      return { period: t('Cancelled'), clock: null };
    default:
      return { period: s.start || t('Soon'), clock: null };
  }
}

/** Seconds from the opening face-off at `now`; null when the clock isn't kept here. */
export function gameSecondsNow(s: Clock, now: number): number | null {
  const left = clockLeftMs(s, now);
  if (left == null) return null;
  const p = s.period || 1;
  let t = 0;
  for (let i = 1; i < p; i++) t += lengthOf(s, i);
  const len = lengthOf(s, p);
  return t + Math.max(0, Math.min(len, len - left / 1000));
}

export interface PowerPlay {
  teamId: number;
  /** "5 on 4" */
  skaters: string;
  /** seconds until the short-handed team's first penalty ends */
  left: number;
}

/** The power play at game second t, from the penalties that leave a team short-handed. */
export function powerPlayAt(pens: PenaltySpan[], t: number, homeId: number, awayId: number): PowerPlay | null {
  const on = (teamId: number) => pens.filter(p => p.teamId === teamId && p.start <= t && t < p.end);
  const h = on(homeId);
  const a = on(awayId);
  const hn = 5 - Math.min(2, h.length);
  const an = 5 - Math.min(2, a.length);
  if (hn === an) return null;
  const short = hn < an ? h : a;
  return {
    teamId: hn > an ? homeId : awayId,
    skaters: `${Math.max(hn, an)} on ${Math.min(hn, an)}`,
    left: Math.max(0, Math.min(...short.map(p => p.end - t))),
  };
}

/** A power play's skaters in the bar's language: "5 on 3" / "5 contre 3". */
export function skatersText(t: Translator, skaters: string): string {
  const m = /^(\d) on (\d)$/.exec(skaters);
  return m ? t('{a} on {b}|skaters', { a: m[1], b: m[2] }) : skaters;
}

/** The power play on now, if the bar can tell (a live game with the clock run in the console). */
export function powerPlayNow(s: ScoreBarState, now: number): PowerPlay | null {
  if (s.status !== 'live' || s.shootout || !s.pens.length) return null;
  const t = gameSecondsNow(s, now);
  return t == null ? null : powerPlayAt(s.pens, t, s.home.id, s.away.id);
}

/** "1:23" for the time left on a power play (whole seconds, rounded up). */
export function ppClock(sec: number): string {
  const s = Math.max(0, Math.ceil(sec - 1e-6));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** A live update (/api/live, event "game") applied to the bar. Older versions are left out. */
export function applyTicker(s: ScoreBarState, d: Record<string, unknown>): ScoreBarState {
  if (Number(d.id) !== s.id) return s;
  const v = Number(d.version);
  if (Number.isFinite(v) && v < s.version) return s;
  const num = (x: unknown, cur: number) => (typeof x === 'number' && Number.isFinite(x) ? x : cur);
  const numOrNull = (x: unknown, cur: number | null) => (x === null ? null : typeof x === 'number' && Number.isFinite(x) ? x : cur);
  return {
    ...s,
    status: typeof d.status === 'string' ? d.status : s.status,
    period: num(d.period, s.period),
    intermission: typeof d.intermission === 'boolean' ? d.intermission : s.intermission,
    clockMode: typeof d.clockMode === 'string' ? d.clockMode : s.clockMode,
    clockRemainingMs: numOrNull(d.clockRemainingMs, s.clockRemainingMs),
    clockRunning: typeof d.clockRunning === 'boolean' ? d.clockRunning : s.clockRunning,
    clockStartedAt: numOrNull(d.clockStartedAt, s.clockStartedAt),
    homeScore: num(d.homeScore, s.homeScore),
    awayScore: num(d.awayScore, s.awayScore),
    finalType: d.finalType === null || typeof d.finalType === 'string' ? (d.finalType as string | null) : s.finalType,
    version: Number.isFinite(v) ? v : s.version,
  };
}

/** Changes that need the whole state again (penalties, shots): all but the clock and the video. */
export function refetchOn(change: unknown): boolean {
  return change !== 'clock' && change !== 'video';
}

/** The answer of a state address replaces what the bar has, unless it is older than a live update already shown. */
export function newerState(cur: ScoreBarState | null, next: ScoreBarState | null): ScoreBarState | null {
  if (cur && next && cur.id === next.id && next.version < cur.version) return cur;
  return next;
}

/** How far the server's clock is ahead of this one, from a request sent at t0 and answered at t1. */
export function skewFrom(t0: number, t1: number, serverNow: number): number {
  if (!Number.isFinite(serverNow) || t1 < t0) return 0;
  return Math.round(serverNow - (t0 + t1) / 2);
}
