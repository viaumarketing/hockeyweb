'use client';
// A league role and, for a team manager, the team: the team list shows only when it's needed.
import { useState } from 'react';
import { Field, Select } from '@/components/ui/Field';
import { cx } from '@/lib/cx';
import { useFormAnswer } from './form';

export const ROLE_OPTIONS = [
  { value: 'admin', label: 'League admin' },
  { value: 'editor', label: 'Editor (news & media)' },
  { value: 'scorekeeper', label: 'Scorekeeper' },
  { value: 'team', label: 'Team manager' },
] as const;

export function RoleFields({ teams, role, teamId, idPrefix = 'r', className, compact }: {
  teams: { id: number; name: string }[];
  role?: string | null;
  teamId?: number | null;
  idPrefix?: string;
  className?: string;
  /** labels for screen readers only (rows of a list) */
  compact?: boolean;
}) {
  const s = useFormAnswer();
  const refused = !!s.values && !s.ok;
  const initial = (refused ? s.values?.role : role) || 'editor';
  // The role list is uncontrolled: React resets a form after its action, and a select keeps the
  // value it had when it mounted. It mounts again (key) with each answer, and `value` follows it.
  const [value, setValue] = useState<string>(initial);
  const [answer, setAnswer] = useState(s);
  if (answer !== s) {
    setAnswer(s);
    setValue(initial);
  }
  const team = refused ? s.values?.teamId ?? '' : teamId ? String(teamId) : '';
  const label = (t: string) => (compact ? <span className="sr-only">{t}</span> : t);
  return (
    <div className={cx('grid gap-4', value === 'team' && 'sm:grid-cols-2', className)}>
      <Field label={label('Role')} htmlFor={`${idPrefix}-role`} error={s.fieldErrors?.role}>
        <Select key={`${s.ok}-${initial}`} id={`${idPrefix}-role`} name="role" defaultValue={initial} onChange={e => setValue(e.target.value)}>
          {ROLE_OPTIONS.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
        </Select>
      </Field>
      {value === 'team' && (
        <Field label={label('Team')} htmlFor={`${idPrefix}-team`} error={s.fieldErrors?.teamId}>
          <Select key={`${s.ok}-${team}`} id={`${idPrefix}-team`} name="teamId" defaultValue={team} aria-invalid={!!s.fieldErrors?.teamId || undefined}>
            <option value="">Pick the team…</option>
            {teams.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}
          </Select>
        </Field>
      )}
    </div>
  );
}
