'use client';
import { useActionState } from 'react';
import { Checkbox } from '@/components/ui/Field';
import { Notice } from '@/components/ui/Notice';
import { SubmitButton } from '@/components/ui/SubmitButton';
import type { FormState } from '@/lib/forms';
import { saveAlertsAction } from './actions';

export function AlertsForm({ options, disabled }: {
  options: { kind: string; label: string; hint: string; on: boolean }[];
  disabled?: boolean;
}) {
  const [state, action] = useActionState<FormState, FormData>(saveAlertsAction, {});
  return (
    <form action={action} className="space-y-4">
      {state.ok && state.message && <Notice tone="success">{state.message}</Notice>}
      {state.error && <Notice tone="danger">{state.error}</Notice>}
      <fieldset className="space-y-3" disabled={disabled}>
        <legend className="sr-only">Email me about my teams</legend>
        {options.map(o => (
          <Checkbox key={o.kind} name={o.kind} defaultChecked={o.on} label={o.label} hint={o.hint}
            className="rounded-lg border border-slate-200 p-3 hover:bg-slate-50 has-[:checked]:border-brand-line has-[:checked]:bg-brand-soft/50" />
        ))}
      </fieldset>
      <SubmitButton pendingText="Saving…" disabled={disabled}>Save alert emails</SubmitButton>
    </form>
  );
}
