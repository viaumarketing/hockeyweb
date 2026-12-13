'use client';
// Who dresses, with the numbers they wear, and the starting goalies. Before puck drop the usual
// lineup is shown (the active roster); any change saves the team's lineup.
import { Plus, UserPlus } from 'lucide-react';
import { useState } from 'react';
import { cx } from '@/lib/cx';
import type { LineupRow, RosterPlayer } from '@/lib/scoring/types';
import { useConsoleApi } from './context';
import { Btn, Field, inputCls, Segmented, Sheet, TeamChip } from './parts';

const STATUS: Record<string, string> = { ap: 'AP', injured: 'Injured', suspended: 'Suspended', inactive: 'Inactive', released: 'Released', traded: 'Traded', off: 'Not on the roster' };
const numOrder = (n: string | null) => {
  const v = Number.parseInt(n || '', 10);
  return Number.isFinite(v) ? v : 1000;
};

function TeamLineup({ teamId }: { teamId: number }) {
  const api = useConsoleApi();
  const [adding, setAdding] = useState(false);
  const t = api.team(teamId);
  const saved = api.sheet.lineup.filter(l => l.teamId === teamId);
  const has = saved.length > 0;
  const roster = api.base.roster.filter(r => r.teamId === teamId);
  const otherTeamIds = new Set(api.sheet.lineup.filter(l => l.teamId !== teamId).map(l => l.playerId));
  // before the first save: the usual lineup
  const rows: LineupRow[] = has ? saved : roster.filter(r => r.status === 'active' && !r.suspended && !otherTeamIds.has(r.playerId))
    .map(r => ({ teamId, playerId: r.playerId, number: r.number, starter: false }));
  const dressedIds = new Set(rows.map(r => r.playerId));
  const shown: RosterPlayer[] = [
    ...roster.filter(r => dressedIds.has(r.playerId) || !['released', 'traded'].includes(r.status)),
  ].sort((a, b) => Number(a.position === 'G') - Number(b.position === 'G') || numOrder(a.number) - numOrder(b.number));
  const flagged = saved.find(l => l.starter)?.playerId;
  const goalieEvent = api.sheet.events.find(e => e.type === 'goalie' && e.teamId === teamId && e.period === 1 && e.elapsed === 0);
  const starter = flagged ?? goalieEvent?.playerId ?? api.base.defaultStarters[teamId] ?? null;
  const numberOf = (pid: number) => rows.find(r => r.playerId === pid)?.number ?? roster.find(r => r.playerId === pid)?.number ?? '';

  const setLineup = (next: LineupRow[], label: string) => {
    api.run({ type: 'lineup.set', teamId, players: next.map(r => ({ playerId: r.playerId, number: r.number })) }, label, { quiet: true });
  };
  const apText = (r: RosterPlayer) => {
    if (r.status !== 'ap') return '';
    const n = api.base.apGames[r.playerId] ?? 0;
    return api.base.apLimit ? ` · ${n} of ${api.base.apLimit} games` : ` · ${n} ${n === 1 ? 'game' : 'games'}`;
  };
  const toggle = (r: RosterPlayer) => {
    if (api.readOnly) return;
    if (dressedIds.has(r.playerId)) return setLineup(rows.filter(x => x.playerId !== r.playerId), `${t.abbr} lineup`);
    // an affiliate player at the league's limit: dressing them is the scorekeeper's call, once confirmed
    const n = api.base.apGames[r.playerId] ?? 0;
    const limit = api.base.apLimit;
    if (r.status === 'ap' && limit && n >= limit
      && !window.confirm(`${r.firstName} ${r.lastName} has played ${n} of the ${limit} affiliate games allowed this season. Dress them anyway?`)) return;
    setLineup([...rows, { teamId, playerId: r.playerId, number: r.number, starter: false }], `${t.abbr} lineup`);
  };
  const setNumber = (pid: number, value: string) => {
    const v = value.trim().replace(/^#/, '') || null;
    if (v === (rows.find(r => r.playerId === pid)?.number ?? null)) return;
    if (!dressedIds.has(pid)) return;
    setLineup(rows.map(r => (r.playerId === pid ? { ...r, number: v } : r)), `${t.abbr} number`);
  };
  const dressAll = () => setLineup(roster.filter(r => r.status === 'active' && !r.suspended && !otherTeamIds.has(r.playerId)).map(r => ({ teamId, playerId: r.playerId, number: r.number, starter: false })), `${t.abbr} lineup`);

  const skaters = shown.filter(r => dressedIds.has(r.playerId) && r.position !== 'G').length;
  const goalies = shown.filter(r => dressedIds.has(r.playerId) && r.position === 'G').length;

  return (
    <section className="min-w-0 rounded-2xl bg-white/[0.04] ring-1 ring-inset ring-white/10" aria-label={`${t.city} ${t.name} lineup`}>
      <header className="flex flex-wrap items-center gap-2 border-b border-white/10 px-3 py-3 sm:px-4" style={{ boxShadow: `inset 4px 0 0 ${api.color(teamId)}` }}>
        <TeamChip team={api.team(teamId)} />
        <h3 className="min-w-0 flex-1 truncate font-display text-xl font-bold uppercase">{t.city} {t.name}</h3>
        <span className="text-sm text-slate-400">{skaters} skaters · {goalies} G{!has && ' · usual lineup'}</span>
      </header>
      <ul className="divide-y divide-white/5">
        {shown.map(r => {
          const on = dressedIds.has(r.playerId);
          const isStarter = r.position === 'G' && starter === r.playerId;
          return (
            <li key={r.playerId} className={cx('flex items-center gap-2 px-2 py-1.5 sm:px-3', !on && 'opacity-60')}>
              <button type="button" role="switch" aria-checked={on} aria-label={`${r.firstName} ${r.lastName} dressed`} disabled={api.readOnly || (!on && r.suspended)}
                onClick={() => toggle(r)}
                className={cx('flex h-12 w-12 shrink-0 items-center justify-center rounded-xl text-lg font-bold ring-1 ring-inset transition-colors disabled:opacity-40',
                  on ? 'bg-emerald-400 text-slate-950 ring-emerald-300' : 'bg-white/5 text-slate-500 ring-white/15')}>
                {on ? '✓' : ''}
              </button>
              <input aria-label={`Number for ${r.firstName} ${r.lastName}`} inputMode="numeric" maxLength={3} disabled={!on || api.readOnly}
                defaultValue={numberOf(r.playerId) ?? ''} key={`${r.playerId}:${numberOf(r.playerId)}`}
                onBlur={e => setNumber(r.playerId, e.currentTarget.value)} onKeyDown={e => e.key === 'Enter' && e.currentTarget.blur()}
                className="score h-12 w-16 shrink-0 rounded-xl bg-black/30 text-center text-2xl text-white ring-1 ring-inset ring-white/15 focus:outline-none focus:ring-2 focus:ring-sky-400 disabled:opacity-50" />
              <span className="min-w-0 flex-1">
                <span className="block truncate font-semibold">{r.firstName} {r.lastName}{r.letter ? <span className="ml-1 text-amber-300">({r.letter})</span> : null}</span>
                <span className="block truncate text-xs text-slate-400">{r.position}{STATUS[r.status] ? ` · ${STATUS[r.status]}` : ''}{apText(r)}{r.suspended && r.status !== 'suspended' ? ' · Suspended this game' : ''}</span>
              </span>
              {r.position === 'G' && (
                <button type="button" aria-pressed={isStarter} disabled={api.readOnly}
                  onClick={() => api.run({ type: 'lineup.starter', teamId, playerId: r.playerId }, `${t.abbr} starting goalie`, { quiet: true })}
                  className={cx('h-11 shrink-0 rounded-xl px-3 text-sm font-semibold ring-1 ring-inset', isStarter ? 'bg-sky-400 text-slate-950 ring-sky-300' : 'text-slate-300 ring-white/15 hover:bg-white/10')}>
                  {isStarter ? 'Starting' : 'Start'}
                </button>
              )}
            </li>
          );
        })}
      </ul>
      {!api.readOnly && (
        <footer className="flex flex-wrap gap-2 border-t border-white/10 px-3 py-3 sm:px-4">
          <Btn className="h-11 text-sm" onClick={dressAll}>Dress all active</Btn>
          {api.base.perms.roster[teamId] && <Btn className="h-11 text-sm" onClick={() => setAdding(true)}><UserPlus className="size-4" /> Add a player</Btn>}
        </footer>
      )}
      {adding && <AddPlayer teamId={teamId} onClose={() => setAdding(false)} />}
    </section>
  );
}

function AddPlayer({ teamId, onClose }: { teamId: number; onClose: () => void }) {
  const api = useConsoleApi();
  const t = api.team(teamId);
  const [first, setFirst] = useState('');
  const [last, setLast] = useState('');
  const [number, setNumber] = useState('');
  const [position, setPosition] = useState<'F' | 'D' | 'G'>('F');
  const [status, setStatus] = useState<'ap' | 'active'>('ap');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [twin, setTwin] = useState(false);
  const save = async () => {
    setBusy(true);
    setError(null);
    const r = await api.store.direct({ type: 'roster.add', teamId, firstName: first, lastName: last, position, number: number || null, status, newPerson: twin });
    setBusy(false);
    if (!r.ok) {
      setError(r.error ?? 'Not saved');
      return;
    }
    api.store.toast(`${first} ${last} added to ${t.abbr} and dressed`, 'success');
    onClose();
  };
  return (
    <Sheet title={`Add a player to ${t.abbr}`} onClose={onClose}
      footer={(
        <>
          <span className="mr-auto text-sm text-slate-400">They join the team&apos;s roster for the season and are dressed for this game.</span>
          <Btn className="h-12" onClick={onClose}>Cancel</Btn>
          <Btn t="primary" className="h-12 px-6" disabled={busy || !first.trim() || !last.trim()} onClick={save}><Plus className="size-5" /> Add</Btn>
        </>
      )}>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="First name"><input className={inputCls} value={first} onChange={e => setFirst(e.target.value)} autoComplete="off" data-autofocus /></Field>
        <Field label="Last name"><input className={inputCls} value={last} onChange={e => setLast(e.target.value)} autoComplete="off" /></Field>
        <Field label="Number"><input className={inputCls} inputMode="numeric" maxLength={3} value={number} onChange={e => setNumber(e.target.value)} /></Field>
        <Field label="Position">
          <Segmented label="Position" size="lg" value={position} onChange={setPosition} options={[{ value: 'F', label: 'Forward' }, { value: 'D', label: 'Defence' }, { value: 'G', label: 'Goalie' }]} />
        </Field>
        <Field label="Joins as">
          <Segmented label="Joins as" size="lg" value={status} onChange={setStatus} options={[{ value: 'ap', label: 'Affiliate (AP)' }, { value: 'active', label: 'Rostered player' }]} />
        </Field>
      </div>
      {error && (
        <div className="mt-4 rounded-xl bg-red-950 p-3 text-red-100 ring-1 ring-red-500/40" role="alert">
          {error}
          {/already in the league/.test(error) && (
            <label className="mt-2 flex items-center gap-2 text-sm">
              <input type="checkbox" className="size-5" checked={twin} onChange={e => setTwin(e.target.checked)} /> This is someone else with the same name
            </label>
          )}
        </div>
      )}
    </Sheet>
  );
}

export function LineupEditor() {
  const api = useConsoleApi();
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <TeamLineup teamId={api.sheet.game.awayTeamId} />
      <TeamLineup teamId={api.sheet.game.homeTeamId} />
    </div>
  );
}
