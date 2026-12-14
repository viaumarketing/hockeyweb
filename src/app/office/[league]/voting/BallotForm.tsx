'use client';
// A ballot's settings, for a new ballot and for changing one: the title and address, the intro, the
// season its players come from, the groups fans pick in, who can be picked, how often fans vote, when
// the results show, the opening and closing times, and the status.
import { useState, type ReactNode } from 'react';
import { ArrowDown, ArrowUp, Plus, Trash2 } from 'lucide-react';
import { SlugInput } from '@/components/admin/ActionForm';
import { FormFooter, SelectField, StateForm, TextField, useFieldId, useFormAnswer } from '@/components/people/form';
import { MarkdownField } from '@/components/people/MarkdownField';
import { Field, Input, Select } from '@/components/ui/Field';
import { SubmitButton } from '@/components/ui/SubmitButton';
import { cx } from '@/lib/cx';
import type { BallotGroup } from '@/db/schema/types';
import type { FormState } from '@/lib/forms';

export interface BallotFormValues {
  title: string;
  slug: string;
  intro: string | null;
  seasonId: number | null;
  groups: BallotGroup[];
  listed: boolean;
  daily: boolean;
  results: string;
  status: string;
  opens: { date: string; time: string } | null;
  closes: { date: string; time: string } | null;
}

const POSITIONS: [string, string][] = [['C', 'Centres'], ['LW', 'Left wings'], ['RW', 'Right wings'], ['F', 'Forwards'], ['D', 'Defence'], ['G', 'Goalies']];
const RESULTS: [string, string][] = [['live', 'Live: fans see them while they vote'], ['after', 'After it closes'], ['office', 'Only in the office']];
const STATUSES: [string, string][] = [['draft', 'Draft: only the office sees it'], ['open', 'Open: fans vote between the opening and closing times'], ['closed', 'Closed: fans can’t vote']];

interface Row { key: string; id: string; label: string; picks: string; positions: string[]; division: string }

const ALL_STARS: Omit<Row, 'key'>[] = [
  { id: '', label: 'Forwards', picks: '3', positions: ['C', 'LW', 'RW', 'F'], division: '' },
  { id: '', label: 'Defence', picks: '2', positions: ['D'], division: '' },
  { id: '', label: 'Goalie', picks: '1', positions: ['G'], division: '' },
];

const toRows = (groups: BallotGroup[] | null | undefined): Row[] => (groups?.length
  ? groups.map((g, i) => ({ key: `a${i}`, id: g.id, label: g.label, picks: String(g.picks), positions: g.positions ?? [], division: g.divisionId ? String(g.divisionId) : '' }))
  : ALL_STARS.map((g, i) => ({ ...g, key: `a${i}` })));

/** Two choices side by side, as radio buttons (what was picked is kept when a save is refused). */
function Choice({ name, legend, saved, options, hint }: { name: string; legend: string; saved: string; options: [string, string, string?][]; hint?: ReactNode }) {
  const s = useFormAnswer();
  const v = s.values && !s.ok ? s.values[name] ?? saved : saved;
  return (
    <fieldset>
      <legend className="mb-1.5 block text-sm font-medium text-slate-800">{legend}</legend>
      <div className="grid gap-2 sm:grid-cols-2">
        {options.map(([value, label, note]) => (
          <label key={value} className="flex cursor-pointer items-start gap-2.5 rounded-lg border border-slate-200 px-3 py-2.5 text-sm has-[:checked]:border-brand has-[:checked]:bg-brand-soft/40 has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-brand/30">
            <input key={`${s.ok}-${v}`} type="radio" name={name} value={value} defaultChecked={v === value} className="mt-0.5 size-4 shrink-0 accent-[var(--brand)]" />
            <span><span className="font-medium text-slate-800">{label}</span>{note && <span className="block text-slate-500">{note}</span>}</span>
          </label>
        ))}
      </div>
      {hint && <p className="mt-1.5 text-xs text-slate-500">{hint}</p>}
    </fieldset>
  );
}

function SlugField({ saved, prefix }: { saved: string; prefix: string }) {
  const s = useFormAnswer();
  const v = s.values && !s.ok ? s.values.slug ?? '' : saved;
  const id = useFieldId('slug');
  const err = s.fieldErrors?.slug;
  return (
    <Field label="Address" htmlFor={id} error={err} hint="Lowercase letters, digits and dashes. Fans find the ballot here.">
      <SlugInput key={`${s.ok}-${v}`} id={id} name="slug" source="title" defaultValue={v} prefix={prefix} maxLength={60} />
    </Field>
  );
}

function Groups({ saved, divisions, locked }: { saved: BallotGroup[] | null; divisions: { id: number; name: string }[]; locked: boolean }) {
  const s = useFormAnswer();
  const savedKey = JSON.stringify(saved ?? null);
  const [seen, setSeen] = useState(savedKey);
  const [rows, setRows] = useState(() => toRows(saved));
  const [next, setNext] = useState(0);
  if (seen !== savedKey) {
    // saved: the groups as stored, with the ids new groups were given
    setSeen(savedKey);
    setRows(toRows(saved));
  }
  const set = (key: string, patch: Partial<Row>) => setRows(rs => rs.map(r => (r.key === key ? { ...r, ...patch } : r)));
  const move = (i: number, by: number) => setRows(rs => {
    const out = [...rs];
    const [r] = out.splice(i, 1);
    out.splice(i + by, 0, r);
    return out;
  });
  const err = (key: string, f: string) => s.fieldErrors?.[`g_${key}_${f}`];
  return (
    <fieldset>
      <legend className="mb-1 block text-sm font-medium text-slate-800">Groups</legend>
      <p className="mb-3 text-xs text-slate-500">
        What fans pick and how many: 3 forwards, 2 defence and a goalie for an all-star team.
        {locked ? ' Fans have voted already: you can rename the groups, but not change them.' : ' Tick no position to take every position.'}
      </p>
      <input type="hidden" name="groups" value={rows.map(r => r.key).join(',')} />
      <ol className="space-y-3">
        {rows.map((r, i) => (
          <li key={r.key} className="rounded-lg border border-slate-200 bg-slate-50/60 p-3">
            <input type="hidden" name={`g_${r.key}_id`} value={r.id} />
            <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_7rem_minmax(0,12rem)]">
              <Field label="Name" htmlFor={`g-${r.key}-label`} error={err(r.key, 'label')}>
                <Input id={`g-${r.key}-label`} name={`g_${r.key}_label`} value={r.label} maxLength={60} placeholder="Forwards"
                  onChange={e => set(r.key, { label: e.target.value })} aria-invalid={!!err(r.key, 'label') || undefined} />
              </Field>
              <Field label="Picks" htmlFor={`g-${r.key}-picks`} error={err(r.key, 'picks')}>
                <Input id={`g-${r.key}-picks`} name={`g_${r.key}_picks`} type="number" min={1} max={20} value={r.picks} readOnly={locked}
                  onChange={e => set(r.key, { picks: e.target.value })} aria-invalid={!!err(r.key, 'picks') || undefined} />
              </Field>
              <Field label="Division" htmlFor={`g-${r.key}-div`} error={err(r.key, 'division')}>
                <Select id={`g-${r.key}-div`} name={locked ? undefined : `g_${r.key}_div`} value={r.division} disabled={locked || !divisions.length}
                  onChange={e => set(r.key, { division: e.target.value })}>
                  <option value="">Every division</option>
                  {divisions.map(d => <option key={d.id} value={d.id}>{d.name}</option>)}
                </Select>
                {locked && <input type="hidden" name={`g_${r.key}_div`} value={r.division} />}
              </Field>
            </div>
            <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
              <div role="group" aria-label={`Positions for ${r.label || 'this group'}`} className="flex flex-wrap gap-x-4 gap-y-2">
                {POSITIONS.map(([p, label]) => {
                  const on = r.positions.includes(p);
                  return (
                    <label key={p} className={cx('inline-flex items-center gap-1.5 text-sm text-slate-700', locked ? 'cursor-default opacity-80' : 'cursor-pointer')}>
                      <input type="checkbox" name={locked ? undefined : `g_${r.key}_pos_${p}`} checked={on} disabled={locked}
                        onChange={e => set(r.key, { positions: e.target.checked ? [...r.positions, p] : r.positions.filter(x => x !== p) })}
                        className="size-4 rounded border-slate-300 accent-[var(--brand)]" />
                      {label}
                      {locked && on && <input type="hidden" name={`g_${r.key}_pos_${p}`} value="on" />}
                    </label>
                  );
                })}
              </div>
              <div className="flex items-center gap-1">
                <button type="button" onClick={() => move(i, -1)} disabled={i === 0} aria-label={`Move ${r.label || 'this group'} up`}
                  className="flex size-8 items-center justify-center rounded-md text-slate-500 hover:bg-white hover:text-slate-900 disabled:opacity-30"><ArrowUp className="size-4" aria-hidden /></button>
                <button type="button" onClick={() => move(i, 1)} disabled={i === rows.length - 1} aria-label={`Move ${r.label || 'this group'} down`}
                  className="flex size-8 items-center justify-center rounded-md text-slate-500 hover:bg-white hover:text-slate-900 disabled:opacity-30"><ArrowDown className="size-4" aria-hidden /></button>
                {!locked && (
                  <button type="button" onClick={() => setRows(rs => rs.filter(x => x.key !== r.key))} disabled={rows.length === 1} aria-label={`Remove ${r.label || 'this group'}`}
                    className="flex size-8 items-center justify-center rounded-md text-slate-500 hover:bg-white hover:text-red-700 disabled:opacity-30"><Trash2 className="size-4" aria-hidden /></button>
                )}
              </div>
            </div>
          </li>
        ))}
      </ol>
      {!locked && rows.length < 12 && (
        <button type="button" onClick={() => { setRows(rs => [...rs, { key: `n${next}`, id: '', label: '', picks: '1', positions: [], division: '' }]); setNext(n => n + 1); }}
          className="mt-3 inline-flex items-center gap-1.5 text-sm font-semibold text-brand hover:underline">
          <Plus className="size-4" aria-hidden /> Add a group
        </button>
      )}
    </fieldset>
  );
}

function When({ name, legend, saved, hint }: { name: 'opens' | 'closes'; legend: string; saved: { date: string; time: string } | null; hint: string }) {
  return (
    <fieldset className="min-w-0">
      <legend className="mb-1.5 block text-sm font-medium text-slate-800">{legend}</legend>
      <div className="grid grid-cols-[minmax(0,1fr)_8rem] gap-2">
        <TextField name={`${name}Date`} label={null} aria-label={`${legend}: date`} type="date" value={saved?.date} />
        <TextField name={`${name}Time`} label={null} aria-label={`${legend}: time`} type="time" value={saved?.time} />
      </div>
      <p className="mt-1.5 text-xs text-slate-500">{hint}</p>
    </fieldset>
  );
}

export function BallotForm({ action, ballot, seasons, divisions, prefix, locked, submit, tzName }: {
  action: (state: FormState, fd: FormData) => Promise<FormState>;
  ballot: BallotFormValues | null;
  seasons: { id: number; name: string; isCurrent: boolean }[];
  divisions: { id: number; name: string }[];
  /** the address before the slug: /tjhl/vote/ */
  prefix: string;
  /** fans have voted: the groups can be renamed only */
  locked: boolean;
  submit: string;
  tzName: string;
}) {
  const current = seasons.find(s => s.isCurrent) ?? seasons[0];
  return (
    <StateForm action={action} className="grid gap-5" fieldPrefix="ballot-">
      <TextField name="title" label="Title" value={ballot?.title} maxLength={80} placeholder="All-star team 2026" required />
      <SlugField saved={ballot?.slug ?? ''} prefix={prefix} />
      <MarkdownField name="intro" label="Introduction" value={ballot?.intro} rows={5} placeholder="Vote for the players you want on the all-star team. One ballot a day until Friday." />
      <div className="grid gap-4 sm:grid-cols-2">
        <SelectField name="seasonId" label="Season" value={ballot?.seasonId ?? current?.id ?? ''}
          hint="The players on its rosters are the ones fans can pick."
          options={seasons.length ? seasons.map(s => ({ value: s.id, label: `${s.name}${s.isCurrent ? ' (current)' : ''}` })) : [{ value: '', label: 'The current season' }]} />
        <SelectField name="results" label="Results" value={ballot?.results ?? 'after'} options={RESULTS.map(([value, label]) => ({ value, label }))}
          hint="Office-only results never show on the site." />
      </div>
      <Groups saved={ballot?.groups ?? null} divisions={divisions} locked={locked} />
      <Choice name="listed" legend="Who fans can pick" saved={ballot?.listed ? 'listed' : 'everyone'} options={[
        ['everyone', 'Every eligible player', 'On a roster this season and fitting the group.'],
        ['listed', 'Only the players you list', 'Choose them for each group once the ballot is saved.'],
      ]} />
      <Choice name="daily" legend="How often fans vote" saved={ballot?.daily ? 'daily' : 'once'} options={[
        ['once', 'Once', 'One ballot for each fan.'],
        ['daily', 'Once a day', 'A new ballot each day, from midnight.'],
      ]} />
      <div className="grid gap-4 sm:grid-cols-2">
        <When name="opens" legend="Opens" saved={ballot?.opens ?? null} hint={`Empty: as soon as it’s open. Time zone: ${tzName}.`} />
        <When name="closes" legend="Closes" saved={ballot?.closes ?? null} hint="Empty: when you close it. Without a time, at the end of the day." />
      </div>
      <SelectField name="status" label="Status" value={ballot?.status ?? 'draft'} options={STATUSES.map(([value, label]) => ({ value, label }))} />
      <FormFooter className="mt-0">
        <SubmitButton pendingText="Saving…">{submit}</SubmitButton>
      </FormFooter>
    </StateForm>
  );
}
