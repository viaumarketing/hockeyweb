// A draft's settings: name and address, season and date, rounds and the kind of order, the pick
// clock, the list drafted players go on, and whether fans can follow it on the website.
import { ActionForm, FormField, SlugInput } from '@/components/admin/ActionForm';
import { Checkbox, Input, Select, Textarea } from '@/components/ui/Field';
import { SubmitButton } from '@/components/ui/SubmitButton';
import { localParts } from '@/lib/dates';
import { MAX_ROUNDS, ORDER_TEXT } from '@/lib/draft/logic';
import type { DraftRow } from '@/lib/draft/read';
import type { FormState } from '@/lib/forms';

const CLOCKS: [number, string][] = [
  [30, '30 seconds'], [60, '1 minute'], [90, '90 seconds'], [120, '2 minutes'], [180, '3 minutes'], [300, '5 minutes'],
  [600, '10 minutes'], [900, '15 minutes'], [1800, '30 minutes'], [3600, '1 hour'],
];

export function DraftForm({ action, draft, seasons, lists, tz, sitePath, defaultSeasonId, defaultListId }: {
  action: (prev: FormState, fd: FormData) => Promise<FormState>;
  draft?: DraftRow | null;
  seasons: { id: number; name: string }[];
  lists: { id: number; name: string }[];
  tz: string;
  /** the start of the draft's web address, "/tjhl/draft/" */
  sitePath: string;
  defaultSeasonId?: number | null;
  defaultListId?: number | null;
}) {
  const at = draft?.draftAt ? localParts(draft.draftAt, tz) : null;
  const clocks = draft?.pickSeconds && !CLOCKS.some(([s]) => s === draft.pickSeconds) ? [...CLOCKS, [draft.pickSeconds, `${draft.pickSeconds} seconds`] as [number, string]] : CLOCKS;
  return (
    <ActionForm action={action} className="max-w-3xl space-y-6" aria-label={draft ? `Settings of ${draft.name}` : 'New draft'}>
      <section className="card space-y-5 p-5">
        <div className="grid gap-4 sm:grid-cols-2">
          <FormField name="name" label="Name" hint="As fans see it: “2026 Bantam Draft”.">
            <Input id="name" name="name" required maxLength={100} defaultValue={draft?.name ?? ''} />
          </FormField>
          <FormField name="slug" label="Web address" htmlFor="slug" hint="Made from the name. Lowercase letters, digits and dashes.">
            <SlugInput id="slug" name="slug" source="name" defaultValue={draft?.slug ?? ''} prefix={sitePath} maxLength={60} />
          </FormField>
          <FormField name="seasonId" label="Season" hint="The standings of this season set the first order.">
            <Select id="seasonId" name="seasonId" defaultValue={String(draft ? draft.seasonId ?? '' : defaultSeasonId ?? '')}>
              <option value="">No season</option>
              {seasons.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
            </Select>
          </FormField>
          <div className="grid grid-cols-[1fr_8rem] gap-3">
            <FormField name="day" label="Date" hint="Leave it empty if it isn’t set yet.">
              <Input id="day" name="day" type="date" defaultValue={at?.date ?? ''} />
            </FormField>
            <FormField name="time" label="Time">
              <Input id="time" name="time" type="time" defaultValue={at?.time ?? ''} />
            </FormField>
          </div>
        </div>
      </section>

      <section className="card space-y-5 p-5">
        <div className="grid gap-4 sm:grid-cols-3">
          <FormField name="rounds" label="Rounds">
            <Input id="rounds" name="rounds" type="number" required min={1} max={MAX_ROUNDS} defaultValue={draft?.rounds ?? 5} className="w-28" />
          </FormField>
          <FormField name="orderType" label="Order" className="sm:col-span-2" hint="Snake: the team picking last in a round picks first in the next one.">
            <Select id="orderType" name="orderType" defaultValue={draft?.orderType ?? 'straight'}>
              {Object.entries(ORDER_TEXT).map(([v, t]) => <option key={v} value={v}>{t}</option>)}
            </Select>
          </FormField>
          <FormField name="pickSeconds" label="Pick clock" hint="When time runs out the team can still pick, or the league can skip it.">
            <Select id="pickSeconds" name="pickSeconds" defaultValue={String(draft ? draft.pickSeconds ?? '' : 120)}>
              <option value="">No clock</option>
              {clocks.map(([s, t]) => <option key={s} value={s}>{t}</option>)}
            </Select>
          </FormField>
          <FormField name="listId" label="Drafted players go on" className="sm:col-span-2" hint="Each pick is added to the drafting team’s part of this list.">
            <Select id="listId" name="listId" defaultValue={String(draft ? draft.listId ?? '' : defaultListId ?? '')}>
              <option value="">No list</option>
              {lists.map(l => <option key={l.id} value={l.id}>{l.name}</option>)}
            </Select>
          </FormField>
        </div>
      </section>

      <section className="card space-y-5 p-5">
        <Checkbox name="public" defaultChecked={draft ? draft.public : true} label="Show it on the league website" hint="Fans follow every pick live on the Draft page." />
        <FormField name="description" label="Notes for fans" hint="Optional: where and when, how it works.">
          <Textarea id="description" name="description" rows={3} maxLength={1000} defaultValue={draft?.description ?? ''} />
        </FormField>
      </section>

      <SubmitButton pendingText="Saving…">{draft ? 'Save settings' : 'Create the draft'}</SubmitButton>
    </ActionForm>
  );
}
