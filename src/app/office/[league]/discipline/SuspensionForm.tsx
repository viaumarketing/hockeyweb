// The suspension form, for a new suspension and for changing one.
import type { ReactNode } from 'react';
import { Gavel } from 'lucide-react';
import { PersonPicker, SuspensionLength, type PersonOption } from '@/components/people/DisciplineFields';
import { CheckField, FormFooter, SelectField, StateForm, TextAreaField, TextField } from '@/components/people/form';
import { SubmitButton } from '@/components/ui/SubmitButton';
import type { FormState } from '@/lib/forms';
import { formatDay } from '@/lib/dates';
import type { GameChoice } from '@/lib/people/discipline';
import { REASONS } from '@/lib/people/suspensions';

export interface SuspensionValues {
  teamId: number;
  person?: string | null;
  personName?: string | null;
  personRole?: string | null;
  infraction?: string | null;
  gameId?: number | null;
  eventId?: number | null;
  reportId?: number | null;
  startDate?: string | null;
  kind?: string | null;
  games?: number | null;
  servedAdjust?: number | null;
  endDate?: string | null;
  public?: boolean;
  notes?: string | null;
}

export function SuspensionForm({ action, values, people, games, teams, abbr, submit, teamNote }: {
  action: (state: FormState, fd: FormData) => Promise<FormState>;
  values: SuspensionValues;
  people: PersonOption[];
  games: GameChoice[];
  /** to change the team (editing); a new suspension's team is picked first */
  teams?: { id: number; name: string }[];
  abbr: Record<number, string>;
  submit: string;
  teamNote?: ReactNode;
}) {
  const gameOptions = games.map(g => ({ value: g.id, label: `${abbr[g.awayTeamId] ?? '?'} at ${abbr[g.homeTeamId] ?? '?'}, ${formatDay(g.date, 'medium')}${g.status === 'live' ? ' (on now)' : ''}` }));
  if (values.gameId && !games.some(g => g.id === values.gameId)) gameOptions.unshift({ value: values.gameId, label: 'The game it was given in' });
  return (
    <StateForm action={action} className="grid gap-5">
      {values.eventId && <input type="hidden" name="eventId" value={values.eventId} />}
      {values.reportId && <input type="hidden" name="reportId" value={values.reportId} />}
      {teams ? (
        <SelectField name="teamId" label="Team" value={values.teamId} options={teams.map(t => ({ value: t.id, label: t.name }))}
          hint="The team whose games it is served with. A trade moves it to the new team by itself." />
      ) : (
        <>
          <input type="hidden" name="teamId" value={values.teamId} />
          {teamNote}
        </>
      )}
      <PersonPicker options={people} person={values.person} personName={values.personName} personRole={values.personRole} label="Who is suspended" />
      <div className="grid gap-4 sm:grid-cols-2">
        <TextField name="infraction" label="What for" value={values.infraction} list="suspension-reasons" maxLength={200} placeholder="Game misconduct, Checking to the head…" />
        <SelectField name="gameId" label="The game it happened in" value={values.gameId ?? ''} hint="That game never counts as served.">
          <option value="">No game (off the ice)</option>
          {gameOptions.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
        </SelectField>
      </div>
      <datalist id="suspension-reasons">{REASONS.map(r => <option key={r} value={r} />)}</datalist>
      <TextField name="startDate" label="First day" type="date" value={values.startDate} className="sm:max-w-xs"
        hint="Games from this day on count. Usually the day of the incident." />
      <SuspensionLength kind={values.kind} games={values.games} endDate={values.endDate} servedAdjust={values.servedAdjust} />
      <CheckField name="public" label="Show it on the league site" hint="Off: only the office, the team and the scorekeepers see it." checked={values.public ?? true} />
      <TextAreaField name="notes" label="Office notes" hint="Never shown on the site." value={values.notes} rows={3} maxLength={2000} />
      <FormFooter>
        <SubmitButton icon={<Gavel className="size-4" />}>{submit}</SubmitButton>
      </FormFooter>
    </StateForm>
  );
}
