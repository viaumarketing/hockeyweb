'use client';
import { useActionState } from 'react';
import { Field, Input } from '@/components/ui/Field';
import { Notice } from '@/components/ui/Notice';
import { SubmitButton } from '@/components/ui/SubmitButton';
import type { FormState } from '@/lib/forms';
import { changeEmailAction } from './actions';

export function EmailForm({ needsPassword }: { needsPassword: boolean }) {
  const [state, action] = useActionState<FormState, FormData>(changeEmailAction, {});
  const fe = state.fieldErrors || {};
  return (
    <form action={action} className="space-y-4" noValidate>
      {state.ok && state.message && (
        <Notice tone="success" title="Check your new inbox">{state.message}</Notice>
      )}
      {state.error && !state.ok && <Notice tone="danger">{state.error}</Notice>}
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="New email address" htmlFor="new-email" error={fe.email}>
          <Input id="new-email" name="email" type="email" autoComplete="email" required maxLength={254} defaultValue={state.values?.email}
            aria-invalid={fe.email ? true : undefined} />
        </Field>
        {needsPassword && (
          <Field label="Current password" htmlFor="email-password" error={fe.password}>
            <Input id="email-password" name="password" type="password" autoComplete="current-password" required maxLength={200}
              aria-invalid={fe.password ? true : undefined} />
          </Field>
        )}
      </div>
      <SubmitButton variant="secondary" pendingText="Sending…">Send a confirmation link</SubmitButton>
    </form>
  );
}
