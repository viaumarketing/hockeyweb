'use client';
// A team's lineup for a game: who dresses (from the season roster), the number each wears, the
// starting goalie and the C and A. The league's roster limits are checked as players are picked;
// the server checks everything again when the lineup is sent.
import { AlertTriangle, Send } from 'lucide-react';
import { useActionState, useMemo, useState } from 'react';
import { Badge } from '@/components/ui/Badge';
import { Card, CardBody, CardHeader } from '@/components/ui/Card';
import { Notice } from '@/components/ui/Notice';
import { SubmitButton } from '@/components/ui/SubmitButton';
import { cx } from '@/lib/cx';
import type { FormState } from '@/lib/forms';
import { limitText } from '@/lib/scoring/limits';
import { checkLineup, type LineupDraft, NOTE_MAX } from '@/lib/scoring/submissions';
import type { SheetLineupRules } from '@/lib/scoring/types';

export interface LineupFormPlayer {
  playerId: number;
  firstName: string;
  lastName: string;
  position: string;
  number: string | null;
  status: string;
  suspended: boolean;
  birthdate: string | null;
  isImport: boolean;
  letter: 'C' | 'A' | null;
  apText: string | null;
}

const STATUS: Record<string, string> = { ap: 'AP', injured: 'Injured', suspended: 'Suspended', inactive: 'Inactive' };
const POSITION: Record<string, string> = { C: 'Centre', LW: 'Left wing', RW: 'Right wing', F: 'Forward', D: 'Defence', G: 'Goalie' };
const numOrder = (n: string | null) => {
  const v = Number.parseInt(n || '', 10);
  return Number.isFinite(v) ? v : 1000;
};

type Row = { number: string; letter: '' | 'C' | 'A' };

export function LineupForm({ action, players, limits, start, locked, sendLabel }: {
  action: (prev: FormState, fd: FormData) => Promise<FormState>;
  players: LineupFormPlayer[];
  limits: SheetLineupRules;
  start: LineupDraft;
  /** why it can't be sent now (null: it can) */
  locked: string | null;
  sendLabel: string;
}) {
  const [state, formAction] = useActionState(action, {} as FormState);
  const [rows, setRows] = useState<Record<number, Row>>(() => Object.fromEntries(
    start.players.map(p => [p.playerId, { number: p.number ?? '', letter: p.letter ?? '' }]),
  ));
  const [starterId, setStarterId] = useState<number | null>(start.starterId);
  const [note, setNote] = useState(start.note ?? '');
  const ro = locked != null;

  const sorted = useMemo(() => [...players].sort((a, b) => Number(a.position === 'G') - Number(b.position === 'G')
    || numOrder(a.number) - numOrder(b.number) || a.lastName.localeCompare(b.lastName)), [players]);
  const draft: LineupDraft = {
    players: sorted.filter(p => rows[p.playerId]).map(p => ({
      playerId: p.playerId, number: rows[p.playerId].number.trim() || null, letter: rows[p.playerId].letter || null,
    })),
    starterId: starterId && rows[starterId] ? starterId : null,
    note: note.trim() || null,
  };
  const check = checkLineup(draft, players, limits);
  // the limits show in their own box: the other errors next to the button
  const limitErrors = new Set(check.problems.map(p => `${limitText(p)}: this lineup has ${p.count}.`));
  const errors = check.errors.filter(e => !limitErrors.has(e));
  const blocked = check.errors.length > 0;
  const goalies = sorted.filter(p => p.position === 'G' && rows[p.playerId]);
  const skaters = draft.players.length - goalies.length;

  const toggle = (p: LineupFormPlayer, on: boolean) => {
    setRows(cur => {
      const next = { ...cur };
      if (on) next[p.playerId] = { number: p.number ?? '', letter: p.position === 'G' ? '' : p.letter ?? '' };
      else delete next[p.playerId];
      return next;
    });
    // the only goalie dressed starts; a goalie taken out no longer does
    if (p.position === 'G') {
      if (on && !goalies.length) setStarterId(p.playerId);
      if (!on && starterId === p.playerId) setStarterId(goalies.find(g => g.playerId !== p.playerId)?.playerId ?? null);
    }
  };
  const set = (pid: number, patch: Partial<Row>) => setRows(cur => (cur[pid] ? { ...cur, [pid]: { ...cur[pid], ...patch } } : cur));

  return (
    <form action={formAction} className="space-y-6" noValidate>
      <input type="hidden" name="lineup" value={JSON.stringify(draft)} />
      <Card>
        <CardHeader title="Who dresses" subtitle={`${skaters} ${skaters === 1 ? 'skater' : 'skaters'} and ${goalies.length} ${goalies.length === 1 ? 'goalie' : 'goalies'} picked.`} />
        <CardBody className="p-0">
          {sorted.length ? (
            <ul className="divide-y divide-slate-100">
              {sorted.map(p => {
                const on = !!rows[p.playerId];
                const name = `${p.firstName} ${p.lastName}`;
                const flags = check.problems.filter(x => (x.kind === 'overage' || x.kind === 'imports') && x.playerIds.includes(p.playerId));
                return (
                  <li key={p.playerId} className={cx('flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3 sm:px-5', !on && 'bg-slate-50/60')}>
                    <label className="flex min-w-0 flex-1 basis-56 cursor-pointer items-center gap-3">
                      <input type="checkbox" className="size-5 shrink-0 rounded border-slate-300 accent-[var(--brand)] disabled:cursor-not-allowed"
                        checked={on} disabled={ro || (!on && p.suspended)} onChange={e => toggle(p, e.target.checked)} />
                      <span className="min-w-0">
                        <span className="block truncate font-medium text-slate-900">{name}</span>
                        <span className="flex flex-wrap items-center gap-1.5 text-xs text-slate-500">
                          {POSITION[p.position] ?? p.position}
                          {STATUS[p.status] && <Badge tone={p.status === 'ap' ? 'purple' : 'neutral'}>{STATUS[p.status]}</Badge>}
                          {p.apText && <span>{p.apText}</span>}
                          {p.suspended && <Badge tone="red">Serving a suspension in this game</Badge>}
                          {p.isImport && <Badge tone="blue">Import</Badge>}
                          {flags.map(x => <Badge key={x.kind} tone="amber">{x.kind === 'overage' ? 'Overage' : 'Import limit'}</Badge>)}
                        </span>
                      </span>
                    </label>
                    <label className="flex items-center gap-2 text-sm text-slate-600">
                      <span>Number</span>
                      <input aria-label={`Number for ${name}`} inputMode="numeric" maxLength={3} disabled={ro || !on}
                        value={on ? rows[p.playerId].number : p.number ?? ''} onChange={e => set(p.playerId, { number: e.target.value })}
                        className="h-10 w-16 rounded-lg border border-slate-300 bg-white px-2 text-center text-sm tabular-nums focus:border-brand focus:outline-none focus:ring-2 focus:ring-brand/20 disabled:bg-slate-50 disabled:text-slate-400" />
                    </label>
                    {p.position === 'G' ? (
                      <label className={cx('flex h-10 w-28 items-center gap-2 text-sm', on ? 'text-slate-700' : 'text-slate-400')}>
                        <input type="radio" name="starter-pick" className="size-4 accent-[var(--brand)]" disabled={ro || !on}
                          checked={on && starterId === p.playerId} onChange={() => setStarterId(p.playerId)} />
                        Starts
                      </label>
                    ) : (
                      <label className="flex items-center gap-2 text-sm text-slate-600">
                        <span className="sr-only">Letter for {name}</span>
                        <select value={on ? rows[p.playerId].letter : ''} disabled={ro || !on} onChange={e => set(p.playerId, { letter: e.target.value as Row['letter'] })}
                          className="h-10 w-28 rounded-lg border border-slate-300 bg-white px-2 text-sm focus:border-brand focus:outline-none focus:ring-2 focus:ring-brand/20 disabled:bg-slate-50 disabled:text-slate-400">
                          <option value="">No letter</option>
                          <option value="C">C</option>
                          <option value="A">A</option>
                        </select>
                      </label>
                    )}
                  </li>
                );
              })}
            </ul>
          ) : (
            <p className="px-5 py-8 text-center text-sm text-slate-500">Nobody is on the team’s roster this season. The league office adds players under Teams.</p>
          )}
        </CardBody>
      </Card>

      {check.problems.length > 0 && (
        <Notice tone={limits.limits.enforce === 'block' ? 'danger' : 'warning'} title={limits.limits.enforce === 'block' ? 'Over the league’s limits: take players out to send it' : 'Over the league’s limits'}>
          <ul className="list-disc pl-4">
            {check.problems.map(p => <li key={p.kind}>{limitText(p)}: this lineup has {p.count}.</li>)}
          </ul>
        </Notice>
      )}

      <Card>
        <CardHeader title="Note for the scorekeeper" subtitle="Optional: a late change, a player on a tryout…" />
        <CardBody>
          <label className="sr-only" htmlFor="lineup-note">Note for the scorekeeper</label>
          <textarea id="lineup-note" value={note} onChange={e => setNote(e.target.value)} maxLength={NOTE_MAX} disabled={ro} rows={3}
            className="block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 shadow-sm focus:border-brand focus:outline-none focus:ring-2 focus:ring-brand/20 disabled:bg-slate-50" />
        </CardBody>
      </Card>

      {state.error && <Notice tone="danger">{state.error}</Notice>}
      {!ro && (
        <div className="flex flex-wrap items-center justify-end gap-3">
          {errors.length > 0 && (
            <ul className="mr-auto space-y-1 text-sm text-red-700" aria-live="polite">
              {errors.map(e => <li key={e} className="flex items-start gap-1.5"><AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden /> {e}</li>)}
            </ul>
          )}
          <SubmitButton pendingText="Sending…" icon={<Send className="size-4" aria-hidden />} disabled={blocked}>{sendLabel}</SubmitButton>
        </div>
      )}
    </form>
  );
}
