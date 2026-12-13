'use client';
// The end of the game: shootout, three stars, attendance, making it final, the signatures, reopening.
import { AlertTriangle, Check, CheckCircle2, Eraser, FileText, Lock, PenLine, RotateCcw, Trash2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { cx } from '@/lib/cx';
import { type Check as CheckItem, finalChecks, periodSummary } from '@/lib/scoring/checks';
import { shootoutTally, suggestFinalType } from '@/lib/scoring/reducer';
import { periodLabel } from '@/lib/scoring/time';
import type { FinalType, SignSide } from '@/lib/scoring/types';
import { useConsoleApi } from './context';
import { Btn, Field, inputCls, Segmented, TeamChip } from './parts';
import { ReportSection } from './report';

/** Warnings worth a look (and what is fine), as a short list. */
export function Checklist({ items }: { items: CheckItem[] }) {
  return (
    <ul className="space-y-1.5 text-sm">
      {items.map(c => (
        <li key={c.text} className={cx('flex items-start gap-2 rounded-xl px-3 py-2 ring-1 ring-inset', c.tone === 'warn' ? 'bg-amber-400/10 text-amber-100 ring-amber-400/25' : 'bg-emerald-400/10 text-emerald-100 ring-emerald-400/20')}>
          {c.tone === 'warn' ? <AlertTriangle className="mt-0.5 size-4 shrink-0" /> : <CheckCircle2 className="mt-0.5 size-4 shrink-0" />}
          <span>{c.text}</span>
        </li>
      ))}
    </ul>
  );
}

/** The officials: the crew the league assigned, and a change on the night (or the names, when none is assigned). */
export function OfficialsField() {
  const api = useConsoleApi();
  const g = api.sheet.game;
  const crew = api.base.crew;
  const [text, setText] = useState(g.officials ?? '');
  useEffect(() => setText(g.officials ?? ''), [g.officials]);
  const save = () => {
    const v = text.trim() || null;
    if (v !== (g.officials ?? null)) api.run({ type: 'meta', officials: v }, 'Officials', { quiet: true });
  };
  return (
    <div className="space-y-2">
      {crew.length > 0 && (
        <p className="text-sm text-slate-300">
          Assigned: {crew.map(c => `${c.name} (${c.role}${c.number ? ` #${c.number}` : ''})`).join(' · ')}
        </p>
      )}
      <Field label={crew.length ? 'A change tonight (who replaced whom)' : 'Officials (referees and linesmen)'}>
        <input className={inputCls} value={text} maxLength={200} disabled={api.readOnly} autoComplete="off"
          placeholder={crew.length ? 'e.g. Sam Lee refereed instead of Alex Roy' : 'e.g. Sam Lee (referee), Alex Roy, Kim Chan'}
          onChange={e => setText(e.target.value)} onBlur={save} onKeyDown={e => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }} />
      </Field>
    </div>
  );
}

/** Goals and shots by period, and penalties: the numbers to check against the arena's sheet. */
function Summary() {
  const api = useConsoleApi();
  const g = api.sheet.game;
  const sum = periodSummary(api.sheet, api.rules, [g.awayTeamId, g.homeTeamId]);
  const th = 'px-2 py-1.5 text-right font-semibold text-slate-400';
  const td = 'px-2 py-1.5 text-right tabular-nums';
  return (
    <div className="overflow-x-auto rounded-xl ring-1 ring-inset ring-white/10">
      <table className="w-full text-sm">
        <thead>
          <tr className="border-b border-white/10">
            <th className="px-2 py-1.5 text-left font-semibold text-slate-400">Goals (shots)</th>
            {sum.periods.map(p => <th key={p} className={th}>{periodLabel(p, api.rules.regulation)}</th>)}
            <th className={th}>Total</th>
            <th className={th}>Penalties</th>
          </tr>
        </thead>
        <tbody>
          {sum.rows.map(r => (
            <tr key={r.teamId} className="border-b border-white/5 last:border-0">
              <td className="px-2 py-1.5"><TeamChip team={api.team(r.teamId)} /></td>
              {sum.periods.map((p, i) => <td key={p} className={td}>{r.goals[i]} <span className="text-slate-400">({r.shots[i]})</span></td>)}
              <td className={cx(td, 'font-bold')}>{r.totalGoals} <span className="font-normal text-slate-400">({r.totalShots})</span></td>
              <td className={td}>{r.penalties} · {r.pim} min</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function PlayerSelect({ value, onChange, label, teamIds }: { value: number | null; onChange: (v: number | null) => void; label: string; teamIds: number[] }) {
  const api = useConsoleApi();
  return (
    <Field label={label}>
      <select className={cx(inputCls, 'appearance-auto')} value={value ?? ''} disabled={api.readOnly} onChange={e => onChange(e.target.value ? Number(e.target.value) : null)}>
        <option value="">—</option>
        {teamIds.map(tid => (
          <optgroup key={tid} label={`${api.team(tid).city} ${api.team(tid).name}`}>
            {api.dressed(tid).map(p => <option key={p.playerId} value={p.playerId}>{p.number ? `#${p.number} ` : ''}{api.names.long(p.playerId).replace(/^#\S+ /, '')}</option>)}
          </optgroup>
        ))}
      </select>
    </Field>
  );
}

function Shootout() {
  const api = useConsoleApi();
  const g = api.sheet.game;
  const tally = shootoutTally(api.sheet);
  const [shooter, setShooter] = useState<Record<number, number | null>>({});
  const order = [g.awayTeamId, g.homeTeamId];
  const attempt = (teamId: number, scored: boolean) => {
    const opp = api.other(teamId);
    const goalie = api.sheet.events.filter(e => e.type === 'goalie' && e.teamId === opp && e.playerId).at(-1)?.playerId ?? null;
    api.run({ type: 'shootout.add', teamId, shooterId: shooter[teamId] ?? null, goalieId: goalie, scored },
      `${api.team(teamId).abbr} shootout ${scored ? 'goal' : 'miss'}`, { undo: true });
    setShooter(s => ({ ...s, [teamId]: null }));
  };
  return (
    <section className="rounded-2xl bg-white/[0.04] p-4 ring-1 ring-inset ring-white/10">
      <h3 className="font-display text-xl font-bold uppercase">Shootout</h3>
      <div className="mt-3 grid gap-4 md:grid-cols-2">
        {order.map(tid => {
          const list = api.sheet.shootout.filter(x => x.teamId === tid).sort((a, b) => a.round - b.round);
          return (
            <div key={tid} className="space-y-2">
              <div className="flex items-center gap-2">
                <TeamChip team={api.team(tid)} />
                <span className="score text-3xl">{list.filter(x => x.scored).length}</span>
                <span className="text-sm text-slate-400">of {list.length}</span>
              </div>
              <ol className="flex flex-wrap gap-1.5">
                {list.map(x => (
                  <li key={x.id}>
                    <button type="button" disabled={api.readOnly} onClick={() => api.run({ type: 'shootout.delete', attemptId: x.id }, 'Shootout attempt removed')}
                      title={`Round ${x.round}${x.shooterId ? ` · ${api.names.short(x.shooterId)}` : ''} · tap to remove`}
                      className={cx('flex h-11 min-w-11 items-center gap-1 rounded-lg px-2 text-sm font-bold ring-1 ring-inset', x.scored ? 'bg-emerald-400 text-slate-950 ring-emerald-300' : 'bg-white/5 text-slate-300 ring-white/15')}>
                      {x.scored ? <Check className="size-4" /> : '✕'}{x.shooterId ? api.names.number(x.shooterId) : ''}
                    </button>
                  </li>
                ))}
              </ol>
              {!api.readOnly && !tally.winner && (
                <div className="flex flex-wrap items-end gap-2">
                  <select aria-label={`${api.team(tid).abbr} shooter`} className={cx(inputCls, 'h-12 w-40')} value={shooter[tid] ?? ''} onChange={e => setShooter(s => ({ ...s, [tid]: e.target.value ? Number(e.target.value) : null }))}>
                    <option value="">Shooter…</option>
                    {api.dressed(tid, { skatersOnly: true }).map(p => <option key={p.playerId} value={p.playerId}>#{p.number} {p.name}</option>)}
                  </select>
                  <Btn t="goal" className="h-12" onClick={() => attempt(tid, true)}>Scored</Btn>
                  <Btn className="h-12" onClick={() => attempt(tid, false)}>Missed</Btn>
                </div>
              )}
            </div>
          );
        })}
      </div>
      <p className="mt-3 text-sm text-slate-300" role="status">
        {tally.winner ? <>Shootout won by <b>{api.team(tally.winner).abbr}</b>.</> : 'Best of three, then sudden death. Tap an attempt to remove it.'}
      </p>
    </section>
  );
}

/** A signature drawn with a finger: kept as SVG path data. */
function SignaturePad({ value, onChange }: { value: string; onChange: (path: string) => void }) {
  const ref = useRef<SVGSVGElement>(null);
  const drawing = useRef(false);
  const current = useRef(value);
  const [path, setPath] = useState(value);
  useEffect(() => {
    current.current = value;
    setPath(value);
  }, [value]);
  const draw = (next: string) => {
    current.current = next;
    setPath(next);
  };
  const point = (e: React.PointerEvent) => {
    const r = ref.current!.getBoundingClientRect();
    const x = Math.max(0, Math.min(600, ((e.clientX - r.left) / r.width) * 600));
    const y = Math.max(0, Math.min(200, ((e.clientY - r.top) / r.height) * 200));
    return `${x.toFixed(1)} ${y.toFixed(1)}`;
  };
  const end = () => {
    if (!drawing.current) return;
    drawing.current = false;
    onChange(current.current);
  };
  return (
    <div className="space-y-2">
      <svg ref={ref} viewBox="0 0 600 200" role="img" aria-label="Signature: draw with a finger"
        className="h-36 w-full touch-none rounded-xl bg-white ring-1 ring-inset ring-white/20"
        onPointerDown={e => {
          (e.currentTarget as Element).setPointerCapture?.(e.pointerId);
          drawing.current = true;
          draw(`${current.current}${current.current ? ' ' : ''}M ${point(e)}`);
        }}
        onPointerMove={e => { if (drawing.current && current.current.length < 19_000) draw(`${current.current} L ${point(e)}`); }}
        onPointerUp={end}
        onPointerCancel={end}>
        <line x1="20" y1="165" x2="580" y2="165" stroke="#cbd5e1" strokeWidth="2" />
        <path d={path} fill="none" stroke="#0f172a" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
      <Btn t="quiet" className="h-10 text-sm" onClick={() => { draw(''); onChange(''); }}><Eraser className="size-4" /> Clear</Btn>
    </div>
  );
}

const SIDE_LABEL: Record<SignSide, string> = { away: 'Visiting team', home: 'Home team', referee: 'Referee' };

function Signoff({ side }: { side: SignSide }) {
  const api = useConsoleApi();
  const signed = api.sheet.signoffs.find(s => s.side === side);
  const ref = api.base.crew.find(c => c.role === 'referee');
  const [name, setName] = useState(side === 'referee' ? ref?.name ?? '' : '');
  const [title, setTitle] = useState(side === 'referee' ? 'Referee' : 'Head coach');
  const [sig, setSig] = useState('');
  const teamId = side === 'home' ? api.sheet.game.homeTeamId : side === 'away' ? api.sheet.game.awayTeamId : null;
  const official = api.sheet.game.officialAt != null && !api.base.perms.office;
  // a team manager signs for their own team only
  const canSign = !official && (!api.readOnly || (api.base.perms.mode === 'signoff' && teamId != null && api.base.perms.roster[teamId] === true));
  return (
    <section className="rounded-2xl bg-white/[0.04] p-4 ring-1 ring-inset ring-white/10">
      <h4 className="flex items-center gap-2 font-semibold">
        {teamId ? <TeamChip team={api.team(teamId)} /> : null} {SIDE_LABEL[side]}
      </h4>
      {signed ? (
        <div className="mt-3 space-y-2">
          {signed.signature ? (
            <svg viewBox="0 0 600 200" className="h-20 w-full rounded-lg bg-white" aria-label={`Signature of ${signed.name}`}><path d={signed.signature} fill="none" stroke="#0f172a" strokeWidth="3" strokeLinecap="round" /></svg>
          ) : null}
          <p><b>{signed.name}</b>{signed.title ? `, ${signed.title}` : ''}</p>
          <p className="text-sm text-slate-400">Signed {new Date(signed.signedAt).toLocaleString()}</p>
          {canSign && <Btn t="quiet" className="h-10 text-sm" onClick={() => api.run({ type: 'signoff.remove', side }, 'Signature removed')}><Trash2 className="size-4" /> Remove</Btn>}
        </div>
      ) : canSign ? (
        <div className="mt-3 space-y-3">
          <div className="grid gap-2 sm:grid-cols-2">
            <Field label="Name"><input className={inputCls} value={name} onChange={e => setName(e.target.value)} /></Field>
            <Field label="Title"><input className={inputCls} value={title} onChange={e => setTitle(e.target.value)} /></Field>
          </div>
          <SignaturePad value={sig} onChange={setSig} />
          <Btn t="primary" className="h-12 w-full" disabled={!name.trim()}
            onClick={() => api.run({ type: 'signoff', side, name: name.trim(), title: title.trim() || null, signature: sig || null }, `${SIDE_LABEL[side]} signed`)}>
            <PenLine className="size-5" /> Sign the game sheet
          </Btn>
        </div>
      ) : <p className="mt-3 text-sm text-slate-400">Not signed yet.</p>}
    </section>
  );
}

export function FinalPanel() {
  const api = useConsoleApi();
  const g = api.sheet.game;
  const isFinal = g.status === 'final';
  const tied = g.homeScore === g.awayScore;
  const suggested = suggestFinalType(api.sheet, api.rules);
  const [type, setType] = useState<FinalType>(g.finalType ?? suggested);
  const [confirm, setConfirm] = useState(false);
  const [attendance, setAttendance] = useState(g.attendance?.toString() ?? '');
  const [notes, setNotes] = useState(g.notes ?? '');
  useEffect(() => setType(g.finalType ?? suggested), [g.finalType, suggested]);
  useEffect(() => setAttendance(g.attendance?.toString() ?? ''), [g.attendance]);
  useEffect(() => setNotes(g.notes ?? ''), [g.notes]);
  const tally = shootoutTally(api.sheet);
  const showShootout = api.rules.shootout && g.period > api.rules.regulation && (tied || api.sheet.shootout.length > 0) && g.status === 'live';
  const both = [g.awayTeamId, g.homeTeamId];
  const star = (k: 'star1Id' | 'star2Id' | 'star3Id', v: number | null) => api.run({ type: 'meta', [k]: v }, 'Three stars', { quiet: true });
  const makeFinal = () => {
    if (!confirm) return setConfirm(true);
    setConfirm(false);
    api.run({ type: 'game.final', finalType: type, soWinnerTeamId: type === 'SO' ? tally.winner : null }, 'Game final');
  };

  return (
    <div className="space-y-4">
      {isFinal ? (
        <section className="flex flex-wrap items-center gap-4 rounded-2xl bg-emerald-400/10 p-4 ring-1 ring-inset ring-emerald-400/30">
          <Lock className="size-8 text-emerald-300" />
          <div className="min-w-0 flex-1">
            <p className="font-display text-2xl font-bold uppercase">Final{g.finalType === 'OT' ? ' (OT)' : g.finalType === 'SO' ? ' (SO)' : ''}: {api.team(g.awayTeamId).abbr} {g.awayScore} – {api.team(g.homeTeamId).abbr} {g.homeScore}</p>
            <p className="text-sm text-slate-300">
              {g.officialAt
                ? `Signed by the referee: the result is official.${api.base.perms.office ? '' : ' Only the league office can change it now.'}`
                : 'Collect the signatures below. Changes need the game reopened.'}
            </p>
          </div>
          {api.base.perms.reopen && !api.readOnly && (
            <Btn className="h-12" onClick={() => window.confirm('Reopen this game? Its signatures are removed and the result stops counting until it is final again.') && api.run({ type: 'game.reopen' }, 'Game reopened')}>
              <RotateCcw className="size-5" /> Reopen
            </Btn>
          )}
          <a href={`/score/${g.id}/sheet`} target="_blank" rel="noreferrer" className="inline-flex h-12 items-center gap-2 rounded-xl bg-white/10 px-4 font-semibold ring-1 ring-inset ring-white/15 hover:bg-white/15">
            <FileText className="size-5" /> Game sheet
          </a>
        </section>
      ) : null}

      {showShootout && <Shootout />}

      {!isFinal && !api.readOnly && (
        <section className="rounded-2xl bg-white/[0.04] p-4 ring-1 ring-inset ring-white/10">
          <h3 className="font-display text-xl font-bold uppercase">Make the game final</h3>
          <p className="mt-1 text-sm text-slate-400">
            {api.team(g.awayTeamId).abbr} {g.awayScore} – {api.team(g.homeTeamId).abbr} {g.homeScore}. Suggested: {suggested === 'REG' ? 'regulation' : suggested === 'OT' ? 'overtime' : 'shootout'}.
          </p>
          <div className="mt-3 grid gap-3 lg:grid-cols-2">
            <Checklist items={finalChecks(api.sheet, api.rules, [api.team(g.awayTeamId), api.team(g.homeTeamId)])} />
            <Summary />
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-3">
            <Segmented label="How it ended" size="lg" value={type} onChange={v => { setType(v); setConfirm(false); }}
              options={[{ value: 'REG', label: 'Regulation' }, { value: 'OT', label: 'Overtime' }, ...(api.rules.shootout ? [{ value: 'SO' as FinalType, label: 'Shootout' }] : [])]} />
            <Btn t={confirm ? 'stop' : 'go'} className="h-14 px-8 text-lg" onClick={makeFinal} onBlur={() => setConfirm(false)}>
              <Lock className="size-5" /> {confirm ? 'Tap again to confirm' : 'Make final'}
            </Btn>
          </div>
          {type === 'SO' && !tally.winner && <p className="mt-2 text-sm text-amber-200">Record the shootout attempts first: the winner comes from them.</p>}
        </section>
      )}

      <section className="rounded-2xl bg-white/[0.04] p-4 ring-1 ring-inset ring-white/10">
        <h3 className="font-display text-xl font-bold uppercase">Three stars, attendance, notes</h3>
        <div className="mt-3 grid gap-3 md:grid-cols-3">
          <PlayerSelect label="1st star" value={g.star1Id} onChange={v => star('star1Id', v)} teamIds={both} />
          <PlayerSelect label="2nd star" value={g.star2Id} onChange={v => star('star2Id', v)} teamIds={both} />
          <PlayerSelect label="3rd star" value={g.star3Id} onChange={v => star('star3Id', v)} teamIds={both} />
        </div>
        <div className="mt-3 grid gap-3 md:grid-cols-[12rem_1fr]">
          <Field label="Attendance">
            <input className={inputCls} inputMode="numeric" value={attendance} disabled={api.readOnly} onChange={e => setAttendance(e.target.value.replace(/\D/g, ''))}
              onBlur={() => { const v = attendance ? Number(attendance) : null; if (v !== g.attendance) api.run({ type: 'meta', attendance: v }, 'Attendance', { quiet: true }); }} />
          </Field>
          <Field label="Notes for the league (injuries, incidents, ice conditions)">
            <textarea className={cx(inputCls, 'h-24 py-2')} value={notes} maxLength={5000} disabled={api.readOnly} onChange={e => setNotes(e.target.value)}
              onBlur={() => { if ((notes || null) !== g.notes) api.run({ type: 'meta', notes: notes || null }, 'Notes', { quiet: true }); }} />
          </Field>
        </div>
      </section>

      <section className="rounded-2xl bg-white/[0.04] p-4 ring-1 ring-inset ring-white/10">
        <h3 className="mb-2 font-display text-xl font-bold uppercase">Officials</h3>
        <OfficialsField />
      </section>

      <ReportSection />

      {isFinal && (
        <section className="space-y-3">
          <h3 className="px-1 font-display text-xl font-bold uppercase">Signatures</h3>
          <div className="grid gap-3 lg:grid-cols-3">
            <Signoff side="away" />
            <Signoff side="home" />
            <Signoff side="referee" />
          </div>
        </section>
      )}
    </div>
  );
}
