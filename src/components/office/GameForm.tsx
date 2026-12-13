// The form for adding or changing a game. A game with a scoresheet keeps its teams; a playoff
// series game keeps its teams, type and season (they come from the series).
import { Lock } from 'lucide-react';
import type { FormState } from '@/lib/forms';
import { SubmitButton } from '@/components/ui/SubmitButton';
import { ActionForm } from './ActionForm';
import { UnsavedGuard } from './client';
import { CheckField, ConfirmWarnings, SelectField, TextAreaField, TextField } from './fields';

export interface GameFormValues {
  seasonId: number | null;
  gameType: string;
  gameNumber: string | null;
  date: string;
  time: string;
  homeTeamId: number | null;
  awayTeamId: number | null;
  venueId: number | null;
  venueName: string | null;
  notes: string | null;
  streamUrl: string | null;
  /** null: the camera at the game's rink */
  cameraId?: number | null;
  freeVideo?: boolean;
}

type TeamOption = { id: number; city: string; name: string; active: boolean };

export function GameForm({ action, values, seasons, teams, venues, cameras, lockTeams, lockSeries, submitLabel, another }: {
  action: (prev: FormState, fd: FormData) => Promise<FormState>;
  values: GameFormValues;
  seasons: { id: number; name: string; isCurrent: boolean }[];
  teams: TeamOption[];
  venues: { id: number; name: string; city: string | null }[];
  /** the league's cameras (the camera and free-to-watch fields show when it has one) */
  cameras?: { id: number; name: string }[];
  /** why the teams can't change (a scoresheet), or null */
  lockTeams?: string | null;
  /** why teams, type and season can't change (a playoff series), or null */
  lockSeries?: string | null;
  submitLabel: string;
  /** offer "Save and add another" */
  another?: boolean;
}) {
  const teamsLocked = lockSeries || lockTeams;
  const options = (selected: number | null) => teams
    .filter(t => t.active || t.id === selected)
    .map(t => <option key={t.id} value={t.id}>{t.city} {t.name}{t.active ? '' : ' (inactive)'}</option>);

  return (
    <ActionForm action={action}>
      <UnsavedGuard />
      {teamsLocked && (
        <p className="flex items-start gap-2 rounded-lg bg-slate-50 px-3 py-2 text-sm text-slate-600">
          <Lock className="mt-0.5 size-4 shrink-0 text-slate-400" aria-hidden /> {teamsLocked}
        </p>
      )}
      <div className="grid gap-4 sm:grid-cols-2">
        <SelectField name="awayTeamId" label="Visitors" defaultValue={values.awayTeamId} required disabled={!!teamsLocked}>
          <option value="">Pick a team…</option>
          {options(values.awayTeamId)}
        </SelectField>
        <SelectField name="homeTeamId" label="Home team" defaultValue={values.homeTeamId} required disabled={!!teamsLocked}>
          <option value="">Pick a team…</option>
          {options(values.homeTeamId)}
        </SelectField>
        {teamsLocked && (
          <>
            <input type="hidden" name="awayTeamId" value={values.awayTeamId ?? ''} />
            <input type="hidden" name="homeTeamId" value={values.homeTeamId ?? ''} />
          </>
        )}
      </div>

      <div className="grid gap-4 sm:grid-cols-3">
        <TextField name="date" label="Date" type="date" defaultValue={values.date} required />
        <TextField name="time" label="Start time" type="time" defaultValue={values.time} hint="Empty: to be announced." />
        <TextField name="gameNumber" label="Game number" defaultValue={values.gameNumber} maxLength={20} placeholder="Optional" />
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <SelectField name="venueId" label="Venue" defaultValue={values.venueId} hint="Empty: the home team’s venue.">
          <option value="">Home team’s venue</option>
          {venues.map(v => <option key={v.id} value={v.id}>{v.name}{v.city ? `, ${v.city}` : ''}</option>)}
        </SelectField>
        <TextField name="venueName" label="Or somewhere else" defaultValue={values.venueName} maxLength={120} placeholder="A rink that isn’t on the list" />
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <SelectField name="seasonId" label="Season" defaultValue={values.seasonId} required disabled={!!lockSeries}>
          {seasons.map(s => <option key={s.id} value={s.id}>{s.name}{s.isCurrent ? ' (current)' : ''}</option>)}
        </SelectField>
        <SelectField name="gameType" label="Type" defaultValue={values.gameType} disabled={!!lockSeries}>
          <option value="regular">Regular season</option>
          <option value="playoff">Playoffs</option>
          <option value="exhibition">Exhibition</option>
        </SelectField>
        {lockSeries && (
          <>
            <input type="hidden" name="seasonId" value={values.seasonId ?? ''} />
            <input type="hidden" name="gameType" value={values.gameType} />
          </>
        )}
      </div>

      {cameras && cameras.length > 0 && (
        <div className="grid gap-4 sm:grid-cols-2">
          <SelectField name="cameraId" label="Camera" defaultValue={values.cameraId ?? ''} hint="Empty: the camera at the game’s rink, if it has one.">
            <option value="">The rink’s camera</option>
            {cameras.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
          </SelectField>
          <CheckField name="freeVideo" label="Free to watch" defaultChecked={!!values.freeVideo} className="sm:pt-7" hint="Anyone with an account watches this game, even when the league’s video needs a package." />
        </div>
      )}
      <TextField name="streamUrl" label="Stream link" type="url" defaultValue={values.streamUrl} maxLength={500} placeholder="https://" hint="A broadcast somewhere else (YouTube, a club stream). League cameras are set up under Cameras & video." />
      <TextAreaField name="notes" label="Notes" defaultValue={values.notes} maxLength={2000} rows={3} hint="Shown on the game page: a special event, a changed start, the jersey colours." />

      <ConfirmWarnings label="Save it anyway" />
      <div className="flex flex-wrap gap-2">
        <SubmitButton>{submitLabel}</SubmitButton>
        {another && <SubmitButton variant="secondary" name="next" value="another">Save and add another</SubmitButton>}
      </div>
    </ActionForm>
  );
}
