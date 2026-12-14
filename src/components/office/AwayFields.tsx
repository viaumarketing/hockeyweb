// The fields of days an official can't work (inside an <ActionForm>): the first and last day, and a note.
import { AWAY_NOTE_MAX } from '@/lib/people/official-availability';
import { TextField } from './fields';

export function AwayFields({ today, notePlaceholder = 'Family wedding' }: { today: string; notePlaceholder?: string }) {
  return (
    <>
      <div className="grid gap-4 sm:grid-cols-2">
        <TextField name="startsOn" label="First day" type="date" min={today} defaultValue={today} required />
        <TextField name="endsOn" label="Last day" type="date" min={today} hint="Leave empty for one day." />
      </div>
      <TextField name="note" label="Note" maxLength={AWAY_NOTE_MAX} placeholder={notePlaceholder} hint="Optional. Shown to the league office when it assigns crews." />
    </>
  );
}
