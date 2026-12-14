'use client';
// A small "Goal!" note at the bottom of the screen when a game of the league scores while the page
// is open: who scored, for which team, and the score. One per page (the league layout mounts it);
// it listens to the league's live updates and reads the goal from /api/live/state.
import Link from 'next/link';
import { useCallback, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { useT } from '@/lib/i18n/client';
import { periodText, strengthText } from '@/lib/i18n/hockey';
import { useLive } from './useLive';

interface Toast { key: string; gameId: number; title: string; line: string; score: string }
interface Side { abbr: string; score: number }
interface State { id: number; status: string; home: Side; away: Side; lastGoal: null | { id: number; team: string; scorer: string | null; strength: string | null; period: string; time: string; at: number | null } }

const SHOW_MS = 9000;

export function GoalToasts({ leagueId, gameBase }: { leagueId: number; gameBase: string }) {
  const t = useT();
  const [toasts, setToasts] = useState<Toast[]>([]);
  const known = useRef(new Map<number, number>());
  const told = useRef(new Set<number>());

  const drop = useCallback((key: string) => setToasts(list => list.filter(x => x.key !== key)), []);

  const onEvent = useCallback((event: string, data: Record<string, unknown>) => {
    if (event !== 'game') return;
    const id = Number(data.id);
    if (!id) return;
    const total = Number(data.homeScore ?? 0) + Number(data.awayScore ?? 0);
    const prev = known.current.get(id);
    known.current.set(id, total);
    const scored = prev === undefined ? data.change === 'score' && total > 0 : total > prev;
    if (!scored) return;
    fetch(`/api/live/state?ids=${id}`, { cache: 'no-store' })
      .then(r => (r.ok ? r.json() : null))
      .then((res: { games?: State[] } | null) => {
        const s = res?.games?.[0];
        const g = s?.lastGoal;
        if (!s || !g || told.current.has(g.id) || (g.at && Date.now() - g.at > 3 * 60_000)) return;
        told.current.add(g.id);
        const key = `${g.id}`;
        setToasts(list => [...list.slice(-2), {
          key, gameId: s.id,
          title: g.team ? t('Goal, {team}!', { team: g.team }) : t('Goal!'),
          line: [g.scorer, strengthText(t, g.strength), `${periodText(t, g.period)} ${g.time}`].filter(Boolean).join(' · '),
          score: `${s.away.abbr} ${s.away.score} – ${s.home.score} ${s.home.abbr}`,
        }]);
        setTimeout(() => drop(key), SHOW_MS);
      })
      .catch(() => {});
  }, [drop, t]);

  useLive([`league:${leagueId}`], onEvent);

  return (
    <div aria-live="polite" className="pointer-events-none fixed inset-x-0 bottom-4 z-50 flex flex-col items-center gap-2 px-4 sm:inset-x-auto sm:right-4 sm:items-end">
      {toasts.map(x => (
        <div key={x.key} className="pointer-events-auto flex w-full max-w-sm items-start gap-3 rounded-xl bg-slate-900 px-4 py-3 text-white shadow-lg motion-safe:animate-fade-in">
          <Link href={`${gameBase}${x.gameId}`} className="min-w-0 flex-1" onClick={() => drop(x.key)}>
            <p className="font-display text-lg font-extrabold uppercase leading-tight text-accent">{x.title}</p>
            {x.line && <p className="truncate text-sm">{x.line}</p>}
            <p className="text-sm font-semibold tabular-nums opacity-90">{x.score}</p>
          </Link>
          <button type="button" onClick={() => drop(x.key)} aria-label={t('Close')} className="rounded p-1 opacity-70 hover:bg-white/10 hover:opacity-100"><X className="size-4" aria-hidden /></button>
        </div>
      ))}
    </div>
  );
}
