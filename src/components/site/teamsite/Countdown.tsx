'use client';
// Days, hours, minutes and seconds to the start of a team's next game, ticking in the browser.
import { useEffect, useState } from 'react';
import { useT } from '@/lib/i18n/client';

function parts(ms: number): [number, string][] {
  const s = Math.max(0, Math.floor(ms / 1000));
  return [
    [Math.floor(s / 86_400), 'Days'],
    [Math.floor(s / 3600) % 24, 'Hours'],
    [Math.floor(s / 60) % 60, 'Min'],
    [s % 60, 'Sec'],
  ];
}

export function Countdown({ at, label }: { at: number; label: string }) {
  // the server's time first, then the visitor's (the digits are allowed to differ on hydration)
  const t = useT();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const left = at - now;
  if (left <= 0) return <p className="font-display text-2xl font-bold uppercase" suppressHydrationWarning>{t('Game time')}</p>;
  return (
    <div role="timer" aria-label={label} className="flex gap-2 sm:gap-3">
      {parts(left).map(([v, unit]) => (
        <div key={unit} className="min-w-14 rounded-lg bg-black/20 px-2 py-1.5 text-center ring-1 ring-inset ring-white/15 sm:min-w-16">
          <span className="score block text-2xl leading-none sm:text-3xl" suppressHydrationWarning aria-hidden>{String(v).padStart(2, '0')}</span>
          <span className="mt-1 block text-[0.65rem] font-semibold uppercase tracking-wider opacity-75" aria-hidden>{t(`${unit}|countdown`)}</span>
        </div>
      ))}
    </div>
  );
}
