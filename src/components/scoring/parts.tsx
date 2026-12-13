'use client';
// Building blocks of the scoring console: big high-contrast controls for a tablet at the rink.
import { Check, CloudOff, Loader2, LogIn, RotateCcw, X } from 'lucide-react';
import { type ReactNode, useEffect, useId, useRef, useState } from 'react';
import { cx } from '@/lib/cx';
import { jerseyMatch } from '@/lib/scoring/checks';
import { mmss, parseClock } from '@/lib/scoring/time';
import type { TimeMode } from '@/lib/scoring/format';
import type { Snapshot, SyncState, Toast } from './useConsole';

/** Re-render every intervalMs while active (clocks). */
export function useNow(intervalMs: number, active: boolean, now: () => number): number {
  const [t, setT] = useState(now);
  useEffect(() => {
    setT(now());
    if (!active) return;
    const id = setInterval(() => setT(now()), intervalMs);
    return () => clearInterval(id);
  }, [intervalMs, active, now]);
  return t;
}

const tone = {
  goal: 'bg-emerald-400 text-slate-950 hover:bg-emerald-300 active:bg-emerald-500',
  penalty: 'bg-amber-400 text-slate-950 hover:bg-amber-300 active:bg-amber-500',
  go: 'bg-emerald-400 text-slate-950 hover:bg-emerald-300 active:bg-emerald-500',
  stop: 'bg-red-600 text-white hover:bg-red-500 active:bg-red-700',
  plain: 'bg-white/10 text-white ring-1 ring-inset ring-white/15 hover:bg-white/15 active:bg-white/20',
  quiet: 'text-slate-300 hover:bg-white/10 hover:text-white',
  danger: 'bg-red-600/90 text-white hover:bg-red-500',
  primary: 'bg-sky-400 text-slate-950 hover:bg-sky-300 active:bg-sky-500',
} as const;
export type Tone = keyof typeof tone;

export function Btn({ t = 'plain', className, children, ...rest }: React.ComponentProps<'button'> & { t?: Tone }) {
  return (
    <button
      type="button"
      className={cx(
        'inline-flex select-none items-center justify-center gap-2 rounded-xl px-4 font-semibold transition-colors',
        'touch-manipulation disabled:pointer-events-none disabled:opacity-40 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-300',
        tone[t], className,
      )}
      {...rest}
    >
      {children}
    </button>
  );
}

/** A full-height panel sliding over the console (a dialog). */
export function Sheet({ title, onClose, children, footer, wide, accent }: {
  title: ReactNode; onClose: () => void; children: ReactNode; footer?: ReactNode; wide?: boolean; accent?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const titleId = useId();
  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null;
    ref.current?.querySelector<HTMLElement>('[data-autofocus]')?.focus() ?? ref.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
      prev?.focus?.();
    };
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-40 flex items-stretch justify-center bg-slate-950/70 backdrop-blur-sm sm:items-center sm:p-4" onMouseDown={e => e.target === e.currentTarget && onClose()}>
      <div
        ref={ref}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        className={cx(
          'flex max-h-dvh w-full flex-col overflow-hidden bg-slate-900 text-white shadow-2xl ring-1 ring-white/10 outline-none sm:max-h-[94dvh] sm:rounded-2xl',
          wide ? 'sm:max-w-5xl' : 'sm:max-w-3xl',
        )}
      >
        <div className="flex items-center gap-3 border-b border-white/10 px-4 py-3 sm:px-5" style={accent ? { boxShadow: `inset 4px 0 0 ${accent}` } : undefined}>
          <h2 id={titleId} className="min-w-0 flex-1 truncate font-display text-2xl font-bold uppercase tracking-wide">{title}</h2>
          <Btn t="quiet" onClick={onClose} aria-label="Close" className="h-12 w-12 px-0">
            <X className="size-6" />
          </Btn>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-4 sm:px-5">{children}</div>
        {footer && <div className="flex flex-wrap items-center gap-2 border-t border-white/10 bg-slate-900/95 px-4 py-3 sm:px-5">{footer}</div>}
      </div>
    </div>
  );
}

export interface GridPlayer {
  playerId: number;
  number: string;
  name: string;
  position: string;
}

/** Players by number: one big tap each. marks: a label shown on a picked player ("G", "A1"). */
/** Typing a jersey number on the keyboard picks the player (one grid on screen at a time). */
function useJerseyKeys(active: boolean, players: GridPlayer[], onPick: (playerId: number) => void, disabled?: (p: GridPlayer) => boolean) {
  const latest = useRef({ players, onPick, disabled });
  latest.current = { players, onPick, disabled };
  useEffect(() => {
    if (!active) return;
    let typed = '';
    let timer: ReturnType<typeof setTimeout> | null = null;
    const pick = (n: string) => {
      const { players: list, onPick: fn, disabled: off } = latest.current;
      const p = list.find(x => x.number === n && !off?.(x));
      if (p) fn(p.playerId);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey || !/^\d$/.test(e.key)) return;
      if ((e.target as HTMLElement).closest('input, textarea, select, [contenteditable="true"], [data-time-entry]')) return;
      e.preventDefault();
      if (timer) clearTimeout(timer);
      const { players: list, disabled: off } = latest.current;
      const nums = list.filter(x => x.number && !off?.(x)).map(x => x.number);
      let next = (typed + e.key).slice(-3);
      let m = jerseyMatch(next, nums);
      if (!m.pick && !m.wait) m = jerseyMatch((next = e.key), nums);
      typed = m.wait ? next : '';
      if (m.pick) return pick(m.pick);
      if (m.wait) {
        timer = setTimeout(() => {
          const n = typed;
          typed = '';
          if (nums.includes(n)) pick(n);
        }, 900);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      if (timer) clearTimeout(timer);
    };
  }, [active]);
}

export function PlayerGrid({ players, marks = {}, onPick, disabled, size = 'lg', keys = false }: {
  players: GridPlayer[]; marks?: Record<number, string>; onPick: (playerId: number) => void; disabled?: (p: GridPlayer) => boolean; size?: 'lg' | 'md';
  /** pick a player by typing their number */
  keys?: boolean;
}) {
  useJerseyKeys(keys, players, onPick, disabled);
  if (!players.length) return <p className="rounded-xl bg-white/5 px-4 py-6 text-center text-slate-400">No players dressed for this team yet. Set the lineup first.</p>;
  return (
    <div className={cx('grid gap-2', size === 'lg' ? 'grid-cols-[repeat(auto-fill,minmax(4.75rem,1fr))]' : 'grid-cols-[repeat(auto-fill,minmax(4rem,1fr))]')}>
      {players.map(p => {
        const mark = marks[p.playerId];
        const off = disabled?.(p);
        return (
          <button
            key={p.playerId}
            type="button"
            onClick={() => onPick(p.playerId)}
            disabled={off}
            aria-pressed={!!mark}
            aria-label={`${p.number ? `Number ${p.number}, ` : ''}${p.name}${mark ? `, ${mark}` : ''}`}
            className={cx(
              'relative flex touch-manipulation select-none flex-col items-center justify-center rounded-xl px-1 ring-1 ring-inset transition-colors',
              size === 'lg' ? 'h-[4.75rem]' : 'h-16',
              mark ? 'bg-sky-400 text-slate-950 ring-sky-300' : 'bg-white/[0.07] text-white ring-white/10 hover:bg-white/15',
              off && 'opacity-30',
            )}
          >
            <span className={cx('score', size === 'lg' ? 'text-3xl' : 'text-2xl')}>{p.number || '–'}</span>
            <span className={cx('mt-0.5 w-full truncate text-center text-[0.7rem] font-medium', mark ? 'text-slate-900' : 'text-slate-400')}>
              {p.name}
              {p.position === 'G' ? ' · G' : ''}
            </span>
            {mark && <span className="absolute -top-1.5 -right-1.5 rounded-full bg-white px-1.5 text-[0.65rem] font-bold text-slate-950 shadow">{mark}</span>}
          </button>
        );
      })}
    </div>
  );
}

/** Segmented choice. */
export function Segmented<T extends string | number>({ value, options, onChange, label, size = 'md' }: {
  value: T; options: { value: T; label: ReactNode; hint?: string }[]; onChange: (v: T) => void; label: string; size?: 'md' | 'lg';
}) {
  return (
    <div role="radiogroup" aria-label={label} className="inline-flex flex-wrap gap-1 rounded-xl bg-white/5 p-1 ring-1 ring-inset ring-white/10">
      {options.map(o => (
        <button
          key={String(o.value)}
          type="button"
          role="radio"
          aria-checked={o.value === value}
          title={o.hint}
          onClick={() => onChange(o.value)}
          className={cx(
            'touch-manipulation rounded-lg px-3 font-semibold transition-colors',
            size === 'lg' ? 'h-12 min-w-14 text-base' : 'h-10 min-w-11 text-sm',
            o.value === value ? 'bg-white text-slate-950 shadow' : 'text-slate-300 hover:bg-white/10 hover:text-white',
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

/**
 * A time in the period, typed like a microwave ("1234" is 12:34) on a big keypad, as the clock
 * shows it (time left) or as time elapsed. value: seconds elapsed.
 */
export function TimeEntry({ value, onChange, periodLength, mode, onMode, nowElapsed }: {
  value: number; onChange: (elapsed: number) => void; periodLength: number; mode: TimeMode; onMode: (m: TimeMode) => void; nowElapsed: number | null;
}) {
  const shown = mode === 'remaining' ? periodLength - value : value;
  const [typed, setTyped] = useState<string | null>(null);
  const display = typed != null ? fromDigits(typed) : mmss(shown);
  const commit = (digits: string) => {
    const sec = parseClock(fromDigits(digits));
    if (sec == null) return;
    const clamped = Math.max(0, Math.min(periodLength, sec));
    onChange(mode === 'remaining' ? periodLength - clamped : clamped);
  };
  const press = (d: string) => {
    const next = ((typed ?? '') + d).replace(/^0+(?=\d)/, '').slice(-4);
    setTyped(next);
    commit(next);
  };
  const invalid = typed != null && (parseClock(fromDigits(typed)) == null || (parseClock(fromDigits(typed)) ?? 0) > periodLength);
  const back = () => {
    const n = (typed ?? '').slice(0, -1);
    setTyped(n);
    if (n) commit(n);
  };
  // with the focus here (tap the time), the keyboard's digits type the time
  const onKey = (e: React.KeyboardEvent) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (/^\d$/.test(e.key)) press(e.key);
    else if (e.key === 'Backspace') back();
    else return;
    e.preventDefault();
    e.stopPropagation();
  };
  return (
    <div className="flex flex-col gap-3 sm:flex-row sm:items-start" data-time-entry onKeyDown={onKey}>
      <div className="flex-1">
        <div className="flex items-baseline justify-between gap-2">
          <span className="eyebrow !text-slate-400">{mode === 'remaining' ? 'Clock time (left in the period)' : 'Time elapsed in the period'}</span>
        </div>
        <output aria-live="polite" tabIndex={0} title="Tap, then type the time on the keyboard" className={cx('score mt-1 block rounded-xl bg-black/40 px-4 py-3 text-center text-6xl ring-1 ring-inset focus:outline-none focus:ring-2 focus:ring-sky-400', invalid ? 'text-red-400 ring-red-500/60' : 'text-white ring-white/10')}>
          {display}
        </output>
        <div className="mt-2 flex flex-wrap gap-2">
          <Segmented label="Time shown as" value={mode} onChange={m => { setTyped(null); onMode(m); }} options={[{ value: 'remaining', label: 'Clock' }, { value: 'elapsed', label: 'Elapsed' }]} />
          {nowElapsed != null && (
            <Btn className="h-12" onClick={() => { setTyped(null); onChange(nowElapsed); }}>
              <RotateCcw className="size-4" /> Game clock
            </Btn>
          )}
        </div>
      </div>
      <div className="grid w-full grid-cols-3 gap-2 sm:w-64" aria-label="Keypad">
        {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map(d => (
          <Btn key={d} className="score h-14 text-2xl" onClick={() => press(d)}>{d}</Btn>
        ))}
        <Btn className="h-14 text-sm" onClick={() => { setTyped(''); }} aria-label="Clear">Clear</Btn>
        <Btn className="score h-14 text-2xl" onClick={() => press('0')}>0</Btn>
        <Btn className="h-14 text-sm" onClick={back} aria-label="Delete a digit">⌫</Btn>
      </div>
    </div>
  );
}

function fromDigits(d: string): string {
  const s = d.padStart(3, '0');
  return `${Number(s.slice(0, -2))}:${s.slice(-2)}`;
}

const SYNC: Record<SyncState, { text: string; cls: string; icon: ReactNode }> = {
  synced: { text: 'Saved', cls: 'bg-emerald-400/15 text-emerald-300 ring-emerald-400/30', icon: <Check className="size-4" /> },
  saving: { text: 'Saving', cls: 'bg-sky-400/15 text-sky-200 ring-sky-400/30', icon: <Loader2 className="size-4 animate-spin" /> },
  offline: { text: 'Offline', cls: 'bg-amber-400/15 text-amber-200 ring-amber-400/40', icon: <CloudOff className="size-4" /> },
  'signed-out': { text: 'Signed out', cls: 'bg-red-500/20 text-red-200 ring-red-400/40', icon: <LogIn className="size-4" /> },
};

export function SyncPill({ snap, onResume }: { snap: Snapshot; onResume: () => void }) {
  const s = SYNC[snap.sync];
  const n = snap.queue.length;
  const label = snap.sync === 'synced' ? 'All changes saved' : n ? `${s.text}: ${n} ${n === 1 ? 'change' : 'changes'} waiting` : s.text;
  if (snap.sync === 'signed-out') {
    return (
      <a href={`/login?next=${encodeURIComponent(`/score/${snap.base.sheet.game.id}`)}`} target="_blank" rel="noreferrer" onClick={() => setTimeout(onResume, 4000)}
        className={cx('inline-flex h-10 items-center gap-2 rounded-full px-3 text-sm font-semibold ring-1 ring-inset', s.cls)} title="Sign in again in a new tab; nothing on this device is lost">
        {s.icon} Sign in again{n ? ` · ${n} waiting` : ''}
      </a>
    );
  }
  return (
    <span role="status" aria-live="polite" title={label} className={cx('inline-flex h-10 items-center gap-2 rounded-full px-3 text-sm font-semibold ring-1 ring-inset', s.cls)}>
      {s.icon}
      <span className="hidden sm:inline">{s.text}</span>
      {n > 0 && <span className="tabular-nums">{n}</span>}
      <span className="sr-only">{label}</span>
    </span>
  );
}

export function Toasts({ toasts, onUndo, onDismiss }: { toasts: Toast[]; onUndo: (rid: string) => void; onDismiss: (id: number) => void }) {
  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-4 z-50 flex flex-col items-center gap-2 px-4" aria-live="polite">
      {toasts.map(t => (
        <div key={t.id} className={cx(
          'pointer-events-auto flex w-full max-w-lg animate-fade-in items-center gap-3 rounded-2xl px-4 py-3 text-base shadow-2xl ring-1',
          t.tone === 'error' ? 'bg-red-950 text-red-50 ring-red-500/50' : t.tone === 'success' ? 'bg-slate-800 text-white ring-emerald-400/40' : 'bg-slate-800 text-white ring-white/15',
        )} role={t.tone === 'error' ? 'alert' : undefined}>
          <span className="min-w-0 flex-1">{t.text}</span>
          {t.undo && (
            <Btn t="primary" className="h-11" onClick={() => { onUndo(t.undo!); onDismiss(t.id); }}>
              <RotateCcw className="size-4" /> Undo
            </Btn>
          )}
          <Btn t="quiet" className="h-11 w-11 px-0" aria-label="Dismiss" onClick={() => onDismiss(t.id)}><X className="size-5" /></Btn>
        </div>
      ))}
    </div>
  );
}

const hex = (c: string | null | undefined, d: string) => (/^#[0-9a-f]{6}$/i.test(c || '') ? c! : d);

/** Relative luminance (0 black, 1 white). */
export function luminance(color: string): number {
  const n = parseInt(hex(color, '#334155').slice(1), 16);
  const ch = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map(v => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2];
}

/** A team colour that shows on the console's dark background. */
export function colorOnDark(primary: string, secondary: string): string {
  const p = hex(primary, '#334155');
  const s = hex(secondary, '#94a3b8');
  if (luminance(p) >= 0.09) return p;
  if (luminance(s) >= 0.09) return s;
  return '#94a3b8';
}

/** A small label in a team's colours. */
export function TeamChip({ team, className }: { team: { abbr: string; primaryColor: string; secondaryColor: string }; className?: string }) {
  const bg = hex(team.primaryColor, '#334155');
  return (
    <span className={cx('inline-flex h-6 min-w-11 shrink-0 items-center justify-center rounded-md px-1.5 font-display text-sm font-bold uppercase tracking-wide', className)}
      style={{ background: bg, color: luminance(bg) > 0.4 ? '#0f172a' : '#ffffff', boxShadow: `inset 0 0 0 2px ${hex(team.secondaryColor, '#94a3b8')}` }}>
      {team.abbr}
    </span>
  );
}

export function Field({ label, children, hint }: { label: string; children: ReactNode; hint?: string }) {
  return (
    <label className="block">
      <span className="mb-1 block text-sm font-semibold text-slate-300">{label}</span>
      {children}
      {hint && <span className="mt-1 block text-xs text-slate-400">{hint}</span>}
    </label>
  );
}

export const inputCls = 'h-12 w-full rounded-xl bg-black/30 px-3 text-base text-white ring-1 ring-inset ring-white/15 placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-sky-400';
