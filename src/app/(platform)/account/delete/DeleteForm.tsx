'use client';
import { useActionState } from 'react';
import { Checkbox, Field, FieldError, Input } from '@/components/ui/Field';
import { Notice } from '@/components/ui/Notice';
import { SubmitButton } from '@/components/ui/SubmitButton';
import type { FormState } from '@/lib/forms';
import { deleteAccountAction } from './actions';

export function DeleteForm({ hasPassword, email }: { hasPassword: boolean; email: string }) {
  const [state, action] = useActionState<FormState, FormData>(deleteAccountAction, {});
  const fe = state.fieldErrors || {};
  return (
    <form action={action} className="space-y-4">
      {state.error && !Object.keys(fe).length && <Notice tone="danger">{state.error}</Notice>}
      <div className="max-w-sm">
        {hasPassword ? (
          <Field label="Your password" htmlFor="delete-password" error={fe.password}>
            <Input id="delete-password" name="password" type="password" autoComplete="current-password" required maxLength={200} aria-invalid={fe.password ? true : undefined} />
          </Field>
        ) : (
          <Field label={`Type ${email} to confirm`} htmlFor="confirm-email" error={fe.confirmEmail}>
            <Input id="confirm-email" name="confirmEmail" type="email" autoComplete="off" required aria-invalid={fe.confirmEmail ? true : undefined} />
          </Field>
        )}
      </div>
      <div>
        <Checkbox name="understand" label="I understand that this can’t be undone." />
        <FieldError>{fe.understand}</FieldError>
      </div>
      <SubmitButton variant="danger" pendingText="Deleting…" confirm="Delete your account for good?">Delete my account</SubmitButton>
    </form>
  );
}
