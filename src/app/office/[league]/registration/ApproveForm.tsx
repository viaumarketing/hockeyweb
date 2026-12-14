'use client';
// Approving a registration, and putting the player on a team: the league's player they already are
// (same name, a birthdate that agrees) or a new one. When the team's roster would go over the
// league's limits, the office sees why and ticks "Approve anyway" (unless the league blocks it).
import { useState } from 'react';
import { AlertTriangle, Check } from 'lucide-react';
import { FormFooter, keyOf, StateForm, useFormAnswer } from '@/components/people/form';
import { Field, Select } from '@/components/ui/Field';
import { SubmitButton } from '@/components/ui/SubmitButton';
import type { FormState } from '@/lib/forms';

export interface ApproveCandidate {
  id: number;
  /** "Alex Example, born 2011-04-23 · Kingston Frontenacs this season" */
  label: string;
}

function Confirm() {
  const s = useFormAnswer();
  const list = (s.data as { confirm?: string[] } | undefined)?.confirm;
  if (!list?.length) return null;
  return (
    <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
      <p className="flex items-center gap-2 font-semibold"><AlertTriangle className="size-4" aria-hidden /> Check before approving</p>
      <ul className="mt-1.5 list-disc space-y-0.5 pl-6">{list.map(w => <li key={w}>{w}</li>)}</ul>
      <label className="mt-2.5 flex items-center gap-2 font-medium">
        <input type="checkbox" name="force" value="1" className="size-4 accent-[var(--brand)]" /> Approve anyway
      </label>
    </div>
  );
}

function Fields({ teams, defaultTeamId, candidates, match, approved }: {
  teams: { id: number; label: string }[];
  defaultTeamId: number | null;
  candidates: ApproveCandidate[];
  match: number | null;
  approved: boolean;
}) {
  const s = useFormAnswer();
  const typed = s.values && !s.ok ? s.values : null;
  const initialTeam = typed ? typed.teamId ?? '' : defaultTeamId ? String(defaultTeamId) : '';
  const picked = typed?.player ?? (match ? String(match) : 'new');
  // the fields start again from what was sent when the action answers (React resets the form after it)
  const [teamId, setTeamId] = useState(initialTeam);
  const [seen, setSeen] = useState(s);
  if (seen !== s) {
    setSeen(s);
    setTeamId(initialTeam);
  }
  const k = keyOf(JSON.stringify(s.values ?? {}) + String(s.ok));
  return (
    <>
      <Field label={approved ? 'Team' : 'Put on a team'} htmlFor="ap-team" error={s.fieldErrors?.teamId}
        hint={approved ? 'The player goes on this team’s roster for the form’s season.' : 'Optional. The player goes on this team’s roster for the form’s season.'}>
        <Select key={k} id="ap-team" name="teamId" defaultValue={initialTeam} onChange={e => setTeamId(e.target.value)} aria-invalid={!!s.fieldErrors?.teamId || undefined}>
          {!approved && <option value="">No team for now</option>}
          {approved && <option value="">Choose a team</option>}
          {teams.map(t => <option key={t.id} value={t.id}>{t.label}</option>)}
        </Select>
      </Field>
      {teamId && (
        <fieldset key={k} className="space-y-2">
          <legend className="text-sm font-medium text-slate-800">Player profile</legend>
          {s.fieldErrors?.player && <p className="text-xs font-medium text-red-600">{s.fieldErrors.player}</p>}
          {candidates.map(c => (
            <label key={c.id} className="flex cursor-pointer items-start gap-2 text-sm text-slate-700">
              <input type="radio" name="player" value={c.id} defaultChecked={picked === String(c.id)} className="mt-0.5 accent-[var(--brand)]" />
              <span>{c.label}{c.id === match && <span className="ml-1 font-medium text-emerald-700">(same birthdate)</span>}</span>
            </label>
          ))}
          <label className="flex cursor-pointer items-start gap-2 text-sm text-slate-700">
            <input type="radio" name="player" value="new" defaultChecked={picked === 'new'} className="mt-0.5 accent-[var(--brand)]" />
            <span>Create a new player from this registration</span>
          </label>
          {candidates.length > 0 && <p className="text-xs text-slate-500">The league already has a player with this name. Pick them so their history stays in one place.</p>}
        </fieldset>
      )}
    </>
  );
}

export function ApproveForm({ action, teams, defaultTeamId, candidates, match, approved, note }: {
  action: (s: FormState, fd: FormData) => Promise<FormState>;
  teams: { id: number; label: string }[];
  defaultTeamId: number | null;
  candidates: ApproveCandidate[];
  match: number | null;
  /** already approved: this places them on a team */
  approved: boolean;
  /** a line above the button ("They get an email with a link to pay the $150.00 fee.") */
  note?: string | null;
}) {
  return (
    <StateForm action={action} className="space-y-4" fieldPrefix="ap-">
      <Fields teams={teams} defaultTeamId={defaultTeamId} candidates={candidates} match={match} approved={approved} />
      <Confirm />
      {note && <p className="text-sm text-slate-600">{note}</p>}
      <FormFooter className="mt-0 pt-3">
        <SubmitButton icon={<Check />} pendingText="Saving…" className="w-full sm:w-auto">{approved ? 'Put on the team' : 'Approve'}</SubmitButton>
      </FormFooter>
    </StateForm>
  );
}
