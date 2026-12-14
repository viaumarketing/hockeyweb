'use client';
// Recording and correcting goals, penalties and goalie changes: a few big taps each.
import { Check, ChevronDown, MapPin, ShieldOff, Trash2, Users } from 'lucide-react';
import { useMemo, useState } from 'react';
import { cx } from '@/lib/cx';
import { eventClock } from '@/lib/scoring/format';
import { linkedExtras, type PenaltyExtra } from '@/lib/scoring/reducer';
import { classOf, currentGoalie, goalieAt, lastRealGoalie, suggestStrength } from '@/lib/scoring/strength';
import { spotWords } from '@/lib/scoring/spots';
import { gameTime, periodLabel, periodLen, periodName } from '@/lib/scoring/time';
import { type SheetEvent, STRENGTH_LABEL, type Strength } from '@/lib/scoring/types';
import { useConsoleApi } from './context';
import { Btn, Field, inputCls, PlayerGrid, Segmented, Sheet, TeamChip, TimeEntry } from './parts';
import { colorOnIce, HalfRink } from './rink';

/** Where a new event goes: the current period, at the console clock's time (or the last time typed). */
function defaultMoment(api: ReturnType<typeof useConsoleApi>): { period: number; elapsed: number } {
  const g = api.sheet.game;
  const period = Math.max(1, g.period || 1);
  const now = api.elapsedNow();
  if (now != null) return { period, elapsed: now };
  const last = api.sheet.events.filter(e => e.period === period).sort((a, b) => b.elapsed - a.elapsed)[0];
  return { period, elapsed: last?.elapsed ?? 0 };
}

/** The moment of an event: shown in one line, opened to change it. */
function MomentBlock({ period, elapsed, onPeriod, onElapsed, startOpen }: {
  period: number; elapsed: number; onPeriod: (p: number) => void; onElapsed: (s: number) => void; startOpen: boolean;
}) {
  const api = useConsoleApi();
  const [open, setOpen] = useState(startOpen);
  const reg = api.rules.regulation;
  const len = periodLen(api.rules, period);
  const periods = Array.from({ length: Math.max(1, api.sheet.game.period || 1) }, (_, i) => i + 1);
  const nowEl = api.elapsedNow();
  return (
    <section className="rounded-2xl bg-white/[0.04] p-3 ring-1 ring-inset ring-white/10">
      <button type="button" onClick={() => setOpen(o => !o)} aria-expanded={open}
        className="flex w-full items-center gap-3 rounded-xl px-1 py-1 text-left">
        <span className="eyebrow !text-slate-400">When</span>
        <span className="score text-3xl">{eventClock(api.rules, { period, elapsed }, api.timeMode)}</span>
        <span className="text-slate-300">{api.timeMode === 'remaining' ? 'left in' : 'into'} the {periodName(period, reg)}</span>
        <span className="ml-auto inline-flex items-center gap-1 text-sm font-semibold text-sky-300">
          Change <ChevronDown className={cx('size-4 transition-transform', open && 'rotate-180')} />
        </span>
      </button>
      {open && (
        <div className="mt-3 space-y-3">
          {periods.length > 1 && (
            <Segmented label="Period" size="lg" value={period} onChange={p => { onPeriod(p); onElapsed(Math.min(elapsed, periodLen(api.rules, p))); }}
              options={periods.map(p => ({ value: p, label: periodLabel(p, reg) }))} />
          )}
          <TimeEntry value={elapsed} onChange={onElapsed} periodLength={len} mode={api.timeMode} onMode={api.setTimeMode}
            nowElapsed={period === (api.sheet.game.period || 1) ? nowEl : null} />
        </div>
      )}
    </section>
  );
}

// ---------------------------------------------------------------------------------------------
// Goal
// ---------------------------------------------------------------------------------------------

export function GoalForm({ teamId: initialTeam, event, onClose }: { teamId: number; event?: SheetEvent; onClose: () => void }) {
  const api = useConsoleApi();
  const first = event ? { period: event.period, elapsed: event.elapsed } : defaultMoment(api);
  const [teamId, setTeamId] = useState(event?.teamId ?? initialTeam);
  const [period, setPeriod] = useState(first.period);
  const [elapsed, setElapsed] = useState(first.elapsed);
  const [scorer, setScorer] = useState<number | null>(event?.playerId ?? null);
  const [a1, setA1] = useState<number | null>(event?.assist1Id ?? null);
  const [a2, setA2] = useState<number | null>(event?.assist2Id ?? null);
  const [strength, setStrength] = useState<Strength | null>(event?.strength ?? null);
  const [onIceOpen, setOnIceOpen] = useState(false);
  const savedFor = event ? api.sheet.onIce.filter(o => o.eventId === event.id && o.teamId === event.teamId).map(o => o.playerId) : [];
  const savedAgainst = event ? api.sheet.onIce.filter(o => o.eventId === event.id && o.teamId !== event.teamId).map(o => o.playerId) : [];
  const [forIds, setForIds] = useState<number[]>(savedFor);
  const [againstIds, setAgainstIds] = useState<number[]>(savedAgainst);
  const [onIceTouched, setOnIceTouched] = useState(false);
  const [note, setNote] = useState(event?.note ?? '');
  // where it was scored from, for a league that records shot locations
  const savedSpot = event ? api.sheet.spots?.find(x => x.eventId === event.id) ?? null : null;
  const [spot, setSpot] = useState<{ x: number; y: number } | null>(savedSpot ? { x: savedSpot.x, y: savedSpot.y } : null);
  const [spotTouched, setSpotTouched] = useState(false);
  const [spotOpen, setSpotOpen] = useState(false);
  const t = api.team(teamId);
  const opp = api.other(teamId);
  const players = api.dressed(teamId);
  const guess = useMemo(() => suggestStrength(api.sheet, api.rules, teamId, period, elapsed, event?.id), [api.sheet, api.rules, teamId, period, elapsed, event?.id]);
  const shownStrength: Strength = strength ?? guess.strength;

  const marks: Record<number, string> = {};
  if (scorer) marks[scorer] = 'G';
  if (a1) marks[a1] = 'A1';
  if (a2) marks[a2] = 'A2';
  const pick = (pid: number) => {
    if (pid === scorer) return setScorer(null);
    if (pid === a1) return setA1(null);
    if (pid === a2) return setA2(null);
    if (!scorer) setScorer(pid);
    else if (!a1) setA1(pid);
    else setA2(pid);
  };
  const toggle = (list: number[], set: (v: number[]) => void, pid: number) => {
    setOnIceTouched(true);
    set(list.includes(pid) ? list.filter(x => x !== pid) : list.length >= 6 ? list : [...list, pid]);
  };

  const save = () => {
    const assists = [a1, a2].filter(Boolean) as number[];
    const st = strength ?? guess.strength;
    const onIce = onIceTouched ? { onIceFor: forIds, onIceAgainst: againstIds } : {};
    const label = `Goal ${t.abbr}${scorer ? ` ${api.names.short(scorer)}` : ''}`;
    const ok = event
      ? api.run({
        type: 'event.update', eventId: event.id,
        patch: { teamId, period, elapsed, playerId: scorer, assist1Id: assists[0] ?? null, assist2Id: assists[1] ?? null, strength: st, note: note || null },
        ...onIce, ...(spotTouched ? { spot } : {}),
      }, `${label} changed`)
      : api.run({
        type: 'goal.add', teamId, period, elapsed, playerId: scorer, assist1Id: assists[0] ?? null, assist2Id: assists[1] ?? null, strength: st,
        note: note || null, addShot: true, shooterShot: api.shooters && !!scorer, ...onIce, ...(spot ? { spot } : {}),
      }, label, { undo: true });
    if (ok) onClose();
  };
  const remove = () => {
    if (event && api.run({ type: 'event.delete', eventId: event.id }, 'Goal deleted')) onClose();
  };

  return (
    <Sheet wide accent={api.color(teamId)} onClose={onClose}
      title={<span className="flex items-center gap-3"><TeamChip team={api.team(teamId)} /> {event ? 'Change goal' : 'Goal'}</span>}
      footer={(
        <>
          {event && <Btn t="danger" className="h-14" onClick={remove}><Trash2 className="size-5" /> Delete</Btn>}
          <span className="mr-auto hidden text-sm text-slate-400 md:block">
            {scorer ? `${api.names.short(scorer)}${a1 ? `, assists ${[a1, a2].filter(Boolean).map(x => api.names.short(x)).join(' and ')}` : ', unassisted'}` : 'Tap the scorer, then the assists.'}
          </span>
          <Btn t="plain" className="h-14 px-6" onClick={onClose}>Cancel</Btn>
          <Btn t="goal" className="h-14 min-w-44 px-8 text-lg" onClick={save} data-autofocus>{event ? 'Save changes' : scorer ? 'Save goal' : 'Save (scorer later)'}</Btn>
        </>
      )}>
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_22rem]">
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-slate-400">
            <span><b className="text-white">1st tap</b> scorer</span><span><b className="text-white">2nd, 3rd</b> assists</span><span>tap again to remove</span>
          </div>
          <PlayerGrid players={players} marks={marks} onPick={pick} keys />
        </div>
        <div className="space-y-3">
          <MomentBlock period={period} elapsed={elapsed} onPeriod={setPeriod} onElapsed={setElapsed} startOpen={api.elapsedNow() == null && !event} />
          <section className="rounded-2xl bg-white/[0.04] p-3 ring-1 ring-inset ring-white/10">
            <div className="mb-2 flex items-baseline justify-between gap-2">
              <span className="eyebrow !text-slate-400">Strength</span>
              {!strength && <span className="text-xs text-slate-400">suggested: {guess.why}</span>}
            </div>
            <Segmented label="Strength" size="lg" value={shownStrength} onChange={v => setStrength(v)}
              options={(['EV', 'PP', 'SH', 'EN', 'PS'] as Strength[]).map(s => ({ value: s, label: s, hint: STRENGTH_LABEL[s] }))} />
            <p className="mt-2 text-sm text-slate-300">{STRENGTH_LABEL[shownStrength]}</p>
          </section>
          {event && (
            <Field label="Team">
              <Segmented label="Team" value={teamId} onChange={v => { setTeamId(v); setScorer(null); setA1(null); setA2(null); setForIds([]); setAgainstIds([]); setOnIceTouched(true); }}
                options={[api.base.away, api.base.home].map(x => ({ value: x.id, label: x.abbr }))} />
            </Field>
          )}
          <Field label="Note (optional)">
            <input className={inputCls} value={note} maxLength={300} onChange={e => setNote(e.target.value)} placeholder="Deflection, video review…" />
          </Field>
        </div>
      </div>
      {(api.rules.shotMap || savedSpot) && <section className="mt-4 rounded-2xl bg-white/[0.04] ring-1 ring-inset ring-white/10">
        <button type="button" className="flex w-full items-center gap-2 px-4 py-3 text-left font-semibold" aria-expanded={spotOpen} onClick={() => setSpotOpen(o => !o)}>
          <MapPin className="size-5 text-slate-400" /> Where was it scored from?
          <span className="text-sm font-normal text-slate-400">{spot ? spotWords(spot) : 'optional'}</span>
          <ChevronDown className={cx('ml-auto size-5 transition-transform', spotOpen && 'rotate-180')} />
        </button>
        {spotOpen && (
          <div className="grid gap-3 px-4 pb-4 md:grid-cols-[minmax(0,1fr)_auto] md:items-end">
            <HalfRink value={spot} onPick={p => { setSpot(p); setSpotTouched(true); }} kind="goal"
              color={colorOnIce(api.team(teamId).primaryColor, api.team(teamId).secondaryColor)}
              label={`Where ${t.city} scored from: the half of the ice ${t.abbr} attacks, net on the right`} className="max-w-xl" />
            {spot && <Btn className="h-12" onClick={() => { setSpot(null); setSpotTouched(true); }}>Clear the spot</Btn>}
          </div>
        )}
      </section>}
      {/* who was on the ice only counts for plus/minus: asked while the league shows it, or to fix a goal that has it */}
      {(api.rules.stats.plusMinus || savedFor.length > 0 || savedAgainst.length > 0) && <section className="mt-4 rounded-2xl bg-white/[0.04] ring-1 ring-inset ring-white/10">
        <button type="button" className="flex w-full items-center gap-2 px-4 py-3 text-left font-semibold" aria-expanded={onIceOpen} onClick={() => setOnIceOpen(o => !o)}>
          <Users className="size-5 text-slate-400" /> On the ice (plus/minus)
          <span className="text-sm font-normal text-slate-400">{forIds.length || againstIds.length ? `${forIds.length} + ${againstIds.length} picked` : 'optional'}</span>
          <ChevronDown className={cx('ml-auto size-5 transition-transform', onIceOpen && 'rotate-180')} />
        </button>
        {onIceOpen && (
          <div className="grid gap-4 px-4 pb-4 md:grid-cols-2">
            <div>
              <p className="mb-2 text-sm font-semibold">{t.abbr} skaters <span className="font-normal text-slate-400">(the scorer and assists count)</span></p>
              <PlayerGrid size="md" players={api.dressed(teamId, { skatersOnly: true })} onPick={pid => toggle(forIds, setForIds, pid)}
                marks={Object.fromEntries(forIds.map(id => [id, '+']))} />
            </div>
            <div>
              <p className="mb-2 text-sm font-semibold">{api.team(opp).abbr} skaters</p>
              <PlayerGrid size="md" players={api.dressed(opp, { skatersOnly: true })} onPick={pid => toggle(againstIds, setAgainstIds, pid)}
                marks={Object.fromEntries(againstIds.map(id => [id, '−']))} />
            </div>
          </div>
        )}
      </section>}
    </Sheet>
  );
}

// ---------------------------------------------------------------------------------------------
// Penalty
// ---------------------------------------------------------------------------------------------

const COMMON = ['Tripping', 'Hooking', 'Slashing', 'Roughing', 'Interference', 'Holding', 'High-Sticking', 'Cross-Checking', 'Boarding', 'Too Many Men', 'Delay of Game', 'Unsportsmanlike Conduct', 'Fighting', 'Misconduct'];

export function PenaltyForm({ teamId, event, onClose }: { teamId: number; event?: SheetEvent; onClose: () => void }) {
  const api = useConsoleApi();
  const first = event ? { period: event.period, elapsed: event.elapsed } : defaultMoment(api);
  const [period, setPeriod] = useState(first.period);
  const [elapsed, setElapsed] = useState(first.elapsed);
  const [playerId, setPlayerId] = useState<number | null | undefined>(event ? event.playerId : undefined);
  const [infraction, setInfraction] = useState(event?.infraction ?? '');
  const [classId, setClassId] = useState<number | null>(event ? classOf(api.rules, event)?.id ?? null : null);
  const [lengthTouched, setLengthTouched] = useState(!!event);
  const [servedBy, setServedBy] = useState<number | null>(event?.servedById ?? null);
  // another player serves it (an injured player's penalty, say): open for any penalty
  const [serveOpen, setServeOpen] = useState(!!event?.servedById);
  const [filter, setFilter] = useState('');
  const [note, setNote] = useState(event?.note ?? '');
  // connected penalties the scorekeeper unticked
  const [skip, setSkip] = useState<string[]>([]);
  const t = api.team(teamId);
  const classes = api.rules.classes.filter(c => c.active || c.id === classId);
  const types = api.rules.types.filter(x => x.active);
  const common = COMMON.map(n => types.find(x => x.name.toLowerCase() === n.toLowerCase())).filter(Boolean) as typeof types;
  const shownTypes = filter.trim()
    ? types.filter(x => x.name.toLowerCase().includes(filter.trim().toLowerCase()))
    : (common.length >= 6 ? common : types.slice(0, 14));
  const cls = classId ? api.rules.classes.find(c => c.id === classId) ?? null : null;
  const isGoalie = !!playerId && api.names.player(playerId)?.position === 'G';
  // what gets saved: the picked (or typed) infraction, at the picked length or else its usual one
  const called = infraction.trim() || filter.trim();
  const savedClassId = classId ?? types.find(x => x.name === called)?.classId ?? classes.find(x => x.minutes === 2)?.id ?? null;
  const classById = (id: number | null) => (id ? api.rules.classes.find(c => c.id === id) ?? null : null);
  // penalties that come with this one (Office → Rules → Penalties), less the ones it already came with
  const came = event ? api.sheet.events.filter(e => e.linkedToId === event.id) : [];
  const keyOf = (x: PenaltyExtra) => `${x.penaltyClassId}:${x.infraction.toLowerCase()}`;
  const extras = linkedExtras(api.rules, called, savedClassId)
    .filter(x => !came.some(e => e.penaltyClassId === x.penaltyClassId && (e.infraction ?? '').toLowerCase() === x.infraction.toLowerCase()));
  const extrasOn = extras.filter(x => !skip.includes(keyOf(x)));
  const outOfGame = (c: { powerPlay: boolean; minutes: number } | null | undefined) => !!c && (!c.powerPlay || c.minutes >= 10);
  // with a misconduct the player sits longer than the penalty: a teammate serves it
  const withMisconduct = extrasOn.some(x => outOfGame(classById(x.penaltyClassId))) || came.some(e => outOfGame(classOf(api.rules, e)));
  const needsServer = playerId === null || isGoalie || outOfGame(cls) || withMisconduct;
  const showServer = needsServer || serveOpen;
  const serverReason = playerId === null ? 'a bench penalty' : isGoalie ? "a goalie's penalty" : withMisconduct && !outOfGame(cls) ? 'it comes with a misconduct'
    : 'a misconduct';

  const chooseType = (name: string) => {
    setInfraction(name);
    const ty = types.find(x => x.name === name);
    if (!lengthTouched && ty?.classId) setClassId(ty.classId);
  };
  const save = () => {
    if (!called) return api.store.toast('Pick the infraction.', 'error');
    if (playerId === undefined) return api.store.toast('Pick the player (or Bench).', 'error');
    const plus = extrasOn.map(x => ` + ${classById(x.penaltyClassId)?.name.toLowerCase() ?? 'penalty'}`).join('');
    const label = `Penalty ${t.abbr} ${playerId ? api.names.short(playerId) : 'bench'} · ${called}${plus}`;
    const body = { period, elapsed, playerId, infraction: called, penaltyClassId: savedClassId, servedById: showServer ? servedBy : null, note: note || null };
    const more = extrasOn.length ? extrasOn : undefined;
    const ok = event
      ? api.run({ type: 'event.update', eventId: event.id, patch: { ...body, teamId }, extras: more }, `${label} changed`)
      : api.run({ type: 'penalty.add', teamId, ...body, extras: more }, label, { undo: true });
    if (ok) onClose();
  };
  const remove = () => {
    if (event && api.run({ type: 'event.delete', eventId: event.id }, 'Penalty deleted')) onClose();
  };
  const skaters = api.dressed(teamId);

  return (
    <Sheet wide accent={api.color(teamId)} onClose={onClose}
      title={<span className="flex items-center gap-3"><TeamChip team={api.team(teamId)} /> {event ? 'Change penalty' : 'Penalty'}</span>}
      footer={(
        <>
          {event && <Btn t="danger" className="h-14" onClick={remove}><Trash2 className="size-5" /> Delete</Btn>}
          <span className="mr-auto hidden text-sm text-slate-400 md:block">
            {playerId === undefined ? 'Tap the player, the infraction and the length.' : `${playerId ? api.names.short(playerId) : 'Bench'}${infraction ? ` · ${infraction}` : ''}${cls ? ` · ${cls.name} ${cls.minutes}:00` : ''}${extrasOn.map(x => ` + ${classById(x.penaltyClassId)?.name ?? 'penalty'}`).join('')}${showServer && servedBy ? ` · served by ${api.names.short(servedBy)}` : ''}`}
          </span>
          <Btn className="h-14 px-6" onClick={onClose}>Cancel</Btn>
          <Btn t="penalty" className="h-14 min-w-44 px-8 text-lg" onClick={save}>{event ? 'Save changes' : extrasOn.length ? `Save ${extrasOn.length + 1} penalties` : 'Save penalty'}</Btn>
        </>
      )}>
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_22rem]">
        <div className="space-y-3">
          <div className="flex items-center justify-between gap-2">
            <span className="eyebrow !text-slate-400">Player</span>
            <Btn t={playerId === null ? 'primary' : 'plain'} className="h-11" aria-pressed={playerId === null} onClick={() => setPlayerId(playerId === null ? undefined : null)}>
              Bench penalty
            </Btn>
          </div>
          <PlayerGrid players={skaters} marks={playerId ? { [playerId]: '✓' } : {}} onPick={pid => setPlayerId(pid === playerId ? undefined : pid)} keys />
          {showServer ? (
            <div>
              <div className="mb-2 mt-4 flex flex-wrap items-center justify-between gap-2">
                <p className="text-sm font-semibold">Served by <span className="font-normal text-slate-400">{needsServer ? `(${serverReason}: optional)` : '(the teammate who sits in the box)'}</span></p>
                {!needsServer && (
                  <Btn className="h-10" onClick={() => { setServeOpen(false); setServedBy(null); }}>The player serves it</Btn>
                )}
              </div>
              <PlayerGrid size="md" players={api.dressed(teamId, { skatersOnly: true }).filter(p => p.playerId !== playerId)}
                marks={servedBy ? { [servedBy]: 'S' } : {}} onPick={pid => setServedBy(pid === servedBy ? null : pid)} />
            </div>
          ) : playerId ? (
            <Btn className="mt-3 h-11" onClick={() => setServeOpen(true)}>Served by another player</Btn>
          ) : null}
        </div>
        <div className="space-y-3">
          <MomentBlock period={period} elapsed={elapsed} onPeriod={setPeriod} onElapsed={setElapsed} startOpen={api.elapsedNow() == null && !event} />
          <section className="rounded-2xl bg-white/[0.04] p-3 ring-1 ring-inset ring-white/10">
            <span className="eyebrow !text-slate-400">Length</span>
            <div className="mt-2 grid grid-cols-2 gap-2">
              {classes.map(c => (
                <Btn key={c.id} t={classId === c.id ? 'penalty' : 'plain'} aria-pressed={classId === c.id} className="h-12 justify-between text-left"
                  onClick={() => { setClassId(c.id); setLengthTouched(true); }}>
                  <span className="truncate">{c.name}</span><span className="score text-lg">{c.minutes}</span>
                </Btn>
              ))}
            </div>
          </section>
          {(extras.length > 0 || came.length > 0) && (
            <section className="rounded-2xl bg-white/[0.04] p-3 ring-1 ring-inset ring-white/10">
              <span className="eyebrow !text-slate-400">Comes with</span>
              <div className="mt-2 grid gap-2">
                {came.map(e => {
                  const c = classOf(api.rules, e);
                  return (
                    <div key={e.id} className="flex h-12 items-center justify-between gap-2 rounded-xl bg-white/[0.06] px-3">
                      <span className="truncate">{c?.name ?? 'Penalty'}{e.infraction && e.infraction.toLowerCase() !== called.toLowerCase() ? ` · ${e.infraction}` : ''}</span>
                      <span className="score text-lg">{c?.minutes ?? e.pim ?? ''}</span>
                    </div>
                  );
                })}
                {extras.map(x => {
                  const c = classById(x.penaltyClassId);
                  const k = keyOf(x);
                  const on = !skip.includes(k);
                  return (
                    <Btn key={k} t={on ? 'penalty' : 'plain'} aria-pressed={on} className="h-12 justify-between text-left"
                      onClick={() => setSkip(on ? [...skip, k] : skip.filter(v => v !== k))}>
                      <span className="flex min-w-0 items-center gap-2">
                        <span aria-hidden className={cx('flex size-5 shrink-0 items-center justify-center rounded border', on ? 'border-transparent bg-white text-slate-900' : 'border-white/40')}>
                          {on && <Check className="size-4" />}
                        </span>
                        <span className="truncate">{c?.name ?? 'Penalty'}{x.infraction.toLowerCase() !== called.toLowerCase() ? ` · ${x.infraction}` : ''}</span>
                      </span>
                      <span className="score text-lg">{c?.minutes}</span>
                    </Btn>
                  );
                })}
              </div>
              <p className="mt-2 text-xs text-slate-400">
                {extras.length ? 'Saved as a penalty of its own with this one. Untick it if the referee didn’t call it.' : 'Saved with this penalty: it moves with it and is deleted with it.'}
              </p>
            </section>
          )}
        </div>
      </div>
      <section className="mt-4 rounded-2xl bg-white/[0.04] p-3 ring-1 ring-inset ring-white/10">
        <div className="flex flex-wrap items-center gap-3">
          <span className="eyebrow !text-slate-400">Infraction</span>
          <input className={cx(inputCls, 'h-11 max-w-xs')} placeholder="Search all infractions…" value={filter} onChange={e => setFilter(e.target.value)} aria-label="Search infractions" />
          {infraction && <span className="text-sm text-amber-200">Picked: <b>{infraction}</b></span>}
        </div>
        <div className="mt-3 grid grid-cols-[repeat(auto-fill,minmax(10rem,1fr))] gap-2">
          {shownTypes.map(x => (
            <Btn key={x.name} t={infraction === x.name ? 'penalty' : 'plain'} aria-pressed={infraction === x.name} className="h-12 justify-start text-left" onClick={() => chooseType(x.name)}>
              <span className="truncate">{x.name}</span>
            </Btn>
          ))}
          {filter.trim() && !types.some(x => x.name.toLowerCase() === filter.trim().toLowerCase()) && (
            <Btn className="h-12 justify-start" onClick={() => chooseType(filter.trim())}>Use “{filter.trim()}”</Btn>
          )}
        </div>
        <Field label="Note (optional)">
          <input className={cx(inputCls, 'mt-1')} value={note} maxLength={300} onChange={e => setNote(e.target.value)} />
        </Field>
      </section>
    </Sheet>
  );
}

// ---------------------------------------------------------------------------------------------
// Goalie
// ---------------------------------------------------------------------------------------------

export function GoalieForm({ teamId, event, onClose }: { teamId: number; event?: SheetEvent; onClose: () => void }) {
  const api = useConsoleApi();
  const first = event ? { period: event.period, elapsed: event.elapsed } : defaultMoment(api);
  const [period, setPeriod] = useState(first.period);
  const [elapsed, setElapsed] = useState(first.elapsed);
  const [pick, setPick] = useState<number | null | undefined>(event ? event.playerId : undefined);
  const [all, setAll] = useState(false);
  const t = api.team(teamId);
  const inNet = event ? goalieAt({ events: api.sheet.events.filter(e => e.id !== event.id) }, api.rules, teamId, gameTime(api.rules, period, elapsed)) : currentGoalie(api.sheet, teamId);
  const last = lastRealGoalie(api.sheet, teamId);
  const goalies = api.dressed(teamId, { goaliesOnly: true });
  const players = all || !goalies.length ? api.dressed(teamId) : goalies;

  const save = (playerId: number | null) => {
    const label = playerId ? `${t.abbr} goalie ${api.names.short(playerId)}` : `${t.abbr} goalie pulled`;
    const ok = event
      ? api.run({ type: 'event.update', eventId: event.id, patch: { period, elapsed, playerId } }, `${label} (changed)`)
      : api.run({ type: 'goalie.set', teamId, period, elapsed, playerId }, label, { undo: true });
    if (ok) onClose();
  };
  return (
    <Sheet accent={api.color(teamId)} onClose={onClose}
      title={<span className="flex items-center gap-3"><TeamChip team={api.team(teamId)} /> {event ? 'Change goalie entry' : 'Goalie'}</span>}
      footer={(
        <>
          {event && <Btn t="danger" className="h-14" onClick={() => api.run({ type: 'event.delete', eventId: event.id }, 'Goalie entry deleted') && onClose()}><Trash2 className="size-5" /> Delete</Btn>}
          <span className="mr-auto" />
          <Btn className="h-14 px-6" onClick={onClose}>Cancel</Btn>
          {pick !== undefined && <Btn t="primary" className="h-14 px-8 text-lg" onClick={() => save(pick)}>{pick ? `Put ${api.names.short(pick)} in` : 'Leave the net empty'}</Btn>}
        </>
      )}>
      <div className="space-y-4">
        <p className="text-lg">
          In net now: <b>{inNet ? api.names.long(inNet) : inNet === null ? 'nobody (empty net)' : 'no goalie recorded'}</b>
        </p>
        {!event && (
          <div className="grid gap-2 sm:grid-cols-2">
            {inNet ? (
              <Btn t="penalty" className="h-16 text-lg" onClick={() => save(null)}><ShieldOff className="size-6" /> Pull the goalie (empty net)</Btn>
            ) : last ? (
              <Btn t="go" className="h-16 text-lg" onClick={() => save(last)}>Goalie back in: {api.names.short(last)}</Btn>
            ) : null}
          </div>
        )}
        <MomentBlock period={period} elapsed={elapsed} onPeriod={setPeriod} onElapsed={setElapsed} startOpen={!!event || api.elapsedNow() == null} />
        <div>
          <div className="mb-2 flex items-center justify-between">
            <span className="eyebrow !text-slate-400">{event ? 'Goalie' : 'Change of goalie'}</span>
            {goalies.length > 0 && <Btn t="quiet" className="h-10 text-sm" onClick={() => setAll(a => !a)}>{all ? 'Goalies only' : 'Any player'}</Btn>}
          </div>
          <PlayerGrid players={players} marks={pick ? { [pick]: '✓' } : {}} onPick={pid => setPick(pid === pick ? undefined : pid)} disabled={p => !event && p.playerId === inNet} keys />
          {event && <Btn className="mt-3 h-12" aria-pressed={pick === null} t={pick === null ? 'primary' : 'plain'} onClick={() => setPick(null)}>Empty net</Btn>}
        </div>
      </div>
    </Sheet>
  );
}
