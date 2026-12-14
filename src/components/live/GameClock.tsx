'use client';
// The game clock, ticking in the browser from the last clock state the server sent.
import { useEffect, useState } from 'react';
import { translator, type Translator } from '@/lib/i18n';
import { useT } from '@/lib/i18n/client';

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

const EN = translator('en');

function periodName(p: number, regulation: number, t: Translator): string {
  if (p <= 0) return '';
  if (p <= regulation) return ['1st', '2nd', '3rd', '4th', '5th'].map(x => t(x))[p - 1] || t('{n}th|period', { n: p });
  const ot = p - regulation;
  return ot === 1 ? t('OT') : t('{n}OT', { n: ot });
}

/** The clock as text ('2nd 12:34', 'End 1st', 'Final/OT'), in the site's language when `t` is given. */
export function clockText(c: ClockFields, now: number, regulation = 3, t: Translator = EN): string {
  if (c.status === 'final') return c.finalType === 'OT' ? t('Final/OT') : c.finalType === 'SO' ? t('Final/SO') : t('Final');
  if (c.status !== 'live') return '';
  if (c.intermission) return t('End {period}', { period: periodName(c.period, regulation, t) });
  const rem = remaining(c, now);
  const p = periodName(c.period, regulation, t);
  if (rem == null) return p;
  const s = Math.ceil(rem / 1000);
  return `${p} ${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

export function GameClock({ clock, regulation = 3, className }: { clock: ClockFields; regulation?: number; className?: string }) {
  const t = useT();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!clock.clockRunning || clock.status !== 'live') return;
    const t = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(t);
  }, [clock.clockRunning, clock.status]);
  return <span className={className} suppressHydrationWarning>{clockText(clock, now, regulation, t)}</span>;
}
