// The form for one automatic suspension rule: adding one, or changing one in the list.
import { CheckField, FormFooter, SelectField, StateForm, TextField } from '@/components/people/form';
import { SubmitButton } from '@/components/ui/SubmitButton';
import type { FormState } from '@/lib/forms';
import { MAX_RULE_COUNT, MAX_RULE_GAMES, MAX_RULE_STEP } from '@/lib/people/suspension-rules';

export interface RuleValues {
  name: string;
  penaltyClassId: number | null;
  infraction: string | null;
  count: number;
  kind: string;
  games: number;
  stepUp: number;
  review: boolean;
  active: boolean;
}

export const NEW_RULE: RuleValues = { name: '', penaltyClassId: null, infraction: null, count: 3, kind: 'games', games: 1, stepUp: 1, review: false, active: true };

export function RuleForm({ action, values, classes, infractions, prefix, edit = false, submit }: {
  action: (state: FormState, fd: FormData) => Promise<FormState>;
  values: RuleValues;
  classes: { id: number; name: string }[];
  infractions: string[];
  /** field ids start with this: each form on the page has its own */
  prefix: string;
  edit?: boolean;
  submit: string;
}) {
  // a length or an infraction no longer offered stays selectable on the rule that uses it
  const types = values.infraction && !infractions.some(i => i.toLowerCase() === values.infraction!.toLowerCase())
    ? [values.infraction, ...infractions] : infractions;
  return (
    <StateForm action={action} fieldPrefix={prefix} className="grid gap-4">
      <TextField name="name" label="Name" value={values.name} maxLength={80} required placeholder="Fighting majors" autoComplete="off" />
      <div className="grid gap-4 sm:grid-cols-2">
        <SelectField name="penaltyClassId" label="Penalty length" value={values.penaltyClassId ?? ''} hint="Any length: the infraction alone counts.">
          <option value="">Any length</option>
          {classes.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
        </SelectField>
        <SelectField name="infraction" label="Infraction" value={values.infraction ?? ''} hint="Any infraction: the length alone counts.">
          <option value="">Any infraction</option>
          {types.map(t => <option key={t} value={t}>{t}</option>)}
        </SelectField>
      </div>
      <div className="grid gap-4 sm:grid-cols-3">
        <TextField name="count" label="Which one in a season" type="number" inputMode="numeric" min={1} max={MAX_RULE_COUNT} required value={values.count}
          hint="3: a player’s third one in a season brings a suspension. 1: every one." />
        <TextField name="games" label="Games" type="number" inputMode="numeric" min={1} max={MAX_RULE_GAMES} value={values.games}
          hint="For the first suspension." />
        <TextField name="stepUp" label="More games for each one after that" type="number" inputMode="numeric" min={0} max={MAX_RULE_STEP} value={values.stepUp}
          hint="0: the same each time." />
      </div>
      <CheckField name="indefinite" label="Until the office ends it" checked={values.kind === 'indefinite'}
        hint="Instead of a number of games: the player sits out until you lift the suspension." />
      <CheckField name="review" label="Wait for the office to confirm" checked={values.review}
        hint="The suspension waits on the suspensions list, office only, and the player may play until you confirm it." />
      {edit && <CheckField name="active" label="On" checked={values.active} hint="A rule that is off makes no suspensions." />}
      <FormFooter className="mt-2">
        <SubmitButton pendingText="Saving…">{submit}</SubmitButton>
      </FormFooter>
    </StateForm>
  );
}
