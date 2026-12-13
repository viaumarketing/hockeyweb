// Game time for the console: period lengths, the clock, and moments of the game counted in
// seconds from the opening face-off ("game time"), which is how penalties and goalie changes
// are lined up with each other.
import type { SheetGame, SheetRules } from './types';

export const MAX_PERIOD = 12;

/** Seconds in a period (the console's rules carry them, worked out by the server). */
export function periodLen(rules: Pick<SheetRules, 'periodLengths'>, p: number): number {
  const a = rules.periodLengths;
  return a[p] ?? a[a.length - 1] ?? 1200;
}

/** Period lengths for a game: regulation, then overtime (longer in the playoffs). */
export function periodLengths(regulation: number, minutes: number, otMinutes: number, playoffOtMinutes: number, gameType: string): number[] {
  const out = [0];
  for (let p = 1; p <= MAX_PERIOD; p++) {
    if (p <= regulation) out.push(minutes * 60);
    else out.push((gameType === 'playoff' ? playoffOtMinutes : otMinutes || 5) * 60);
  }
  return out;
}

/** Seconds from the opening face-off. */
export function gameTime(rules: Pick<SheetRules, 'periodLengths'>, period: number, elapsed: number): number {
  let t = 0;
  for (let i = 1; i < period; i++) t += periodLen(rules, i);
  return t + elapsed;
}

/** Milliseconds left on the clock now (the stored clock, whatever the clock mode). */
export function remainingMs(g: Pick<SheetGame, 'clockRemainingMs' | 'clockRunning' | 'clockStartedAt' | 'period'>, rules: Pick<SheetRules, 'periodLengths'>, now: number): number {
  if (g.clockRemainingMs == null) return periodLen(rules, g.period || 1) * 1000;
  if (!g.clockRunning || g.clockStartedAt == null) return g.clockRemainingMs;
  return Math.max(0, g.clockRemainingMs - Math.max(0, now - g.clockStartedAt));
}

/** Whole seconds into the current period, from the clock (ended period: its length). */
export function elapsedNow(g: SheetGame, rules: Pick<SheetRules, 'periodLengths'>, now: number): number {
  const len = periodLen(rules, g.period || 1);
  if (g.intermission) return len;
  return Math.max(0, Math.min(len, len - Math.ceil(remainingMs(g, rules, now) / 1000)));
}

/** "4:05" */
export function mmss(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** The clock as shown: "4:05", or "0:42.3" in the last minute. */
export function clockFace(ms: number, tenths = true): string {
  if (tenths && ms < 60_000) {
    const t = Math.max(0, Math.ceil(ms / 100)) / 10;
    return `0:${t.toFixed(1).padStart(4, '0')}`;
  }
  return mmss(Math.ceil(ms / 1000));
}

/** 1st, 2nd, 3rd, OT, 2OT */
export function periodLabel(p: number, regulation = 3): string {
  if (!p) return '';
  if (p <= regulation) return ['1st', '2nd', '3rd', '4th'][p - 1] || `${p}th`;
  const ot = p - regulation;
  return ot === 1 ? 'OT' : `${ot}OT`;
}

/** "the 2nd period", "overtime", "the 2nd overtime" */
export function periodName(p: number, regulation = 3): string {
  if (p <= regulation) return `${periodLabel(p, regulation)} period`;
  const ot = p - regulation;
  return ot === 1 ? 'overtime' : `${ordinal(ot)} overtime`;
}

export function ordinal(n: number): string {
  const v = n % 100;
  return `${n}${v >= 11 && v <= 13 ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] || 'th'}`;
}

/** "12:34" or "1234" or "12.34" → seconds; null when it can't be read. */
export function parseClock(v: string): number | null {
  const s = String(v ?? '').trim().replace(/[.,;]/, ':');
  if (!s) return null;
  let m: number;
  let sec: number;
  if (s.includes(':')) {
    const [a, b] = s.split(':');
    m = Number(a || '0');
    sec = Number(b || '0');
  } else if (s.length >= 3) {
    m = Number(s.slice(0, -2));
    sec = Number(s.slice(-2));
  } else {
    m = Number(s);
    sec = 0;
  }
  if (!Number.isFinite(m) || !Number.isFinite(sec) || m < 0 || sec < 0 || sec >= 60) return null;
  return m * 60 + sec;
}
