'use client';
// Incident reports from the console: the referee or a linesman writes what happened (a match
// penalty, abuse of officials, an injury on a hit...) on the scorekeeper's tablet, for the league's
// discipline review. A report waits in the device's queue like any change, so it can be written
// with no connection; the league's admins get an email once it reaches the server.
import { Clock3, FileWarning, Send } from 'lucide-react';
import { useState } from 'react';
import { cx } from '@/lib/cx';
import { REPORT_KINDS } from '@/lib/people/suspensions';
import { mmss, periodLabel } from '@/lib/scoring/time';
import { useConsoleApi } from './context';
import { Btn, Field, inputCls, Segmented, Sheet } from './parts';

export interface ReportDraft {
  kind: string;
  teamId: number | null;
  /** player:ID, staff:ID, other, or '' (the team, or nobody in particular) */
  person: string;
  personName: string;
  eventId: number | null;
  body: string;
  /** an official's id, or 'other' */
  writer: string;
  reporter: string;
}

export const emptyDraft = (): ReportDraft => ({ kind: '', teamId: null, person: '', personName: '', eventId: null, body: '', writer: '', reporter: '' });

const selectCls = cx(inputCls, 'appearance-auto');

export function ReportForm({ draft, setDraft, onClose }: { draft: ReportDraft; setDraft: (d: ReportDraft) => void; onClose: () => void }) {
  const api = useConsoleApi();
  const { sheet, base } = api;
  const g = sheet.game;
  const [error, setError] = useState<string | null>(null);
  const set = (patch: Partial<ReportDraft>) => {
    setDraft({ ...draft, ...patch });
    setError(null);
  };
  const both = [g.awayTeamId, g.homeTeamId];
  const teams = draft.teamId ? [draft.teamId] : both;
  const penalties = sheet.events.filter(e => e.type === 'penalty' && (!draft.teamId || e.teamId === draft.teamId));
  const players = teams.flatMap(tid => api.dressed(tid).map(p => ({ ...p, teamId: tid })));
  // players on the roster who didn't dress (a player in the stands, a scratched player)
  const extra = base.roster.filter(r => teams.includes(r.teamId) && !players.some(p => p.playerId === r.playerId) && r.status !== 'released' && r.status !== 'traded');
  const people = base.staff.filter(m => teams.includes(m.teamId));

  const pickPenalty = (id: number | null) => {
    const e = id ? sheet.events.find(x => x.id === id) : null;
    if (!e) return set({ eventId: null });
    set({ eventId: e.id, teamId: e.teamId, person: e.playerId ? `player:${e.playerId}` : draft.person, kind: draft.kind || (/match/i.test(e.infraction || '') ? 'Match penalty' : /misconduct/i.test(e.infraction || '') ? 'Game misconduct' : '') });
  };

  const send = () => {
    if (!draft.kind) return setError('Choose what happened.');
    if (draft.body.trim().length < 10) return setError('Write what happened, in a sentence or two.');
    const writer = draft.writer && draft.writer !== 'other' ? Number(draft.writer) : null;
    const reporter = writer ? null : draft.reporter.trim();
    if (!writer && (reporter?.length ?? 0) < 2) return setError('Say who wrote the report.');
    const [type, raw] = draft.person.split(':');
    const id = Number(raw) || null;
    const ok = api.run({
      type: 'report.file', kind: draft.kind, body: draft.body.trim(), teamId: draft.teamId,
      playerId: type === 'player' ? id : null, staffId: type === 'staff' ? id : null,
      personName: draft.person === 'other' ? draft.personName.trim() || null : null,
      eventId: draft.eventId, officialId: writer, reporter,
    }, 'Incident report sent to the league office');
    if (ok) {
      setDraft(emptyDraft());
      onClose();
    }
  };

  return (
    <Sheet title={<span className="flex items-center gap-2"><FileWarning className="size-5 text-amber-300" /> Incident report</span>} onClose={onClose}
      footer={(
        <>
          <span className="mr-auto hidden text-sm text-slate-400 md:block">Only the league office reads it.</span>
          <Btn className="h-12" onClick={onClose}>Close</Btn>
          <Btn t="primary" className="h-12 px-6" onClick={send}><Send className="size-5" /> Send report</Btn>
        </>
      )}>
      <div className="space-y-4">
        <p className="text-sm text-slate-300">For the referee or a linesman: tell the league what happened. Close this to keep the draft while you finish the game sheet.</p>
        <div className="grid gap-3 md:grid-cols-2">
          <Field label="What happened">
            <select className={selectCls} value={draft.kind} onChange={e => set({ kind: e.target.value })} data-autofocus>
              <option value="">Choose…</option>
              {REPORT_KINDS.map(k => <option key={k}>{k}</option>)}
            </select>
          </Field>
          <Field label="Written by">
            <select className={selectCls} value={draft.writer} onChange={e => set({ writer: e.target.value })}>
              <option value="">Choose…</option>
              {base.crew.map(c => <option key={c.officialId} value={c.officialId}>{c.name} ({c.role})</option>)}
              <option value="other">{base.crew.length ? 'Someone else' : 'Type the name'}</option>
            </select>
          </Field>
        </div>
        {(draft.writer === 'other' || (!base.crew.length && draft.writer === '')) && (
          <Field label="Official’s name">
            <input className={inputCls} value={draft.reporter} maxLength={120} autoComplete="off" onChange={e => set({ reporter: e.target.value, writer: 'other' })} />
          </Field>
        )}
        <div className="space-y-2">
          <p className="text-sm font-semibold text-slate-200">About</p>
          <Segmented label="Team" value={draft.teamId ?? 0} onChange={v => set({ teamId: v || null, person: '', eventId: null })}
            options={[{ value: 0, label: 'Either team' }, ...both.map(tid => ({ value: tid, label: api.team(tid).abbr }))]} />
          <div className="grid gap-3 md:grid-cols-2">
            <Field label="Who">
              <select className={selectCls} value={draft.person} onChange={e => set({ person: e.target.value })}>
                <option value="">{draft.teamId ? 'The team' : 'Nobody in particular'}</option>
                {teams.map(tid => (
                  <optgroup key={tid} label={`${api.team(tid).city} ${api.team(tid).name}`}>
                    {players.filter(p => p.teamId === tid).map(p => <option key={p.playerId} value={`player:${p.playerId}`}>{p.number ? `#${p.number} ` : ''}{api.names.long(p.playerId).replace(/^#\S+ /, '')}</option>)}
                    {extra.filter(r => r.teamId === tid).map(r => <option key={r.playerId} value={`player:${r.playerId}`}>{r.firstName} {r.lastName} (not dressed)</option>)}
                    {people.filter(m => m.teamId === tid).map(m => <option key={`s${m.id}`} value={`staff:${m.id}`}>{m.name}{m.role ? ` (${m.role})` : ''}</option>)}
                  </optgroup>
                ))}
                <option value="other">Someone else (a fan, an official…)</option>
              </select>
            </Field>
            <Field label="The penalty (if any)">
              <select className={selectCls} value={draft.eventId ?? ''} onChange={e => pickPenalty(e.target.value ? Number(e.target.value) : null)}>
                <option value="">None</option>
                {penalties.map(e => (
                  <option key={e.id} value={e.id}>
                    {periodLabel(e.period, api.rules.regulation)} {mmss(e.elapsed)} · {api.team(e.teamId).abbr} {e.playerId ? api.names.short(e.playerId) : 'bench'} · {e.infraction}
                  </option>
                ))}
              </select>
            </Field>
          </div>
          {draft.person === 'other' && (
            <Field label="Their name">
              <input className={inputCls} value={draft.personName} maxLength={80} autoComplete="off" onChange={e => set({ personName: e.target.value })} />
            </Field>
          )}
        </div>
        <Field label="What happened, in the official’s words">
          <textarea className={cx(inputCls, 'h-40 py-2')} value={draft.body} maxLength={5000} onChange={e => set({ body: e.target.value })} />
        </Field>
        {error && <p role="alert" className="rounded-xl bg-red-500/15 px-3 py-2 text-sm text-red-200 ring-1 ring-inset ring-red-400/30">{error}</p>}
      </div>
    </Sheet>
  );
}

/** The end-of-game section: the reports sent about this game (never what they say) and a button to write one. */
export function ReportSection() {
  const api = useConsoleApi();
  const { base, snap } = api;
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<ReportDraft>(emptyDraft);
  const waiting = snap.queue.filter(q => q.command.type === 'report.file');
  const lock = base.reportLock;
  if (lock && !base.reports.length && !waiting.length) return null;
  const started = draft.body.trim() || draft.kind;
  return (
    <section className="rounded-2xl bg-white/[0.04] p-4 ring-1 ring-inset ring-white/10">
      <div className="flex flex-wrap items-center gap-3">
        <h3 className="mr-auto font-display text-xl font-bold uppercase">Incident reports</h3>
        {!lock && (
          <Btn className="h-12" onClick={() => setOpen(true)}>
            <FileWarning className="size-5 text-amber-300" /> {started ? 'Finish the report' : 'Write a report'}
          </Btn>
        )}
      </div>
      <p className="mt-1 text-sm text-slate-400">{lock ?? 'For the referee or a linesman: a report goes to the league office for review, never on the game sheet.'}</p>
      {(base.reports.length > 0 || waiting.length > 0) && (
        <ul className="mt-3 space-y-1.5 text-sm">
          {base.reports.map(r => (
            <li key={r.id} className="flex flex-wrap gap-x-2 rounded-xl bg-white/5 px-3 py-2">
              <b>{r.kind}</b><span className="text-slate-300">about {r.about}</span>
              <span className="ml-auto text-slate-400">by {r.reporter} · {new Date(r.at).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}</span>
            </li>
          ))}
          {waiting.map(q => q.command.type === 'report.file' && (
            <li key={q.requestId} className="flex flex-wrap items-center gap-x-2 rounded-xl bg-amber-400/10 px-3 py-2 text-amber-100">
              <Clock3 className="size-4" /> <b>{q.command.kind}</b> waiting to send
            </li>
          ))}
        </ul>
      )}
      {open && <ReportForm draft={draft} setDraft={setDraft} onClose={() => setOpen(false)} />}
    </section>
  );
}
