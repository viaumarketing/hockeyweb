'use client';
// The scoring console: a big clock, both teams' score, shots and quick goal / penalty entry, the
// penalty box and power play, the event list, lineups, and the end of the game. Every change
// shows at once and is saved in the background (useConsole), so the rink's Wi-Fi can come and go.
import {
  ArrowLeft, ChevronsRight, Clock3, Crosshair, FileText, Flag, Keyboard, LayoutGrid, Maximize, Minimize, Minus, Pause, Play, Plus, ShieldOff, Target,
  TimerReset, UserRound, Users,
} from 'lucide-react';
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { TeamLogo } from '@/components/hockey/TeamLogo';
import { cx } from '@/lib/cx';
import { pregameChecks } from '@/lib/scoring/checks';
import type { Command } from '@/lib/scoring/commands';
import { namesFor, shotsFor, type TimeMode } from '@/lib/scoring/format';
import { currentGoalie } from '@/lib/scoring/strength';
import { clockFace, elapsedNow as elapsedOf, gameTime, periodLabel, periodLen, periodName, remainingMs } from '@/lib/scoring/time';
import type { ConsoleState, SheetEvent } from '@/lib/scoring/types';
import { type ConsoleApi, ConsoleContext, type RunOptions, useConsoleApi } from './context';
import { Checklist, FinalPanel, OfficialsField } from './final';
import { GoalForm, GoalieForm, PenaltyForm } from './forms';
import { LineupEditor } from './lineups';
import { EventLog, PenaltyBox, PowerPlay } from './log';
import { PlayerStats, ShooterPicker } from './players';
import { ShotLogger } from './shots';
import { Btn, colorOnDark, type GridPlayer, Segmented, Sheet, SyncPill, TeamChip, TimeEntry, Toasts, useNow } from './parts';
import { useConsole } from './useConsole';

type Modal =
  | { kind: 'goal' | 'penalty' | 'goalie'; teamId: number; event?: SheetEvent }
  | { kind: 'shooter'; teamId: number; delta: 1 | -1 }
  | { kind: 'clock' }
  | { kind: 'help' };

type Tab = 'events' | 'lineups' | 'players' | 'shots' | 'final';
/** full: the whole console | shots: shots only, for a second scorekeeper on another device */
type View = 'full' | 'shots';

/** What Ctrl+Z (or Cmd+Z) can take back: the last goal, penalty, goalie change, timeout or shot. */
const UNDOABLE: Command['type'][] = ['goal.add', 'penalty.add', 'goalie.set', 'timeout', 'shots.adjust', 'spot.add', 'shootout.add'];

function savePref(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* private mode: kept for this visit only */
  }
}

const numOrder = (n: string) => {
  const v = Number.parseInt(n, 10);
  return Number.isFinite(v) ? v : 1000;
};

export function ScoreConsole({ initial }: { initial: ConsoleState }) {
  const { snap, store } = useConsole(initial);
  const base = snap.base;
  const sheet = snap.sheet;
  const g = sheet.game;
  const rules = base.rules;
  const [timeMode, setMode] = useState<TimeMode>('remaining');
  const [modal, setModal] = useState<Modal | null>(null);
  const [chosenTab, setTab] = useState<Tab>(g.status === 'final' ? 'final' : 'events');
  // the Players tab is there while the league tracks something per player, the Shot map while it records shot locations
  const tab: Tab = (chosenTab === 'players' && !base.rules.stats.inputs.length) || (chosenTab === 'shots' && !base.rules.shotMap) ? 'events' : chosenTab;
  const [shooters, setShootersState] = useState(false);
  const [view, setViewState] = useState<View>('full');
  const last = useRef<{ rid: string; label: string } | null>(null);

  useEffect(() => {
    const v = localStorage.getItem('hw-score-time');
    if (v === 'remaining' || v === 'elapsed') setMode(v);
    setShootersState(localStorage.getItem('hw-score-shooters') === '1');
    const asked = new URLSearchParams(window.location.search).get('view');
    if (asked === 'shots' || localStorage.getItem('hw-score-view') === 'shots') setViewState('shots');
  }, []);
  const setShooters = useCallback((v: boolean) => {
    setShootersState(v);
    savePref('hw-score-shooters', v ? '1' : '0');
  }, []);
  const setView = useCallback((v: View) => {
    setViewState(v);
    savePref('hw-score-view', v);
  }, []);
  const setTimeMode = useCallback((m: TimeMode) => {
    setMode(m);
    try {
      localStorage.setItem('hw-score-time', m);
    } catch {
      /* fine */
    }
  }, []);

  // the console opens offline after a first visit (a service worker scoped to /score/)
  useEffect(() => {
    if (process.env.NODE_ENV !== 'production' || !('serviceWorker' in navigator)) return;
    navigator.serviceWorker.register('/score/sw.js', { scope: '/score/' })
      .then(() => navigator.serviceWorker.ready)
      .then(reg => {
        const assets = performance.getEntriesByType('resource')
          .map(e => new URL(e.name, location.href))
          .filter(u => u.origin === location.origin && u.pathname.startsWith('/_next/static/'))
          .map(u => u.pathname + u.search);
        reg.active?.postMessage({ type: 'keep', assets, page: location.pathname });
      })
      .catch(() => { /* no offline copy: the console still works online */ });
  }, []);

  // keep the screen awake while the game is on (where the browser allows it)
  useEffect(() => {
    if (g.status !== 'live' || !('wakeLock' in navigator)) return;
    let lock: { release: () => Promise<void> } | null = null;
    const get = () => (navigator as Navigator & { wakeLock: { request: (t: 'screen') => Promise<{ release: () => Promise<void> }> } }).wakeLock.request('screen').then(l => { lock = l; }).catch(() => {});
    void get();
    const again = () => document.visibilityState === 'visible' && void get();
    document.addEventListener('visibilitychange', again);
    return () => {
      document.removeEventListener('visibilitychange', again);
      void lock?.release().catch(() => {});
    };
  }, [g.status]);

  const names = useMemo(() => namesFor(sheet, base.roster), [sheet, base.roster]);
  const api: ConsoleApi = useMemo(() => {
    const team = (id: number) => (id === base.home.id ? base.home : base.away);
    const run = (cmd: Parameters<ConsoleApi['run']>[0], label: string, opts: RunOptions = {}) => {
      const r = store.send(cmd, label);
      if (!r.ok) {
        store.toast(r.error ?? 'That could not be saved.', 'error');
        return false;
      }
      if (r.requestId && UNDOABLE.includes(cmd.type)) last.current = { rid: r.requestId, label };
      if (!opts.quiet) store.toast(label, 'success', opts.undo ? r.requestId : undefined);
      return true;
    };
    const dressed = (teamId: number, opts: { goaliesOnly?: boolean; skatersOnly?: boolean } = {}): GridPlayer[] => {
      const rows = sheet.lineup.filter(l => l.teamId === teamId);
      const list = rows.length
        ? rows
        : base.roster.filter(r => r.teamId === teamId && r.status === 'active' && !r.suspended).map(r => ({ playerId: r.playerId, number: r.number }));
      return list
        .map(l => {
          const p = names.player(l.playerId);
          return { playerId: l.playerId, number: l.number ?? p?.number ?? '', name: p?.lastName ?? `Player ${l.playerId}`, position: p?.position ?? 'F' };
        })
        .filter(p => (opts.goaliesOnly ? p.position === 'G' : opts.skatersOnly ? p.position !== 'G' : true))
        .sort((a, b) => Number(a.position === 'G') - Number(b.position === 'G') || numOrder(a.number) - numOrder(b.number) || a.name.localeCompare(b.name));
    };
    return {
      snap, store, base, sheet, rules, names, team,
      color: id => colorOnDark(team(id).primaryColor, team(id).secondaryColor),
      other: id => (id === sheet.game.homeTeamId ? sheet.game.awayTeamId : sheet.game.homeTeamId),
      timeMode, setTimeMode, run, dressed,
      elapsedNow: () => (sheet.game.status === 'live' && sheet.game.clockMode === 'run' ? elapsedOf(sheet.game, rules, store.now()) : null),
      // the referee's signature makes the result official: only the league office changes it then
      readOnly: base.perms.mode !== 'full' || (sheet.game.officialAt != null && !base.perms.office),
      // asking who shot only matters while the league keeps players' shots
      shooters: shooters && rules.stats.inputs.includes('shots'),
    };
  }, [snap, store, base, sheet, rules, names, timeMode, setTimeMode, shooters]);

  // a shot: straight to the team's count, or "who shot?" when this device keeps shooters' shots
  const shot = useCallback((teamId: number, delta: 1 | -1) => {
    const gm = api.sheet.game;
    if (gm.status !== 'live' || api.readOnly) return;
    if (delta < 0 && shotsFor(api.sheet, teamId) === 0) return;
    if (api.shooters && view === 'full' && api.dressed(teamId, { skatersOnly: true }).length) return setModal({ kind: 'shooter', teamId, delta });
    api.run({ type: 'shots.adjust', teamId, period: Math.max(1, gm.period || 1), delta }, `${api.team(teamId).abbr} shot ${delta > 0 ? '+1' : '−1'}`, { quiet: true });
  }, [api, view]);

  const undoLast = useCallback(() => {
    const l = last.current;
    if (!l) return store.toast('Nothing to undo.', 'info');
    last.current = null;
    const r = store.undo(l.rid);
    store.toast(r.ok ? `Undone: ${l.label}` : r.error ?? 'Not undone', r.ok ? 'success' : 'error');
  }, [store]);

  // a goal or a penalty stops play: stop the clock where it is, then record it
  const begin = (kind: 'goal' | 'penalty' | 'goalie', teamId: number) => {
    if (g.status === 'live' && g.clockMode === 'run' && g.clockRunning && kind !== 'goalie') {
      api.run({ type: 'clock', action: 'stop', remainingMs: Math.round(remainingMs(g, rules, store.now())) }, 'Clock stopped', { quiet: true });
    }
    setModal({ kind, teamId });
  };

  // the keyboard, for scorekeepers on a laptop: Space runs and stops the clock, V and H count a
  // shot for the visitors or the home team (with Shift: a goal), Ctrl+Z takes back the last one,
  // ? lists the keys. The number keys pick players in the goal and penalty forms.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (modal) return;
      const el = e.target as HTMLElement;
      if (el.closest('input, textarea, select, [contenteditable="true"]')) return;
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'z') {
        if (api.readOnly) return;
        e.preventDefault();
        return undoLast();
      }
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key === '?') {
        e.preventDefault();
        return setModal({ kind: 'help' });
      }
      const gm = api.sheet.game;
      if (api.readOnly || gm.status !== 'live') return;
      const k = e.key.toLowerCase();
      if (k === 'v' || k === 'h') {
        e.preventDefault();
        const tid = k === 'v' ? gm.awayTeamId : gm.homeTeamId;
        if (e.shiftKey && view === 'full') begin('goal', tid);
        else if (!e.shiftKey) shot(tid, 1);
        return;
      }
      if (e.code !== 'Space' || el.closest('button') || view !== 'full') return;
      if (gm.clockMode !== 'run' || gm.intermission) return;
      e.preventDefault();
      const rem = Math.round(remainingMs(gm, rules, store.now()));
      if (gm.clockRunning) api.run({ type: 'clock', action: 'stop', remainingMs: rem }, 'Clock stopped', { quiet: true });
      else if (rem > 0) api.run({ type: 'clock', action: 'start', remainingMs: rem }, 'Clock started', { quiet: true });
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const pregame = g.status !== 'live' && g.status !== 'final';
  // a goal's spot on the shot map opens the goal
  const editGoal = (eventId: number) => {
    const e = sheet.events.find(x => x.id === eventId && x.type === 'goal');
    if (e) setModal({ kind: 'goal', teamId: e.teamId, event: e });
  };
  const editEvent = (e: SheetEvent) => {
    if (g.status === 'final') return store.toast('This game is final. Reopen it (End of game) to change an event.', 'info');
    setModal({ kind: e.type === 'penalty' ? 'penalty' : e.type === 'goalie' ? 'goalie' : 'goal', teamId: e.teamId, event: e.type === 'timeout' ? undefined : e });
    if (e.type === 'timeout') {
      setModal(null);
      if (window.confirm('Delete this timeout?')) api.run({ type: 'event.delete', eventId: e.id }, 'Timeout deleted');
    }
  };

  return (
    <ConsoleContext.Provider value={api}>
      <div className="min-h-dvh bg-slate-950 pb-24 text-white">
        <TopBar view={view} onView={setView} onHelp={() => setModal({ kind: 'help' })} />
        <OfflineBanner />
        {base.perms.mode === 'signoff' && (
          <p className="mx-auto mt-3 max-w-7xl px-3 text-sm text-slate-300 sm:px-4">This game is final. As a team manager you can sign its game sheet; the scorekeeper or the league office makes any other change.</p>
        )}
        {pregame ? (
          <Pregame />
        ) : view === 'shots' ? (
          <ShotsView onShot={shot} onGoal={editGoal} />
        ) : (
          <main className="mx-auto max-w-7xl space-y-4 px-3 pt-3 sm:px-4">
            <div className="grid grid-cols-2 gap-3 lg:grid-cols-[minmax(0,1fr)_minmax(21rem,1.1fr)_minmax(0,1fr)]">
              <div className="col-span-2 lg:order-2 lg:col-span-1"><ClockPanel onSet={() => setModal({ kind: 'clock' })} /></div>
              <div className="lg:order-1"><TeamPanel teamId={g.awayTeamId} side="Visitors" onBegin={begin} onShot={shot} /></div>
              <div className="lg:order-3"><TeamPanel teamId={g.homeTeamId} side="Home" onBegin={begin} onShot={shot} /></div>
            </div>
            <nav className="flex items-center gap-2" aria-label="Console sections">
              <Segmented label="Section" size="lg" value={tab} onChange={setTab} options={[
                { value: 'events', label: <span className="inline-flex items-center gap-2"><Flag className="size-4" /> Events</span> },
                { value: 'lineups', label: <span className="inline-flex items-center gap-2"><Users className="size-4" /> Lineups</span> },
                ...(rules.stats.inputs.length ? [{ value: 'players' as const, label: <span className="inline-flex items-center gap-2"><UserRound className="size-4" /> Players</span> }] : []),
                ...(rules.shotMap ? [{ value: 'shots' as const, label: <span className="inline-flex items-center gap-2"><Target className="size-4" /> Shot map</span> }] : []),
                { value: 'final', label: <span className="inline-flex items-center gap-2"><FileText className="size-4" /> End of game</span> },
              ]} />
              <span className="ml-auto hidden sm:block">
                <Segmented label="Times shown as" value={timeMode} onChange={setTimeMode} options={[{ value: 'remaining', label: 'Clock' }, { value: 'elapsed', label: 'Elapsed' }]} />
              </span>
            </nav>
            {tab === 'events' && <EventLog onEdit={editEvent} />}
            {tab === 'lineups' && <LineupEditor />}
            {tab === 'players' && <PlayerStats shooters={shooters} onShooters={setShooters} />}
            {tab === 'shots' && <ShotLogger onGoal={editGoal} />}
            {tab === 'final' && <FinalPanel />}
          </main>
        )}
        {modal?.kind === 'goal' && <GoalForm teamId={modal.teamId} event={modal.event} onClose={() => setModal(null)} />}
        {modal?.kind === 'penalty' && <PenaltyForm teamId={modal.teamId} event={modal.event} onClose={() => setModal(null)} />}
        {modal?.kind === 'goalie' && <GoalieForm teamId={modal.teamId} event={modal.event} onClose={() => setModal(null)} />}
        {modal?.kind === 'clock' && <SetClock onClose={() => setModal(null)} />}
        {modal?.kind === 'shooter' && <ShooterPicker teamId={modal.teamId} delta={modal.delta} onClose={() => setModal(null)} />}
        {modal?.kind === 'help' && <KeysHelp onClose={() => setModal(null)} />}
        <Toasts toasts={snap.toasts} onUndo={rid => { const r = store.undo(rid); if (!r.ok) store.toast(r.error ?? 'Not undone', 'error'); }} onDismiss={store.dismiss} />
      </div>
    </ConsoleContext.Provider>
  );
}

function useFullscreen(): [boolean, (() => void) | null] {
  const [on, setOn] = useState(false);
  const [can, setCan] = useState(false);
  useEffect(() => {
    setCan(!!document.documentElement.requestFullscreen && document.fullscreenEnabled !== false);
    const sync = () => setOn(!!document.fullscreenElement);
    document.addEventListener('fullscreenchange', sync);
    return () => document.removeEventListener('fullscreenchange', sync);
  }, []);
  const toggle = () => {
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => {});
    else void document.documentElement.requestFullscreen().catch(() => {});
  };
  return [on, can ? toggle : null];
}

const barBtn = 'inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-xl text-slate-300 hover:bg-white/10 hover:text-white';

function TopBar({ view, onView, onHelp }: { view: View; onView: (v: View) => void; onHelp: () => void }) {
  const api = useConsoleApi();
  const { base, sheet } = api;
  const g = sheet.game;
  const [full, toggleFull] = useFullscreen();
  const live = g.status === 'live' && base.perms.mode === 'full';
  const when = [base.info.date && new Date(`${base.info.date}T12:00:00`).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' }), base.info.time, base.info.venueName].filter(Boolean).join(' · ');
  return (
    <header className="sticky top-0 z-30 border-b border-white/10 bg-slate-950/90 backdrop-blur">
      <div className="mx-auto flex h-16 max-w-7xl items-center gap-2 px-3 sm:gap-3 sm:px-4">
        <a href="/office" className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-xl text-slate-300 hover:bg-white/10 hover:text-white" aria-label="Back to the office">
          <ArrowLeft className="size-6" />
        </a>
        <div className="min-w-0 flex-1">
          <p className="truncate font-display text-lg font-bold uppercase leading-tight tracking-wide">
            {base.away.abbr} at {base.home.abbr}
            <span className="ml-2 font-sans text-sm font-medium normal-case tracking-normal text-slate-400">{base.league.shortName || base.league.abbreviation}{base.info.gameNumber ? ` · Game ${base.info.gameNumber}` : ''}</span>
          </p>
          <p className="truncate text-xs text-slate-400">{when}</p>
        </div>
        <SyncPill snap={api.snap} onResume={api.store.resume} />
        {live && (
          <button type="button" className={cx(barBtn, view === 'shots' && 'bg-white/10 text-white')} onClick={() => onView(view === 'shots' ? 'full' : 'shots')}
            aria-pressed={view === 'shots'} title={view === 'shots' ? 'Back to the whole console' : 'Shots only (a second scorekeeper on another device)'}
            aria-label={view === 'shots' ? 'Back to the whole console' : 'Shots only'}>
            {view === 'shots' ? <LayoutGrid className="size-5" /> : <Crosshair className="size-5" />}
          </button>
        )}
        <button type="button" className={cx(barBtn, 'hidden md:inline-flex')} onClick={onHelp} aria-label="Keyboard shortcuts" title="Keyboard shortcuts (?)">
          <Keyboard className="size-5" />
        </button>
        {toggleFull && (
          <button type="button" className={barBtn} onClick={toggleFull} aria-label={full ? 'Leave full screen' : 'Full screen'} title={full ? 'Leave full screen' : 'Full screen'}>
            {full ? <Minimize className="size-5" /> : <Maximize className="size-5" />}
          </button>
        )}
        <a href={`/score/${g.id}/sheet`} target="_blank" rel="noreferrer" className="hidden h-11 items-center gap-2 rounded-xl px-3 text-sm font-semibold text-slate-300 hover:bg-white/10 hover:text-white md:inline-flex">
          <FileText className="size-5" /> Game sheet
        </a>
      </div>
    </header>
  );
}

function ClockPanel({ onSet }: { onSet: () => void }) {
  const api = useConsoleApi();
  const { sheet, rules, store } = api;
  const g = sheet.game;
  const running = g.status === 'live' && g.clockRunning && g.clockMode === 'run';
  const rem0 = remainingMs(g, rules, store.now());
  const now = useNow(rem0 < 61_000 ? 100 : 250, running, store.now);
  const rem = remainingMs(g, rules, now);
  const [confirmEnd, setConfirmEnd] = useState(false);
  const reg = rules.regulation;
  const final = g.status === 'final';
  const ro = api.readOnly || final;
  const elapsed = elapsedOf(g, rules, now);
  const t = g.status === 'live' ? gameTime(rules, Math.max(1, g.period), elapsed) : null;

  const startStop = () => {
    const r = Math.round(remainingMs(g, rules, store.now()));
    if (g.clockRunning) api.run({ type: 'clock', action: 'stop', remainingMs: r }, 'Clock stopped', { quiet: true });
    else api.run({ type: 'clock', action: 'start', remainingMs: r }, 'Clock started', { quiet: true });
  };
  const endPeriod = () => {
    if (rem > 0 && !confirmEnd) return setConfirmEnd(true);
    setConfirmEnd(false);
    api.run({ type: 'clock', action: 'end-period' }, `End of the ${periodName(g.period, reg)}`);
  };
  const status = final
    ? `Final${g.finalType === 'OT' ? ' · OT' : g.finalType === 'SO' ? ' · SO' : ''}`
    : g.intermission ? `End of the ${periodName(g.period, reg)}` : periodName(g.period, reg);

  return (
    <section aria-label="Game clock" className="flex h-full flex-col items-center justify-between gap-3 rounded-3xl bg-gradient-to-b from-slate-900 to-slate-900/60 p-4 ring-1 ring-inset ring-white/10">
      <div className="flex w-full items-center justify-between gap-2">
        <span className="rounded-lg bg-white/10 px-2.5 py-1 font-display text-lg font-bold uppercase tracking-wide">{final ? 'Final' : periodLabel(g.period, reg)}</span>
        {!final && <span className="text-sm text-slate-400">{g.clockMode === 'arena' ? 'Arena clock' : running ? 'Running' : 'Stopped'}</span>}
      </div>
      <div className="text-center">
        <p className={cx('score tabular-nums leading-none', 'text-[clamp(4.5rem,11vw,8.5rem)]', running ? 'text-white' : 'text-slate-200', rem === 0 && g.status === 'live' && !g.intermission && 'text-red-400')}
          aria-live="off" suppressHydrationWarning>
          {final ? `${g.awayScore}–${g.homeScore}` : g.clockMode === 'arena' && g.status === 'live' ? periodLabel(g.period, reg) : clockFace(rem)}
        </p>
        <p className="mt-1 text-base font-semibold text-slate-300">{status}</p>
      </div>
      <PowerPlay t={running || g.status === 'live' ? t : null} />
      {!ro && g.status === 'live' && (
        <div className="flex w-full flex-col gap-2">
          {g.clockMode === 'run' && !g.intermission && (
            rem <= 0 && g.clockRunning ? (
              <Btn t="stop" className="h-20 text-2xl" onClick={endPeriod}><Flag className="size-7" /> End of the period</Btn>
            ) : (
              <Btn t={g.clockRunning ? 'stop' : 'go'} className="h-20 text-2xl uppercase tracking-wide" onClick={startStop} disabled={!g.clockRunning && rem <= 0}
                aria-label={g.clockRunning ? 'Stop the clock' : 'Start the clock'}>
                {g.clockRunning ? <><Pause className="size-8" /> Stop</> : <><Play className="size-8" /> Start</>}
              </Btn>
            )
          )}
          {g.intermission ? (
            <Btn t="primary" className="h-16 text-xl" onClick={() => api.run({ type: 'clock', action: 'next-period' }, `Start of the ${periodName(g.period + 1, reg)}`)}>
              <ChevronsRight className="size-6" /> Start the {periodName(g.period + 1, reg)}
            </Btn>
          ) : null}
          <div className="grid grid-cols-2 gap-2">
            {g.clockMode === 'run' && !g.intermission && <Btn className="h-12" onClick={onSet}><Clock3 className="size-5" /> Set clock</Btn>}
            {!g.intermission && !(g.clockMode === 'run' && rem <= 0 && g.clockRunning) && (
              <Btn t={confirmEnd ? 'stop' : 'plain'} className={cx('h-12', g.clockMode !== 'run' && 'col-span-2')} onClick={endPeriod} onBlur={() => setConfirmEnd(false)}>
                <Flag className="size-5" /> {confirmEnd ? 'Tap to confirm' : 'End period'}
              </Btn>
            )}
            {g.intermission && (
              <Btn className="col-span-2 h-12" onClick={() => api.run({ type: 'clock', action: 'resume', remainingMs: 0 }, 'Back to the period', { quiet: true })}>
                <TimerReset className="size-5" /> Back to the {periodName(g.period, reg)}
              </Btn>
            )}
          </div>
        </div>
      )}
    </section>
  );
}

function SetClock({ onClose }: { onClose: () => void }) {
  const api = useConsoleApi();
  const g = api.sheet.game;
  const len = periodLen(api.rules, g.period || 1);
  const [elapsed, setElapsed] = useState(() => Math.round(len - remainingMs(g, api.rules, api.store.now()) / 1000));
  return (
    <Sheet title="Set the clock" onClose={onClose}
      footer={(
        <>
          <Btn className="mr-auto h-12" onClick={() => api.run({ type: 'clock', action: 'prev-period' }, 'Back a period') && onClose()}>Back a period</Btn>
          <Btn className="h-12" onClick={onClose}>Cancel</Btn>
          <Btn t="primary" className="h-12 px-6" onClick={() => api.run({ type: 'clock', action: 'set', remainingMs: (len - elapsed) * 1000 }, 'Clock set', { quiet: true }) && onClose()}>Set clock</Btn>
        </>
      )}>
      <TimeEntry value={elapsed} onChange={setElapsed} periodLength={len} mode={api.timeMode} onMode={api.setTimeMode} nowElapsed={null} />
      <p className="mt-3 text-sm text-slate-400">Match the arena clock. The {periodName(g.period, api.rules.regulation)} is {Math.round(len / 60)} minutes long.</p>
    </Sheet>
  );
}

function TeamPanel({ teamId, side, onBegin, onShot }: {
  teamId: number; side: string; onBegin: (k: 'goal' | 'penalty' | 'goalie', teamId: number) => void; onShot: (teamId: number, delta: 1 | -1) => void;
}) {
  const api = useConsoleApi();
  const { sheet, store } = api;
  const g = sheet.game;
  const t = api.team(teamId);
  const score = teamId === g.homeTeamId ? g.homeScore : g.awayScore;
  const shots = shotsFor(sheet, teamId);
  const running = g.status === 'live' && g.clockRunning && g.clockMode === 'run';
  const now = useNow(250, running, store.now);
  const tGame = g.status === 'live' ? gameTime(api.rules, Math.max(1, g.period), elapsedOf(g, api.rules, now)) : null;
  const goalie = currentGoalie(sheet, teamId);
  const live = g.status === 'live' && !api.readOnly;
  const period = Math.max(1, g.period || 1);
  const shot = (delta: 1 | -1) => onShot(teamId, delta);
  const timeout = () => {
    const el = api.elapsedNow() ?? sheet.events.filter(e => e.period === period).reduce((m, e) => Math.max(m, e.elapsed), 0);
    api.run({ type: 'timeout', teamId, period, elapsed: el }, `${t.abbr} timeout`, { undo: true });
  };
  return (
    <section aria-label={`${t.city} ${t.name}`} className="flex h-full flex-col gap-3 overflow-hidden rounded-3xl bg-slate-900 p-3 ring-1 ring-inset ring-white/10 sm:p-4"
      style={{ boxShadow: `inset 0 4px 0 ${api.color(teamId)}` }}>
      <div className="flex items-center gap-2 sm:gap-3">
        <TeamLogo team={t} size={44} />
        <div className="min-w-0 flex-1">
          <p className="eyebrow !text-slate-400">{side}</p>
          <p className="truncate font-display text-xl font-bold uppercase leading-tight sm:text-2xl">{t.city} <span className="hidden xl:inline">{t.name}</span></p>
        </div>
        <span className="score text-6xl sm:text-7xl" aria-label={`${t.abbr} score ${score}`}>{score}</span>
      </div>
      <div className="flex items-center justify-between gap-2 rounded-2xl bg-white/[0.04] p-2 ring-1 ring-inset ring-white/10">
        <Btn className="h-14 w-14 px-0" onClick={() => shot(-1)} disabled={!live || shots === 0} aria-label={`${t.abbr} shot minus one`}><Minus className="size-6" /></Btn>
        <div className="text-center">
          <p className="score text-4xl tabular-nums">{shots}</p>
          <p className="text-xs font-semibold uppercase tracking-wider text-slate-400">Shots</p>
        </div>
        <Btn className="h-14 w-14 px-0" onClick={() => shot(1)} disabled={!live} aria-label={`${t.abbr} shot plus one`}><Plus className="size-6" /></Btn>
      </div>
      {live && (
        <div className="grid grid-cols-2 gap-2">
          <Btn t="goal" className="h-16 text-xl font-bold uppercase tracking-wide" onClick={() => onBegin('goal', teamId)}>Goal</Btn>
          <Btn t="penalty" className="h-16 text-xl font-bold uppercase tracking-wide" onClick={() => onBegin('penalty', teamId)}>Penalty</Btn>
          <Btn className="h-12 justify-start px-3 text-sm" onClick={() => onBegin('goalie', teamId)}>
            {goalie === null ? <ShieldOff className="size-4 text-amber-300" /> : <span className="score text-lg">G</span>}
            <span className="truncate">{goalie ? api.names.short(goalie) : goalie === null ? 'Empty net' : 'Goalie'}</span>
          </Btn>
          <Btn className="h-12 text-sm" onClick={timeout}>Timeout</Btn>
        </div>
      )}
      <PenaltyBox teamId={teamId} t={tGame} />
    </section>
  );
}

function Pregame() {
  const api = useConsoleApi();
  const { base, sheet } = api;
  const g = sheet.game;
  const [mode, setMode] = useState(g.clockMode);
  const starters = [g.awayTeamId, g.homeTeamId].map(tid => {
    const flagged = sheet.lineup.find(l => l.teamId === tid && l.starter)?.playerId;
    return { tid, pid: flagged ?? base.defaultStarters[tid] ?? null };
  });
  const missing = starters.filter(s => !s.pid);
  return (
    <main className="mx-auto max-w-7xl space-y-4 px-3 pt-3 sm:px-4">
      <section className="grid items-center gap-4 rounded-3xl bg-slate-900 p-4 ring-1 ring-inset ring-white/10 md:grid-cols-[1fr_auto_1fr] sm:p-6">
        <Matchup teamId={g.awayTeamId} side="Visitors" />
        <div className="text-center">
          <p className="font-display text-2xl font-bold uppercase text-slate-400">at</p>
          <p className="mt-1 text-sm text-slate-400">{g.status === 'postponed' ? 'Postponed' : base.info.time ? `Puck drop ${base.info.time}` : 'Time to be announced'}</p>
        </div>
        <Matchup teamId={g.homeTeamId} side="Home" />
      </section>
      {!api.readOnly && (
        <section className="flex flex-wrap items-end gap-4 rounded-3xl bg-slate-900 p-4 ring-1 ring-inset ring-white/10 sm:p-6">
          <div className="space-y-2">
            <p className="font-semibold">The game clock</p>
            <Segmented label="Game clock" size="lg" value={mode} onChange={v => { setMode(v); api.run({ type: 'meta', clockMode: v }, 'Clock mode', { quiet: true }); }}
              options={[{ value: 'run', label: 'Run the clock here' }, { value: 'arena', label: 'Type times from the arena clock' }]} />
          </div>
          <div className="min-w-0 flex-1 text-sm text-slate-400">
            {missing.length ? `No starting goalie yet for ${missing.map(m => api.team(m.tid).abbr).join(' and ')}: pick one in the lineup below (or later).` : `Starting goalies: ${starters.map(s => `${api.team(s.tid).abbr} ${api.names.short(s.pid)}`).join(' · ')}.`}
          </div>
          <Btn t="go" className="h-16 px-10 text-xl font-bold uppercase tracking-wide" onClick={() => api.run({ type: 'game.start', clockMode: mode }, 'Game started')}>
            <Play className="size-6" /> Start the game
          </Btn>
        </section>
      )}
      <section className="grid gap-4 rounded-3xl bg-slate-900 p-4 ring-1 ring-inset ring-white/10 sm:p-6 lg:grid-cols-2">
        <div className="space-y-2">
          <h2 className="font-display text-xl font-bold uppercase">Before puck drop</h2>
          <Checklist items={pregameChecks(sheet, base.roster, [api.team(g.awayTeamId), api.team(g.homeTeamId)], base.defaultStarters, base.suspensions, base.crew,
            { lineup: api.rules.lineup, submissions: base.submissions })} />
        </div>
        <div className="space-y-2">
          <h2 className="font-display text-xl font-bold uppercase">Officials</h2>
          <OfficialsField />
        </div>
      </section>
      <LineupEditor />
    </main>
  );
}

function Matchup({ teamId, side }: { teamId: number; side: string }): ReactNode {
  const api = useConsoleApi();
  const t = api.team(teamId);
  return (
    <div className="flex items-center gap-4">
      <TeamLogo team={t} size={64} />
      <div className="min-w-0">
        <p className="eyebrow !text-slate-400">{side}</p>
        <p className="truncate font-display text-3xl font-bold uppercase leading-tight">{t.city}</p>
        <p className="flex items-center gap-2 truncate text-slate-300"><TeamChip team={t} /> {t.name}</p>
      </div>
    </div>
  );
}

/**
 * Shots only: a second scorekeeper counts shots on another device (their taps reach the main console
 * through the server). With shot locations on, they log each shot on the rink.
 */
function ShotsView({ onShot, onGoal }: { onShot: (teamId: number, delta: 1 | -1) => void; onGoal: (eventId: number) => void }) {
  const api = useConsoleApi();
  const { sheet, rules } = api;
  const g = sheet.game;
  const live = g.status === 'live' && !api.readOnly;
  const map = !!rules.shotMap;
  return (
    <main className="mx-auto max-w-7xl space-y-3 px-3 pt-3 sm:px-4">
      <p className="text-center text-sm text-slate-400">
        Shots only · {g.status === 'final' ? 'Final' : g.intermission ? `End of the ${periodName(g.period, rules.regulation)}` : periodName(g.period, rules.regulation)} ·
        {' '}{api.team(g.awayTeamId).abbr} {g.awayScore} – {api.team(g.homeTeamId).abbr} {g.homeScore} · keys V and H
      </p>
      {map && <ShotLogger onGoal={onGoal} />}
      {map && <h2 className="pt-2 font-display text-xl font-bold uppercase">Shots without a spot</h2>}
      <div className="grid gap-3 md:grid-cols-2">
        {[g.awayTeamId, g.homeTeamId].map(tid => {
          const t = api.team(tid);
          const n = shotsFor(sheet, tid);
          return (
            <section key={tid} aria-label={`${t.city} ${t.name} shots`} className="flex flex-col gap-3 rounded-3xl bg-slate-900 p-4 ring-1 ring-inset ring-white/10"
              style={{ boxShadow: `inset 0 4px 0 ${api.color(tid)}` }}>
              <div className="flex items-center gap-3">
                <TeamLogo team={t} size={44} />
                <p className="min-w-0 flex-1 truncate font-display text-2xl font-bold uppercase">{t.city} {t.name}</p>
                <span className="score text-6xl tabular-nums" aria-label={`${t.abbr} shots ${n}`}>{n}</span>
              </div>
              <Btn t="primary" className={cx('font-bold uppercase tracking-wide', map ? 'h-16 text-2xl' : 'h-40 text-4xl')} disabled={!live} onClick={() => onShot(tid, 1)} aria-label={`${t.abbr} shot plus one`}>
                <Plus className={map ? 'size-7' : 'size-10'} /> Shot
              </Btn>
              <Btn className="h-14" disabled={!live || n === 0} onClick={() => onShot(tid, -1)} aria-label={`${t.abbr} shot minus one`}><Minus className="size-5" /> Take one back</Btn>
            </section>
          );
        })}
      </div>
    </main>
  );
}

const KEYS: [string, string][] = [
  ['Space', 'Start or stop the clock'],
  ['V', 'A shot for the visitors'],
  ['H', 'A shot for the home team'],
  ['Shift + V', 'A goal for the visitors'],
  ['Shift + H', 'A goal for the home team'],
  ['0–9', 'Pick a player by number in the goal, penalty, goalie and shooter forms'],
  ['Tap the time, then 0–9', 'Type the time of a goal or penalty'],
  ['Ctrl + Z (Cmd + Z)', 'Take back the last goal, penalty, goalie change, timeout or shot'],
  ['Esc', 'Close a form without saving'],
  ['?', 'This list'],
];

function KeysHelp({ onClose }: { onClose: () => void }) {
  return (
    <Sheet title={<span className="flex items-center gap-2"><Keyboard className="size-5" /> Keyboard shortcuts</span>} onClose={onClose}
      footer={<Btn t="primary" className="h-12 px-6" onClick={onClose} data-autofocus>Got it</Btn>}>
      <dl className="grid gap-x-6 gap-y-2 sm:grid-cols-[auto_1fr]">
        {KEYS.map(([k, what]) => (
          <div key={k} className="contents">
            <dt><kbd className="rounded-lg bg-white/10 px-2 py-1 font-mono text-sm ring-1 ring-inset ring-white/15">{k}</kbd></dt>
            <dd className="text-slate-300">{what}</dd>
          </div>
        ))}
      </dl>
    </Sheet>
  );
}

/** No connection: everything keeps working here and is sent when the connection is back. */
function OfflineBanner() {
  const api = useConsoleApi();
  const [online, setOnline] = useState(true);
  useEffect(() => {
    setOnline(navigator.onLine);
    const on = () => setOnline(true);
    const off = () => setOnline(false);
    window.addEventListener('online', on);
    window.addEventListener('offline', off);
    return () => {
      window.removeEventListener('online', on);
      window.removeEventListener('offline', off);
    };
  }, []);
  const n = api.snap.queue.length;
  if (online && api.snap.sync !== 'offline') return null;
  return (
    <p role="status" className="bg-amber-400/15 px-3 py-2 text-center text-sm font-semibold text-amber-100 ring-1 ring-inset ring-amber-400/30">
      {online ? 'The server can’t be reached right now.' : 'No connection.'} Keep scoring: {n ? `${n} ${n === 1 ? 'change waits' : 'changes wait'} on this device` : 'changes wait on this device'} and {n === 1 ? 'is' : 'are'} sent when the connection is back.
    </p>
  );
}
