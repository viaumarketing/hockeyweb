'use client';
// The office's editor for a registration form: what it is and when it takes registrations, the
// fee and the spots, the questions it asks (the standard ones switched on, and the league's own)
// and the waivers people sign. Questions and waivers travel as JSON in two hidden fields, read
// again on the server (src/lib/registration/rules.ts: readQuestions, readWaivers).
import { useState } from 'react';
import { ArrowDown, ArrowUp, Plus, Save, Trash2 } from 'lucide-react';
import { CheckField, FormFooter, SelectField, StateForm, TextField } from '@/components/people/form';
import { MarkdownField } from '@/components/people/MarkdownField';
import { Button } from '@/components/ui/Button';
import { Card, CardBody, CardHeader } from '@/components/ui/Card';
import { Field, Input, Select, Textarea } from '@/components/ui/Field';
import { SubmitButton } from '@/components/ui/SubmitButton';
import type { RegistrationQuestion, RegistrationWaiver } from '@/db/schema/types';
import type { FormState } from '@/lib/forms';
import { CURRENCIES } from '@/lib/money';
import {
  CUSTOM_TYPE_LABEL, CUSTOM_TYPES, DEFAULT_QUESTIONS, FORM_KINDS, KIND_LABEL, MAX_CUSTOM, MAX_WAIVERS, newId, STANDARD, STANDARD_ORDER,
  type CustomType, type StandardId,
} from '@/lib/registration/rules';

export interface EditorForm {
  title: string;
  kind: string;
  slug: string;
  intro: string | null;
  /** "150.00", or "" for free */
  fee: string;
  currency: string;
  capacity: number | null;
  /** datetime-local values in the league's time zone */
  opensAt: string;
  closesAt: string;
  autoApprove: boolean;
  status: string;
  seasonId: number | null;
  teamId: number | null;
  questions: RegistrationQuestion[];
  waivers: RegistrationWaiver[];
}

interface CustomRow { id: string; label: string; type: CustomType; required: boolean; options: string; help: string }
interface WaiverRow { id: string; title: string; body: string; required: boolean }

const STATUS_OPTIONS = [
  { value: 'draft', label: 'Draft: only the league’s admins see it' },
  { value: 'open', label: 'Open: on the website, taking registrations in its dates' },
  { value: 'closed', label: 'Closed: takes no more registrations' },
];

function move<T>(list: T[], i: number, by: number): T[] {
  const j = i + by;
  if (j < 0 || j >= list.length) return list;
  const out = [...list];
  [out[i], out[j]] = [out[j], out[i]];
  return out;
}

export function FormEditor({ action, form, tz, seasons, teams, addressPrefix, signups, submitLabel }: {
  action: (s: FormState, fd: FormData) => Promise<FormState>;
  form: EditorForm | null;
  tz: string;
  seasons: { id: number; name: string }[];
  teams: { id: number; label: string }[];
  /** "hockeyweb.app/tjhl/register/" */
  addressPrefix: string;
  /** registrations already sent (the editor says what changing questions does) */
  signups: number;
  submitLabel: string;
}) {
  const startQuestions = form?.questions ?? DEFAULT_QUESTIONS;
  const [standard, setStandard] = useState<Record<StandardId, { on: boolean; required: boolean }>>(() => {
    const out = {} as Record<StandardId, { on: boolean; required: boolean }>;
    for (const id of STANDARD_ORDER) {
      const q = startQuestions.find(x => x.id === id && !x.custom);
      out[id] = { on: !!q, required: !!q?.required };
    }
    return out;
  });
  const [custom, setCustom] = useState<CustomRow[]>(() => startQuestions.filter(q => q.custom).map(q => ({
    id: q.id, label: q.label, type: (CUSTOM_TYPES as readonly string[]).includes(q.type) ? (q.type as CustomType) : 'text',
    required: !!q.required, options: (q.options ?? []).join('\n'), help: q.help ?? '',
  })));
  const [waivers, setWaivers] = useState<WaiverRow[]>(() => (form?.waivers ?? []).map(w => ({ id: w.id, title: w.title, body: w.body, required: w.required !== false })));

  const questionsJson = JSON.stringify([
    ...STANDARD_ORDER.filter(id => standard[id].on).map(id => ({ id, required: standard[id].required })),
    ...custom.map(c => ({ id: c.id, label: c.label, type: c.type, required: c.required, options: c.type === 'select' ? c.options.split('\n') : undefined, help: c.help, custom: true })),
  ]);
  const waiversJson = JSON.stringify(waivers);
  const setRow = (i: number, patch: Partial<CustomRow>) => setCustom(list => list.map((c, j) => (j === i ? { ...c, ...patch } : c)));
  const setWaiver = (i: number, patch: Partial<WaiverRow>) => setWaivers(list => list.map((w, j) => (j === i ? { ...w, ...patch } : w)));

  return (
    <StateForm action={action} className="space-y-6">
      <input type="hidden" name="questions" value={questionsJson} />
      <input type="hidden" name="waivers" value={waiversJson} />

      <Card>
        <CardHeader title="The form" subtitle="What people see at the top of the form." />
        <CardBody className="grid gap-4 sm:grid-cols-2">
          <TextField name="title" label="Title" value={form?.title} required maxLength={120} placeholder="2027 spring prospects camp" className="sm:col-span-2" />
          <SelectField name="kind" label="Kind" value={form?.kind ?? 'season'} options={FORM_KINDS.map(k => ({ value: k, label: KIND_LABEL[k] }))} />
          <SelectField name="status" label="Status" value={form?.status ?? 'draft'} options={STATUS_OPTIONS} />
          <TextField name="slug" label="Address" value={form?.slug} maxLength={60} placeholder="spring-camp-2027"
            hint={`${addressPrefix}${form?.slug || '…'} · lowercase letters, digits and dashes. Leave it empty to make one from the title.`} className="sm:col-span-2" />
          <div className="sm:col-span-2">
            <MarkdownField name="intro" label="Introduction" value={form?.intro} rows={6}
              placeholder="Who it’s for, the dates and the rink, what to bring, and what the fee covers." />
          </div>
        </CardBody>
      </Card>

      <Card>
        <CardHeader title="Who and when" subtitle={`Times are the league’s (${tz}).`} />
        <CardBody className="grid gap-4 sm:grid-cols-2">
          <SelectField name="seasonId" label="Season" value={form?.seasonId ?? ''} hint="Approved players are put on rosters for this season.">
            <option value="">The league’s current season</option>
            {seasons.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
          </SelectField>
          <SelectField name="teamId" label="Team" value={form?.teamId ?? ''} hint="For a team’s tryout or camp. The form shows on the team’s website too.">
            <option value="">The whole league</option>
            {teams.map(t => <option key={t.id} value={t.id}>{t.label}</option>)}
          </SelectField>
          <TextField name="opensAt" label="Opens" type="datetime-local" value={form?.opensAt} hint="Empty: as soon as the form is open." />
          <TextField name="closesAt" label="Closes" type="datetime-local" value={form?.closesAt} hint="Empty: until you close it." />
        </CardBody>
      </Card>

      <Card>
        <CardHeader title="Fee and spots" />
        <CardBody className="grid gap-4 sm:grid-cols-3">
          <TextField name="fee" label="Fee" value={form?.fee} inputMode="decimal" placeholder="Free" hint="Paid by card when registering. Empty: free." />
          <SelectField name="currency" label="Currency" value={form?.currency ?? 'cad'} options={CURRENCIES.map(c => ({ value: c, label: c.toUpperCase() }))} />
          <TextField name="capacity" label="Spots" value={form?.capacity ?? ''} inputMode="numeric" placeholder="No limit"
            hint="Once full, new registrations go on the waiting list without paying." />
          <CheckField name="autoApprove" checked={form?.autoApprove ?? false} className="sm:col-span-3"
            label="Approve registrations by themselves"
            hint="Each complete registration (paid, when there’s a fee) is approved without your review. You can still decline or cancel one." />
        </CardBody>
      </Card>

      <Card>
        <CardHeader title="Questions" subtitle={signups > 0
          ? 'People who registered already keep their answers. A question you take out no longer shows here; a new one is empty for them.'
          : 'Everyone gives the player’s name, and their account’s email. Choose what else the form asks.'} />
        <CardBody className="space-y-6">
          <fieldset>
            <legend className="text-sm font-semibold text-slate-900">Standard questions</legend>
            <ul className="mt-2 divide-y divide-slate-100 rounded-lg border border-slate-200">
              {STANDARD_ORDER.map(id => {
                const s = standard[id];
                return (
                  <li key={id} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-3 py-2.5">
                    <label className="flex min-w-0 flex-1 cursor-pointer items-start gap-2.5">
                      <input type="checkbox" checked={s.on} className="mt-0.5 size-4 shrink-0 accent-[var(--brand)]"
                        onChange={e => setStandard(v => ({ ...v, [id]: { ...v[id], on: e.target.checked } }))} />
                      <span className="min-w-0">
                        <span className="block text-sm font-medium text-slate-900">{STANDARD[id].label}</span>
                        <span className="block text-xs text-slate-500">{STANDARD[id].what}</span>
                      </span>
                    </label>
                    <label className={`flex items-center gap-2 text-sm ${s.on ? 'text-slate-700' : 'text-slate-400'}`}>
                      <input type="checkbox" checked={s.required} disabled={!s.on} className="size-4 accent-[var(--brand)]"
                        onChange={e => setStandard(v => ({ ...v, [id]: { ...v[id], required: e.target.checked } }))} />
                      Required
                    </label>
                  </li>
                );
              })}
            </ul>
          </fieldset>

          <fieldset>
            <legend className="text-sm font-semibold text-slate-900">The league’s own questions</legend>
            {custom.length === 0 && <p className="mt-1 text-sm text-slate-500">None yet. Add one for anything else you need to know.</p>}
            <ol className="mt-2 space-y-3">
              {custom.map((c, i) => (
                <li key={c.id} className="rounded-lg border border-slate-200 p-3">
                  <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_11rem]">
                    <Field label={`Question ${i + 1}`} htmlFor={`${c.id}-label`}>
                      <Input id={`${c.id}-label`} value={c.label} maxLength={200} placeholder="Which rink do you prefer?" onChange={e => setRow(i, { label: e.target.value })} />
                    </Field>
                    <Field label="Answer" htmlFor={`${c.id}-type`}>
                      <Select id={`${c.id}-type`} value={c.type} onChange={e => setRow(i, { type: e.target.value as CustomType })}>
                        {CUSTOM_TYPES.map(t => <option key={t} value={t}>{CUSTOM_TYPE_LABEL[t]}</option>)}
                      </Select>
                    </Field>
                    {c.type === 'select' && (
                      <Field label="Choices, one a line" htmlFor={`${c.id}-options`} className="sm:col-span-2">
                        <Textarea id={`${c.id}-options`} rows={3} value={c.options} onChange={e => setRow(i, { options: e.target.value })} />
                      </Field>
                    )}
                    <Field label="Help under the question (optional)" htmlFor={`${c.id}-help`} className="sm:col-span-2">
                      <Input id={`${c.id}-help`} value={c.help} maxLength={300} onChange={e => setRow(i, { help: e.target.value })} />
                    </Field>
                  </div>
                  <div className="mt-2 flex flex-wrap items-center gap-2">
                    <label className="mr-auto flex items-center gap-2 text-sm text-slate-700">
                      <input type="checkbox" checked={c.required} className="size-4 accent-[var(--brand)]" onChange={e => setRow(i, { required: e.target.checked })} />
                      Required
                    </label>
                    <Button variant="ghost" size="xs" icon={<ArrowUp />} disabled={i === 0} aria-label={`Move question ${i + 1} up`} onClick={() => setCustom(l => move(l, i, -1))} />
                    <Button variant="ghost" size="xs" icon={<ArrowDown />} disabled={i === custom.length - 1} aria-label={`Move question ${i + 1} down`} onClick={() => setCustom(l => move(l, i, 1))} />
                    <Button variant="ghost" size="xs" icon={<Trash2 />} onClick={() => setCustom(l => l.filter((_, j) => j !== i))}>Remove</Button>
                  </div>
                </li>
              ))}
            </ol>
            <Button variant="secondary" size="sm" icon={<Plus />} className="mt-3" disabled={custom.length >= MAX_CUSTOM}
              onClick={() => setCustom(l => [...l, { id: newId('q'), label: '', type: 'text', required: false, options: '', help: '' }])}>
              Add a question
            </Button>
          </fieldset>
        </CardBody>
      </Card>

      <Card>
        <CardHeader title="Waivers" subtitle="Each one is signed by typing a full name: the player’s, or a parent’s or guardian’s for a player under 18. The office sees who signed and when." />
        <CardBody>
          {waivers.length === 0 && <p className="text-sm text-slate-500">No waivers. Add the league’s liability waiver or code of conduct.</p>}
          <ol className="space-y-3">
            {waivers.map((w, i) => (
              <li key={w.id} className="rounded-lg border border-slate-200 p-3">
                <Field label={`Waiver ${i + 1}: title`} htmlFor={`${w.id}-title`}>
                  <Input id={`${w.id}-title`} value={w.title} maxLength={120} placeholder="Release of liability" onChange={e => setWaiver(i, { title: e.target.value })} />
                </Field>
                <Field label="Text" htmlFor={`${w.id}-body`} hint="Formatted text: **bold**, *italic*, - lists." className="mt-3">
                  <Textarea id={`${w.id}-body`} rows={6} value={w.body} className="font-mono text-[13px]" onChange={e => setWaiver(i, { body: e.target.value })} />
                </Field>
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  <label className="mr-auto flex items-center gap-2 text-sm text-slate-700">
                    <input type="checkbox" checked={w.required} className="size-4 accent-[var(--brand)]" onChange={e => setWaiver(i, { required: e.target.checked })} />
                    Required to register
                  </label>
                  <Button variant="ghost" size="xs" icon={<ArrowUp />} disabled={i === 0} aria-label={`Move waiver ${i + 1} up`} onClick={() => setWaivers(l => move(l, i, -1))} />
                  <Button variant="ghost" size="xs" icon={<ArrowDown />} disabled={i === waivers.length - 1} aria-label={`Move waiver ${i + 1} down`} onClick={() => setWaivers(l => move(l, i, 1))} />
                  <Button variant="ghost" size="xs" icon={<Trash2 />} onClick={() => setWaivers(l => l.filter((_, j) => j !== i))}>Remove</Button>
                </div>
              </li>
            ))}
          </ol>
          <Button variant="secondary" size="sm" icon={<Plus />} className="mt-3" disabled={waivers.length >= MAX_WAIVERS}
            onClick={() => setWaivers(l => [...l, { id: newId('w'), title: '', body: '', required: true }])}>
            Add a waiver
          </Button>
        </CardBody>
      </Card>

      <FormFooter>
        <SubmitButton icon={<Save />} pendingText="Saving…">{submitLabel}</SubmitButton>
      </FormFooter>
    </StateForm>
  );
}
