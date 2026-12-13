'use client';
import { useActionState } from 'react';
import { Checkbox } from '@/components/ui/Field';
import { Notice } from '@/components/ui/Notice';
import { SubmitButton } from '@/components/ui/SubmitButton';
import type { FormState } from '@/lib/forms';

/** A list of on/off settings saved together (phone alerts, office emails). */
export function PrefsForm({ action, legend, button, options }: {
  action: (prev: FormState, fd: FormData) => Promise<FormState>;
  legend: string;
  button: string;
  options: { name: string; label: string; hint: string; on: boolean }[];
}) {
  const [state, run] = useActionState<FormState, FormData>(action, {});
  return (
    <form action={run} className="space-y-4">
      {state.ok && state.message && <Notice tone="success">{state.message}</Notice>}
      {state.error && <Notice tone="danger">{state.error}</Notice>}
      <input type="hidden" name="fields" value={options.map(o => o.name).join(',')} />
      <fieldset className="space-y-3">
        <legend className="sr-only">{legend}</legend>
        {options.map(o => (
          <Checkbox key={o.name} name={o.name} defaultChecked={o.on} label={o.label} hint={o.hint}
            className="rounded-lg border border-slate-200 p-3 hover:bg-slate-50 has-[:checked]:border-brand-line has-[:checked]:bg-brand-soft/50" />
        ))}
      </fieldset>
      <SubmitButton pendingText="Saving…">{button}</SubmitButton>
    </form>
  );
}
