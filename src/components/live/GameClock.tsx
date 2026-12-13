'use client';
// The game clock, ticking in the browser from the last clock state the server sent.
import { useEffect, useState } from 'react';

export interface ClockFields {
  status: string;
  period: number;
  intermission: boolean;
  clockMode: string;
  clockRemainingMs: number | null;
  clockRunning: boolean;
  /** ms since epoch, or an ISO string */
  clockStartedAt: number | string | null;
  finalType?: string | null;
}

function remaining(c: ClockFields, now: number): number | null {
  if (c.clockRemainingMs == null || c.clockMode === 'arena') return null;
  if (!c.clockRunning || !c.clockStartedAt) return c.clockRemainingMs;
  const started = typeof c.clockStartedAt === 'number' ? c.clockStartedAt : Date.parse(c.clockStartedAt);
  return Math.max(0, c.clockRemainingMs - Math.max(0, now - started));
}

function periodName(p: number, regulation: number): string {
  if (p <= 0) return '';
  if (p <= regulation) return ['1st', '2nd', '3rd', '4th', '5th'][p - 1] || `${p}th`;
  const ot = p - regulation;
  return ot === 1 ? 'OT' : `${ot}OT`;
}

export function clockText(c: ClockFields, now: number, regulation = 3): string {
  if (c.status === 'final') return c.finalType === 'OT' ? 'Final/OT' : c.finalType === 'SO' ? 'Final/SO' : 'Final';
  if (c.status !== 'live') return '';
  if (c.intermission) return `End ${periodName(c.period, regulation)}`;
  const rem = remaining(c, now);
  const p = periodName(c.period, regulation);
  if (rem == null) return p;
  const s = Math.ceil(rem / 1000);
  return `${p} ${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

export function GameClock({ clock, regulation = 3, className }: { clock: ClockFields; regulation?: number; className?: string }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!clock.clockRunning || clock.status !== 'live') return;
    const t = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(t);
  }, [clock.clockRunning, clock.status]);
  return <span className={className} suppressHydrationWarning>{clockText(clock, now, regulation)}</span>;
}
