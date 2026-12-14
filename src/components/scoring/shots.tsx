'use client';
// Shot locations at the console, for a league that records them (Office → Rules → Player stats):
// pick the team, tap where the shot came from on the half of the ice it attacks, the shooter if
// known, and what became of it. A shot on goal counts in the team's shots for the period (and the
// shooter's) like the shot button, so it's never entered twice. Saved like every console command:
// at once on the device, and sent when there is a connection.
import { Pencil, Trash2, Undo2 } from 'lucide-react';
import { useState } from 'react';
import { eventClock } from '@/lib/scoring/format';
import { SPOT_LABEL, spotsOf, spotWords } from '@/lib/scoring/spots';
import { periodLabel, periodName } from '@/lib/scoring/time';
import type { ShotSpot, SpotKind } from '@/lib/scoring/types';
import { useConsoleApi } from './context';
import { Btn, PlayerGrid, Segmented, TeamChip } from './parts';
import { colorOnIce, HalfRink, SpotLegend, SpotMap, SpotMark } from './rink';

type Result = Exclude<SpotKind, 'goal'>;

const RESULT_LABEL: Record<Result, string> = { shot: 'On goal', miss: 'Missed', block: 'Blocked' };
const SAVED_LABEL: Record<Result, string> = { shot: 'shot on goal', miss: 'missed shot', block: 'blocked shot' };

/** The teams' colours on the white ice. */
function useIceColors(): Record<number, string> {
  const api = useConsoleApi();
  const { home, away } = api.base;
  return { [home.id]: colorOnIce(home.primaryColor, home.secondaryColor), [away.id]: colorOnIce(away.primaryColor, away.secondaryColor) };
}

export function ShotLogger({ onGoal }: { onGoal?: (eventId: number) => void }) {
  const api = useConsoleApi();
  const g = api.sheet.game;
  const period = Math.max(1, g.period || 1);
  const colors = useIceColors();
  const [teamId, setTeamId] = useState(g.awayTeamId);
  const [spot, setSpot] = useState<{ x: number; y: number } | null>(null);
  const [kind, setKind] = useState<Result>('shot');
  const [shooter, setShooter] = useState<number | null>(null);
  const [lastRid, setLastRid] = useState<string | null>(null);
  const live = g.status === 'live' && !api.readOnly;
  const t = api.team(teamId);
  const skaters = api.dressed(teamId, { skatersOnly: true });

  const save = () => {
    if (!spot || !live) return;
    const ok = api.run({
      type: 'spot.add', teamId, period, elapsed: api.elapsedNow(), x: spot.x, y: spot.y, kind, playerId: shooter,
    }, `${t.abbr} ${SAVED_LABEL[kind]}${shooter ? ` ${api.names.short(shooter)}` : ''}`, { quiet: true });
    if (!ok) return;
    // the command just queued: what "Undo last spot" takes back
    setLastRid(api.store.get().queue.at(-1)?.requestId ?? null);
    setSpot(null);
    setShooter(null);
    setKind('shot');
  };
  const undo = () => {
    if (!lastRid) return;
    const r = api.store.undo(lastRid);
    setLastRid(null);
    api.store.toast(r.ok ? 'Last spot taken back' : r.error ?? 'Not undone', r.ok ? 'success' : 'error');
  };

  return (
    <section aria-label="Shot locations" className="space-y-4">
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)]">
        <div className="space-y-3 rounded-3xl bg-slate-900 p-3 ring-1 ring-inset ring-white/10 sm:p-4">
          <div className="flex flex-wrap items-center gap-3">
            <Segmented label="Shooting team" size="lg" value={teamId} onChange={v => { setTeamId(v); setShooter(null); }}
              options={[api.base.away, api.base.home].map(x => ({ value: x.id, label: <span className="inline-flex items-center gap-2"><TeamChip team={x} /> {x.city}</span> }))} />
            <span className="text-sm text-slate-400">Saved in the {periodName(period, api.rules.regulation)}</span>
          </div>
          <HalfRink value={spot} onPick={p => live && setSpot(p)} color={colors[teamId]} kind={kind}
            spots={spotsOf(api.sheet.spots, period, teamId)} label={`Where ${t.city} shot from: the half of the ice ${t.abbr} attacks, net on the right`} />
          <div className="space-y-1">
            <p className="text-sm font-semibold text-slate-300">What happened</p>
            <Segmented label="What happened" size="lg" value={kind} onChange={setKind}
              options={(['shot', 'miss', 'block'] as Result[]).map(k => ({ value: k, label: RESULT_LABEL[k] }))} />
          </div>
        </div>
        <div className="flex flex-col gap-3 rounded-3xl bg-slate-900 p-3 ring-1 ring-inset ring-white/10 sm:p-4">
          <p className="text-sm font-semibold text-slate-300">Shooter <span className="font-normal text-slate-400">(optional)</span></p>
          <PlayerGrid size="md" players={skaters} keys={live} onPick={pid => setShooter(s => (s === pid ? null : pid))}
            marks={shooter ? { [shooter]: 'S' } : {}} />
          <div className="mt-auto flex flex-wrap gap-2">
            <Btn t="primary" className="h-14 min-w-44 flex-1 text-lg" disabled={!live || !spot} onClick={save}>
              Save {SAVED_LABEL[kind]}
            </Btn>
            <Btn className="h-14" disabled={!lastRid} onClick={undo}><Undo2 className="size-5" /> Undo last spot</Btn>
          </div>
          <p className="text-xs text-slate-400">
            {kind === 'shot' ? `A shot on goal adds one to ${t.abbr}’s shots: don’t press the shot button for it too.` : 'Missed and blocked shots don’t count as shots on goal.'}
          </p>
        </div>
      </div>
      <PeriodSpots onGoal={onGoal} />
    </section>
  );
}

/** The period's spots on a small map of both ends, and the list (delete a spot, open a goal). */
export function PeriodSpots({ onGoal }: { onGoal?: (eventId: number) => void }) {
  const api = useConsoleApi();
  const g = api.sheet.game;
  const colors = useIceColors();
  const current = Math.max(1, g.period || 1);
  const [chosen, setChosen] = useState<number | 'all' | 'current'>('current');
  const period = chosen === 'all' ? null : chosen === 'current' ? current : Math.min(chosen, current);
  const [focus, setFocus] = useState<number | null>(null);
  const list = spotsOf(api.sheet.spots, period).slice().reverse();
  const readOnly = api.readOnly || g.status !== 'live';
  const periods = Array.from({ length: current }, (_, i) => i + 1);
  const away = api.team(g.awayTeamId);
  const home = api.team(g.homeTeamId);

  const count = (tid: number) => {
    const mine = list.filter(s => s.teamId === tid);
    const n = (k: SpotKind) => mine.filter(s => s.kind === k).length;
    return `${n('shot') + n('goal')} on goal · ${n('miss')} missed · ${n('block')} blocked`;
  };
  const remove = (s: ShotSpot) => {
    const tm = api.team(s.teamId);
    if (s.kind === 'shot' && !window.confirm(`Delete this shot? It comes off ${tm.abbr}’s shots for the period too.`)) return;
    api.run({ type: 'spot.delete', spotId: s.id }, `${tm.abbr} ${SPOT_LABEL[s.kind].toLowerCase()} deleted`);
  };

  return (
    <section aria-label="Shot locations this period" className="rounded-3xl bg-slate-900 p-3 ring-1 ring-inset ring-white/10 sm:p-4">
      <div className="mb-3 flex flex-wrap items-center gap-3">
        <h3 className="font-display text-xl font-bold uppercase">Shot map</h3>
        <Segmented label="Period shown" value={chosen === 'current' ? current : chosen} onChange={v => setChosen(v)}
          options={[...periods.map(p => ({ value: p as number | 'all', label: periodLabel(p, api.rules.regulation) })), { value: 'all' as const, label: 'All' }]} />
      </div>
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)]">
        <SpotMap spots={list} awayTeamId={g.awayTeamId} colors={colors} highlight={focus}
          label={`Shot map: ${away.abbr} ${count(g.awayTeamId)}; ${home.abbr} ${count(g.homeTeamId)}`}>
          <figcaption className="mt-2 space-y-1 text-xs text-slate-400">
            <span className="block">{away.abbr} shoot at the left net, {home.abbr} at the right.</span>
            <span className="block">{away.abbr}: {count(g.awayTeamId)}. {home.abbr}: {count(g.homeTeamId)}.</span>
            <SpotLegend />
          </figcaption>
        </SpotMap>
        {list.length ? (
          <ul className="max-h-96 divide-y divide-white/5 overflow-y-auto rounded-2xl bg-white/[0.03] ring-1 ring-inset ring-white/10">
            {list.map(s => {
              const tm = api.team(s.teamId);
              return (
                <li key={s.id} className="flex items-center gap-2 px-3 py-2" onMouseEnter={() => setFocus(s.id)} onMouseLeave={() => setFocus(null)}>
                  <svg viewBox="-3 -3 6 6" className="size-6 shrink-0 rounded bg-slate-50" aria-hidden><SpotMark x={0} y={0} kind={s.kind} color={colors[s.teamId]} size={0.9} /></svg>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-semibold">
                      {tm.abbr} · {SPOT_LABEL[s.kind]}{s.playerId ? ` · ${api.names.short(s.playerId)}` : ''}
                    </span>
                    <span className="block truncate text-xs text-slate-400">
                      {spotWords(s)}{s.elapsed != null ? ` · ${eventClock(api.rules, { period: s.period, elapsed: s.elapsed }, api.timeMode)}` : ''}{period == null ? ` · ${periodLabel(s.period, api.rules.regulation)}` : ''}
                    </span>
                  </span>
                  {s.kind === 'goal' ? (
                    s.eventId != null && onGoal && g.status === 'live' && !api.readOnly && (
                      <Btn t="quiet" className="h-11 px-3 text-sm" onClick={() => onGoal(s.eventId!)} aria-label={`Change the ${tm.abbr} goal`}>
                        <Pencil className="size-4" /> Goal
                      </Btn>
                    )
                  ) : !readOnly && (
                    <Btn t="quiet" className="h-11 w-11 px-0" onClick={() => remove(s)} onFocus={() => setFocus(s.id)} onBlur={() => setFocus(null)}
                      aria-label={`Delete ${tm.abbr} ${SPOT_LABEL[s.kind].toLowerCase()}, ${spotWords(s)}`}>
                      <Trash2 className="size-5" />
                    </Btn>
                  )}
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="rounded-2xl bg-white/[0.03] px-4 py-8 text-center text-sm text-slate-400 ring-1 ring-inset ring-white/10">
            No shots on the map {period == null ? 'yet' : `in the ${periodName(period, api.rules.regulation)}`}.
          </p>
        )}
      </div>
    </section>
  );
}
