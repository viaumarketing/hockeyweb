'use client';
// Fields of the discipline forms that change as they are filled in: who it is about (a player, a
// staff member, or someone typed in) and how long a suspension lasts. The lists are uncontrolled
// (React resets a form after its action) and mount again with each answer; state follows them.
import { useState } from 'react';
import { Field, Input, Select } from '@/components/ui/Field';
import { cx } from '@/lib/cx';
import { useFieldId, useFormAnswer } from './form';

export interface PersonOption { value: string; label: string; group: string }

function useAnswerValue(name: string, saved: string): string {
  const s = useFormAnswer();
  return s.values && !s.ok ? s.values[name] ?? '' : saved;
}

/** "player:12", "staff:4" or "other", with a name and role typed in for someone else. */
export function PersonPicker({ options, person, personName, personRole, label = 'Who', otherLabel = 'Someone else (type the name)', required = true }: {
  options: PersonOption[];
  person?: string | null;
  personName?: string | null;
  personRole?: string | null;
  label?: string;
  otherLabel?: string;
  /** false: "nobody in particular" is a choice (an incident report about a game) */
  required?: boolean;
}) {
  const s = useFormAnswer();
  const initial = useAnswerValue('person', person || (required ? '' : 'none'));
  const [value, setValue] = useState(initial);
  const [answer, setAnswer] = useState(s);
  if (answer !== s) {
    setAnswer(s);
    setValue(initial);
  }
  const id = useFieldId('person');
  const nameId = useFieldId('personName');
  const roleId = useFieldId('personRole');
  const groups = [...new Set(options.map(o => o.group))];
  const name = useAnswerValue('personName', personName || '');
  const role = useAnswerValue('personRole', personRole || '');
  return (
    <div className="grid gap-4">
      <Field label={label} htmlFor={id} error={s.fieldErrors?.person}>
        <Select key={`${s.ok}-${initial}`} id={id} name="person" defaultValue={initial} onChange={e => setValue(e.target.value)} aria-invalid={!!s.fieldErrors?.person || undefined}>
          {required ? <option value="">Pick a person…</option> : <option value="none">Nobody in particular</option>}
          {groups.map(g => (
            <optgroup key={g} label={g}>
              {options.filter(o => o.group === g).map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
            </optgroup>
          ))}
          <option value="other">{otherLabel}</option>
        </Select>
      </Field>
      {value === 'other' && (
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Name" htmlFor={nameId} error={s.fieldErrors?.personName}>
            <Input key={`${s.ok}-${name}`} id={nameId} name="personName" defaultValue={name} maxLength={80} autoComplete="off" aria-invalid={!!s.fieldErrors?.personName || undefined} />
          </Field>
          <Field label="Role" htmlFor={roleId} hint="Head coach, trainer, parent…">
            <Input key={`${s.ok}-${role}`} id={roleId} name="personRole" defaultValue={role} maxLength={60} autoComplete="off" />
          </Field>
        </div>
      )}
    </div>
  );
}

const KIND_CHOICES = [
  { value: 'games', label: 'A number of games', hint: 'The team’s next league games after the incident' },
  { value: 'date', label: 'Until a date', hint: 'Every game through the last day' },
  { value: 'indefinite', label: 'Until the league lifts it', hint: 'Every game until it is lifted' },
] as const;

export function SuspensionLength({ kind, games, endDate, servedAdjust }: {
  kind?: string | null; games?: number | null; endDate?: string | null; servedAdjust?: number | null;
}) {
  const s = useFormAnswer();
  const initial = useAnswerValue('kind', kind || 'games');
  const [value, setValue] = useState(initial);
  const [answer, setAnswer] = useState(s);
  if (answer !== s) {
    setAnswer(s);
    setValue(initial);
  }
  const gamesId = useFieldId('games');
  const adjustId = useFieldId('servedAdjust');
  const endId = useFieldId('endDate');
  const g = useAnswerValue('games', games != null ? String(games) : '1');
  const adj = useAnswerValue('servedAdjust', servedAdjust ? String(servedAdjust) : '0');
  const end = useAnswerValue('endDate', endDate || '');
  return (
    <div className="grid gap-4">
      <fieldset>
        <legend className="mb-1.5 text-sm font-medium text-slate-700">How long</legend>
        <div className="grid gap-2 sm:grid-cols-3">
          {KIND_CHOICES.map(c => (
            <label key={c.value} className={cx(
              'flex cursor-pointer gap-2.5 rounded-lg border px-3 py-2.5 text-sm transition',
              value === c.value ? 'border-brand bg-brand/5 ring-1 ring-brand' : 'border-slate-200 hover:border-slate-300',
            )}>
              <input key={`${s.ok}-${initial}`} type="radio" name="kind" value={c.value} defaultChecked={initial === c.value} onChange={() => setValue(c.value)} className="mt-0.5 accent-[var(--brand)]" />
              <span>
                <span className="block font-medium text-slate-900">{c.label}</span>
                <span className="block text-xs text-slate-500">{c.hint}</span>
              </span>
            </label>
          ))}
        </div>
      </fieldset>
      {value === 'games' && (
        <div className="grid grid-cols-2 gap-4 sm:max-w-md">
          <Field label="Games" htmlFor={gamesId} error={s.fieldErrors?.games}>
            <Input key={`${s.ok}-${g}`} id={gamesId} name="games" type="number" inputMode="numeric" min={1} max={99} defaultValue={g} aria-invalid={!!s.fieldErrors?.games || undefined} />
          </Field>
          <Field label="Already served" htmlFor={adjustId} hint="Games served elsewhere" error={s.fieldErrors?.servedAdjust}>
            <Input key={`${s.ok}-${adj}`} id={adjustId} name="servedAdjust" type="number" inputMode="numeric" min={0} max={99} defaultValue={adj} />
          </Field>
        </div>
      )}
      {value === 'date' && (
        <Field label="Last day" htmlFor={endId} error={s.fieldErrors?.endDate} className="sm:max-w-xs">
          <Input key={`${s.ok}-${end}`} id={endId} name="endDate" type="date" defaultValue={end} aria-invalid={!!s.fieldErrors?.endDate || undefined} />
        </Field>
      )}
    </div>
  );
}
