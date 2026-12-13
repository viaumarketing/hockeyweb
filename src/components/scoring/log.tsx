'use client';
// The game so far: every event by period (tap to change it), and the penalty box with its clocks.
import { CloudUpload, Pencil } from 'lucide-react';
import { cx } from '@/lib/cx';
import { describeEvent, eventClock, eventsByPeriod, shotsFor } from '@/lib/scoring/format';
import { penaltyBox, powerPlayNow } from '@/lib/scoring/strength';
import { gameTime, mmss, periodLabel, periodName } from '@/lib/scoring/time';
import type { SheetEvent } from '@/lib/scoring/types';
import { useConsoleApi } from './context';
import { TeamChip } from './parts';

export function EventLog({ onEdit }: { onEdit: (e: SheetEvent) => void }) {
  const api = useConsoleApi();
  const groups = eventsByPeriod(api.sheet);
  const reg = api.rules.regulation;
  const pendingIds = new Set(api.snap.queue.flatMap(q => q.temps));
  if (!groups.length) {
    return <p className="rounded-2xl bg-white/[0.04] px-4 py-10 text-center text-slate-400 ring-1 ring-inset ring-white/10">No goals or penalties yet. They appear here as you record them; tap one to change it.</p>;
  }
  return (
    <div className="space-y-4">
      {[...groups].reverse().map(g => (
        <section key={g.period} aria-label={periodName(g.period, reg)}>
          <h3 className="mb-2 flex items-baseline gap-3 px-1">
            <span className="font-display text-lg font-bold uppercase tracking-wide">{periodName(g.period, reg)}</span>
            <span className="text-sm text-slate-400">
              Shots {api.team(api.sheet.game.awayTeamId).abbr} {shotsFor(api.sheet, api.sheet.game.awayTeamId, g.period)} · {api.team(api.sheet.game.homeTeamId).abbr} {shotsFor(api.sheet, api.sheet.game.homeTeamId, g.period)}
            </span>
          </h3>
          <ol className="divide-y divide-white/5 overflow-hidden rounded-2xl bg-white/[0.04] ring-1 ring-inset ring-white/10">
            {[...g.events].reverse().map(e => {
              const d = describeEvent(e, api.rules, api.names);
              const pending = e.id < 0 || pendingIds.has(e.id);
              return (
                <li key={e.id}>
                  <button type="button" disabled={api.readOnly} onClick={() => onEdit(e)}
                    className="flex min-h-16 w-full items-center gap-3 px-3 py-2 text-left transition-colors hover:bg-white/5 disabled:cursor-default disabled:hover:bg-transparent sm:px-4">
                    <span className="score w-14 shrink-0 text-xl tabular-nums text-slate-200">{eventClock(api.rules, e, api.timeMode)}</span>
                    <TeamChip team={api.team(e.teamId)} />
                    <span className="min-w-0 flex-1">
                      <span className={cx('block truncate font-semibold', e.type === 'goal' && 'text-emerald-300', e.type === 'penalty' && 'text-amber-200')}>{d.title}</span>
                      {d.detail && <span className="block truncate text-sm text-slate-400">{d.detail}</span>}
                    </span>
                    {d.tag && <span className="rounded-md bg-white/10 px-1.5 py-0.5 text-xs font-bold tracking-wide">{d.tag}</span>}
                    {pending && <CloudUpload className="size-4 shrink-0 text-sky-300" aria-label="Not saved on the server yet" />}
                    {!api.readOnly && <Pencil className="size-4 shrink-0 text-slate-500" aria-hidden />}
                  </button>
                </li>
              );
            })}
          </ol>
        </section>
      ))}
      <p className="px-1 text-xs text-slate-500">Times are shown as {api.timeMode === 'remaining' ? 'the clock (time left in the period)' : 'time elapsed in the period'}.</p>
    </div>
  );
}

/** Seconds into the game now, by the console's clock. */
export function gameNow(api: ReturnType<typeof useConsoleApi>, elapsed: number | null): number | null {
  const g = api.sheet.game;
  if (g.status !== 'live' || elapsed == null) return null;
  return gameTime(api.rules, Math.max(1, g.period), elapsed);
}

/** Who is in the box and for how long, for one team. */
export function PenaltyBox({ teamId, t }: { teamId: number; t: number | null }) {
  const api = useConsoleApi();
  if (t == null) return null;
  const box = penaltyBox(api.sheet, api.rules, t)[teamId] ?? [];
  if (!box.length) return null;
  return (
    <ul className="space-y-1" aria-label={`${api.team(teamId).abbr} penalty box`}>
      {box.slice(0, 4).map(b => (
        <li key={b.window.event.id} className="flex items-center gap-2 rounded-lg bg-amber-400/10 px-2 py-1.5 text-sm ring-1 ring-inset ring-amber-400/25">
          <span className="font-semibold text-amber-100">{b.window.event.playerId ? api.names.short(b.window.event.playerId) : 'Bench'}</span>
          <span className="min-w-0 flex-1 truncate text-amber-200/70">{b.window.event.infraction}</span>
          <span className={cx('score text-lg tabular-nums', b.window.counts ? 'text-amber-200' : 'text-slate-400')}>{mmss(b.left)}</span>
        </li>
      ))}
    </ul>
  );
}

export function PowerPlay({ t }: { t: number | null }) {
  const api = useConsoleApi();
  if (t == null) return null;
  const pp = powerPlayNow(api.sheet, api.rules, t);
  if (!pp) return null;
  return (
    <p className="inline-flex items-center gap-2 rounded-full bg-amber-400 px-3 py-1 text-sm font-bold text-slate-950" role="status">
      Power play {api.team(pp.teamId).abbr} · {pp.skaters} · {mmss(pp.left)}
    </p>
  );
}

export { periodLabel };
