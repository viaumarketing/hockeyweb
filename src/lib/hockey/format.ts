// How hockey numbers read: periods, the game clock, records, percentages.
import { formatTime } from '@/lib/dates';

export const POSITIONS: Record<string, string> = {
  C: 'Centre', LW: 'Left Wing', RW: 'Right Wing', F: 'Forward', D: 'Defence', G: 'Goalie',
};
export const posName = (p: string | null | undefined) => (p ? POSITIONS[p] || p : '');
export const isGoalie = (p: string | null | undefined) => p === 'G';

export function mmss(sec: number | null | undefined): string {
  const s = Math.max(0, Math.round(Number(sec) || 0));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** '12:34' → 754; '5' → 300 (minutes). */
export function parseMMSS(str: string | null | undefined): number | null {
  if (str == null || str === '') return null;
  const s = String(str).trim();
  if (/^\d+$/.test(s)) return Number(s) * 60;
  const m = s.match(/^(\d{1,3}):(\d{1,2})$/);
  if (!m || Number(m[2]) > 59) return null;
  return Number(m[1]) * 60 + Number(m[2]);
}

/** 1st, 2nd, 3rd, OT, 2OT... (regulation periods count from the league's setting). */
export function periodLabel(p: number | null | undefined, regulation = 3): string {
  const n = Number(p);
  if (!n) return '';
  if (n <= regulation) return ['1st', '2nd', '3rd', '4th'][n - 1] || `${n}th`;
  const ot = n - regulation;
  return ot === 1 ? 'OT' : `${ot}OT`;
}

export interface ClockState {
  clockMode?: string | null;
  clockRemainingMs?: number | null;
  clockRunning?: boolean | null;
  clockStartedAt?: Date | string | number | null;
}

/** Milliseconds left on the game clock now; null when the arena clock keeps time. */
export function clockRemainingMs(g: ClockState, now: number = Date.now(), anyMode = false): number | null {
  if (g.clockRemainingMs == null || (g.clockMode === 'arena' && !anyMode)) return null;
  if (!g.clockRunning || !g.clockStartedAt) return g.clockRemainingMs;
  const started = new Date(g.clockStartedAt).getTime();
  return Math.max(0, g.clockRemainingMs - Math.max(0, now - started));
}

export interface StatusGame extends ClockState {
  status: string;
  period?: number | null;
  intermission?: boolean | null;
  finalType?: string | null;
  time?: string | null;
}

/** 'Final/OT', '2nd 12:04', 'End 1st', '7:30 PM', 'Postponed' */
export function statusText(g: StatusGame, regulation = 3, now = Date.now()): string {
  switch (g.status) {
    case 'final':
      return g.finalType && g.finalType !== 'REG' ? `Final/${g.finalType}` : 'Final';
    case 'live': {
      const pl = periodLabel(g.period || 1, regulation) || '1st';
      if (g.intermission) return `End ${pl}`;
      const rem = clockRemainingMs(g, now);
      return rem != null ? `${pl} ${mmss(Math.ceil(rem / 1000))}` : pl;
    }
    case 'postponed':
      return 'Postponed';
    case 'cancelled':
      return 'Cancelled';
    default:
      return formatTime(g.time);
  }
}

/** .917, 1.000 */
export function pct(n: number | null | undefined, digits = 3): string {
  if (n == null || Number.isNaN(n)) return '-';
  const s = Number(n).toFixed(digits);
  return s.startsWith('0') ? s.slice(1) : s;
}

export function fixed(n: number | null | undefined, digits = 2): string {
  if (n == null || Number.isNaN(n)) return '-';
  return Number(n).toFixed(digits);
}

export const plusMinus = (n: number | null | undefined) => (Number(n) > 0 ? `+${n}` : String(n || 0));
export const toi = (sec: number | null | undefined) => (sec == null ? '-' : mmss(Math.round(sec)));

/** How long a video runs: '2 h 31 min', '48 min' */
export function runtime(sec: number | null | undefined): string {
  const m = Math.round((Number(sec) || 0) / 60);
  if (m < 1) return 'under a minute';
  return m >= 60 ? `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')} min` : `${m} min`;
}

export type GameStatus = 'scheduled' | 'live' | 'final' | 'postponed' | 'cancelled';
export const GAME_STATUSES: GameStatus[] = ['scheduled', 'live', 'final', 'postponed', 'cancelled'];
export const GAME_TYPES = ['regular', 'playoff', 'exhibition'] as const;
export const ROSTER_STATUSES = ['active', 'ap', 'injured', 'suspended', 'inactive', 'released', 'traded'] as const;
/** The letter a player wears: C or A. */
export const LETTER_LABEL: Record<string, string> = { C: 'Captain', A: 'Assistant captain' };
export const ROSTER_STATUS_LABEL: Record<string, string> = {
  active: 'Active', ap: 'Affiliate (AP)', injured: 'Injured', suspended: 'Suspended', inactive: 'Inactive', released: 'Released', traded: 'Traded',
};
