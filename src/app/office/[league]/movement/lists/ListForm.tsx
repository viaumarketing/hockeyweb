// A player list's settings, for a new list and for changing one.
import { CheckField, FormFooter, SelectField, StateForm, TextAreaField, TextField } from '@/components/people/form';
import { SubmitButton } from '@/components/ui/SubmitButton';
import type { FormState } from '@/lib/forms';
import type { ListRow } from '@/lib/people/lists';
import { LIST_KIND_HINT, LIST_KINDS } from '@/lib/people/movement-text';

export function ListForm({ action, list, submit, fieldPrefix }: {
  action: (state: FormState, fd: FormData) => Promise<FormState>;
  list?: ListRow | null;
  submit: string;
  fieldPrefix?: string;
}) {
  return (
    <StateForm action={action} className="grid gap-4" fieldPrefix={fieldPrefix}>
      <TextField name="name" label="Name" value={list?.name} maxLength={80} placeholder="Protected list" required />
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <SelectField name="kind" label="Kind" value={list?.kind ?? 'protected'} options={Object.entries(LIST_KINDS).map(([value, label]) => ({ value, label }))} />
        <TextField name="maxSize" label="Players a team" type="number" min={1} max={500} value={list?.maxSize} placeholder="No limit" />
      </div>
      <p className="-mt-2 text-xs text-slate-500">{Object.entries(LIST_KIND_HINT).map(([k, v]) => `${LIST_KINDS[k]}: ${v.charAt(0).toLowerCase()}${v.slice(1)}`).join(' ')}</p>
      <TextAreaField name="description" label="Description" rows={2} value={list?.description} maxLength={600} hint="The rules of the list, for the teams and the league site." />
      <div className="grid gap-3">
        <CheckField name="exclusive" label="One team at a time" checked={list ? list.exclusive : true} hint="A player can be on one team’s list only." />
        <CheckField name="public" label="Show it on the league site" checked={list ? list.public : false} hint="Its waivers show on the transactions page." />
        <CheckField name="teamEditable" label="Team managers keep their own part" checked={list ? list.teamEditable : true} />
        <CheckField name="locked" label="Locked" checked={list?.locked ?? false} hint="Only the league changes it (after a deadline, for example)." />
      </div>
      <FormFooter className="mt-0">
        <SubmitButton pendingText="Saving…">{submit}</SubmitButton>
      </FormFooter>
    </StateForm>
  );
}
