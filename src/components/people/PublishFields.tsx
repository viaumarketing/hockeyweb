'use client';
// When a story goes out: kept as a draft, published now, or scheduled for a day and time (in the
// league's time zone). The choices are uncontrolled, so they survive React's reset of the form
// after a save; they mount again with each answer.
import { useState } from 'react';
import { CalendarClock, FileText, Send } from 'lucide-react';
import { Field, Input } from '@/components/ui/Field';
import { cx } from '@/lib/cx';
import type { PublishChoice } from '@/lib/people/news-status';
import { useFieldId, useFormAnswer } from './form';

const CHOICES: { value: PublishChoice; label: string; hint: string; icon: React.ReactNode }[] = [
  { value: 'draft', label: 'Draft', hint: 'Only the office sees it.', icon: <FileText className="size-4" /> },
  { value: 'now', label: 'Published', hint: 'On the site now.', icon: <Send className="size-4" /> },
  { value: 'schedule', label: 'Scheduled', hint: 'Goes live at a time you pick.', icon: <CalendarClock className="size-4" /> },
];

export function PublishFields({ choice, day, time, tzLabel }: { choice: PublishChoice; day: string; time: string; tzLabel: string }) {
  const s = useFormAnswer();
  const dayId = useFieldId('scheduleDay');
  const timeId = useFieldId('scheduleTime');
  const refused = !!s.values && !s.ok;
  const initial = ((refused ? s.values?.publish : choice) || 'draft') as PublishChoice;
  const [value, setValue] = useState<PublishChoice>(initial);
  const [seen, setSeen] = useState({ s, initial });
  if (seen.s !== s || seen.initial !== initial) {
    setSeen({ s, initial });
    setValue(initial);
  }
  const k = `${s.ok}-${initial}`;
  const dayV = refused ? s.values?.scheduleDay ?? '' : day;
  const timeV = refused ? s.values?.scheduleTime ?? '' : time;
  return (
    <fieldset>
      <legend className="mb-1.5 text-sm font-medium text-slate-800">Status</legend>
      <div className="grid gap-2" role="radiogroup">
        {CHOICES.map(c => (
          <label key={c.value} className={cx(
            'flex cursor-pointer items-start gap-3 rounded-lg border px-3 py-2.5 text-sm transition-colors',
            value === c.value ? 'border-brand bg-brand/5 ring-1 ring-brand' : 'border-slate-200 hover:border-slate-300',
          )}>
            <input key={k} type="radio" name="publish" value={c.value} defaultChecked={initial === c.value} onChange={() => setValue(c.value)} className="mt-0.5 size-4 accent-[var(--brand)]" />
            <span className="min-w-0">
              <span className="flex items-center gap-1.5 font-medium text-slate-900">{c.icon}{c.label}</span>
              <span className="block text-xs text-slate-500">{c.hint}</span>
            </span>
          </label>
        ))}
      </div>
      {value === 'schedule' && (
        <div className="mt-3 grid grid-cols-2 gap-3">
          <Field label="Day" htmlFor={dayId} error={s.fieldErrors?.scheduleDay}>
            <Input key={`${s.ok}-${dayV}`} id={dayId} name="scheduleDay" type="date" defaultValue={dayV} aria-invalid={!!s.fieldErrors?.scheduleDay || undefined} />
          </Field>
          <Field label="Time" htmlFor={timeId} error={s.fieldErrors?.scheduleTime}>
            <Input key={`${s.ok}-${timeV}`} id={timeId} name="scheduleTime" type="time" defaultValue={timeV} aria-invalid={!!s.fieldErrors?.scheduleTime || undefined} />
          </Field>
          <p className="col-span-2 -mt-1 text-xs text-slate-500">{tzLabel} time.</p>
        </div>
      )}
    </fieldset>
  );
}
