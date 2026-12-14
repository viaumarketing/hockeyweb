'use client';
// The draft's moving parts in the browser: the pick clock, the "you're on the clock" alert, the
// order editor (drag, or the arrow buttons) and the prospect pool's filter.
import { ChevronDown, ChevronUp, GripVertical, Plus, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Checkbox, Input } from '@/components/ui/Field';
import { cx } from '@/lib/cx';
import { countdownText } from '@/lib/draft/logic';
import { useT } from '@/lib/i18n/client';
import { words } from '@/lib/text';

/**
 * The pick clock, counting down from `seconds` (what the server worked out) on this device's own
 * timer, so a device whose clock is off still shows the right time. Give it a `key` that changes
 * when the draft moves on, to start again from the server's seconds.
 */
export function DraftClock({ seconds, running, size = 'md' }: { seconds: number; running: boolean; size?: 'md' | 'lg' }) {
  const tr = useT();
  const [left, setLeft] = useState(seconds);
  useEffect(() => {
    if (!running) return;
    const t0 = performance.now();
    const t = setInterval(() => setLeft(Math.max(0, seconds - (performance.now() - t0) / 1000)), 250);
    return () => clearInterval(t);
  }, [seconds, running]);
  const out = left <= 0;
  const low = !out && left <= 30;
  return (
    <div className="text-center" role="timer" aria-label={out ? tr('Time is up') : running ? tr('{time} left', { time: countdownText(left) }) : tr('{time} left, paused', { time: countdownText(left) })}>
      <p className={cx(
        'font-display font-bold tabular-nums leading-none',
        size === 'lg' ? 'text-5xl' : 'text-4xl',
        out ? 'text-red-600' : low ? 'text-amber-600' : 'text-slate-900',
      )}
      >
        {out ? tr('Time’s up') : countdownText(left)}
      </p>
      <p className="mt-1 text-xs font-semibold uppercase tracking-wide text-slate-500">
        {running ? (out ? tr('The team can still pick') : tr('left to pick')) : tr('Clock stopped')}
      </p>
    </div>
  );
}

/** While it's this person's turn: "On the clock" in the tab's title, and a buzz on phones. */
export function TurnAlert({ mine, stamp }: { mine: boolean; stamp: string }) {
  useEffect(() => {
    if (!mine) return;
    const was = document.title;
    document.title = `On the clock · ${was.replace(/^On the clock · /, '')}`;
    try {
      navigator.vibrate?.([150, 80, 150]);
    } catch {
      // not every browser lets a page vibrate
    }
    return () => {
      document.title = was;
    };
  }, [mine, stamp]);
  return null;
}

/**
 * The draft order as a list to rearrange: drag a team, or use its arrows. Teams can be taken out
 * and put back. The order is sent as a hidden "order" field ("12,7,9").
 */
export function OrderEditor({ teams, order }: { teams: { id: number; label: string }[]; order: number[] }) {
  const [list, setList] = useState(order);
  const [dragging, setDragging] = useState<number | null>(null);
  const label = new Map(teams.map(t => [t.id, t.label]));
  const out = teams.filter(t => !list.includes(t.id));
  const move = (from: number, to: number) => setList(l => {
    if (to < 0 || to >= l.length || from === to) return l;
    const next = [...l];
    const [id] = next.splice(from, 1);
    next.splice(to, 0, id);
    return next;
  });
  const btn = 'inline-flex size-8 items-center justify-center rounded-md text-slate-500 hover:bg-slate-100 hover:text-slate-900 disabled:opacity-30 disabled:hover:bg-transparent';
  return (
    <div>
      <input type="hidden" name="order" value={list.join(',')} />
      {list.length === 0 ? (
        <p className="rounded-lg border border-dashed border-slate-300 px-4 py-6 text-center text-sm text-slate-500">No teams in the draft. Add them below.</p>
      ) : (
        <ol className="divide-y divide-slate-100 rounded-lg border border-slate-200 bg-white" aria-label="Draft order">
          {list.map((id, i) => (
            <li
              key={id}
              draggable
              onDragStart={e => {
                setDragging(i);
                e.dataTransfer.effectAllowed = 'move';
              }}
              onDragOver={e => e.preventDefault()}
              onDrop={e => {
                e.preventDefault();
                if (dragging != null) move(dragging, i);
                setDragging(null);
              }}
              onDragEnd={() => setDragging(null)}
              className={cx('flex items-center gap-2 px-2 py-1.5 sm:px-3', dragging === i && 'opacity-50')}
            >
              <GripVertical className="size-4 shrink-0 cursor-grab text-slate-400" aria-hidden />
              <span className="w-7 shrink-0 text-right font-display text-base font-bold tabular-nums text-slate-400">{i + 1}</span>
              <span className="min-w-0 flex-1 truncate text-sm font-medium text-slate-900">{label.get(id) ?? `Team ${id}`}</span>
              <button type="button" className={btn} onClick={() => move(i, i - 1)} disabled={i === 0} aria-label={`Move ${label.get(id)} up`}>
                <ChevronUp className="size-4" aria-hidden />
              </button>
              <button type="button" className={btn} onClick={() => move(i, i + 1)} disabled={i === list.length - 1} aria-label={`Move ${label.get(id)} down`}>
                <ChevronDown className="size-4" aria-hidden />
              </button>
              <button type="button" className={btn} onClick={() => setList(l => l.filter(x => x !== id))} aria-label={`Take ${label.get(id)} out of the draft`}>
                <X className="size-4" aria-hidden />
              </button>
            </li>
          ))}
        </ol>
      )}
      {out.length > 0 && (
        <div className="mt-3">
          <p className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-slate-500">Not in the draft</p>
          <div className="flex flex-wrap gap-2">
            {out.map(t => (
              <button
                key={t.id}
                type="button"
                onClick={() => setList(l => [...l, t.id])}
                className="inline-flex items-center gap-1 rounded-full border border-slate-300 bg-white px-3 py-1 text-sm text-slate-700 hover:border-brand hover:text-brand"
              >
                <Plus className="size-3.5" aria-hidden /> {t.label}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

/**
 * A search box and a "hide drafted" switch for the rows of a table (rows carry data-search, the
 * words to find, and data-taken="1" once drafted). `stamp` changes when the page is refreshed.
 */
export function PoolFilter({ target, hideTaken = false, stamp }: { target: string; hideTaken?: boolean; stamp?: string }) {
  const [q, setQ] = useState('');
  const [hide, setHide] = useState(hideTaken);
  const [shown, setShown] = useState<number | null>(null);
  useEffect(() => {
    const table = document.getElementById(target);
    if (!table) return;
    const w = words(q);
    let n = 0;
    for (const row of Array.from(table.querySelectorAll<HTMLElement>('[data-search]'))) {
      const visible = (!w || (row.dataset.search ?? '').includes(w)) && !(hide && row.dataset.taken === '1');
      row.hidden = !visible;
      if (visible) n++;
    }
    setShown(n);
  }, [q, hide, target, stamp]);
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
      <Input type="search" value={q} onChange={e => setQ(e.target.value)} placeholder="Find a prospect" aria-label="Find a prospect" className="!h-9 w-56" />
      <Checkbox label="Hide drafted players" checked={hide} onChange={e => setHide(e.target.checked)} />
      {shown != null && <span className="text-xs text-slate-500" role="status">{shown} shown</span>}
    </div>
  );
}
