'use client';
import { useActionState } from 'react';
import { PasswordField } from '@/components/account/PasswordField';
import { Field, Input } from '@/components/ui/Field';
import { Notice } from '@/components/ui/Notice';
import { SubmitButton } from '@/components/ui/SubmitButton';
import type { FormState } from '@/lib/forms';
import { changePasswordAction } from './actions';

export function PasswordForm({ hasPassword, email, name }: { hasPassword: boolean; email: string; name: string | null }) {
  const [state, action] = useActionState<FormState, FormData>(changePasswordAction, {});
  const fe = state.fieldErrors || {};
  return (
    <form action={action} className="space-y-4" noValidate>
      {/* for password managers: which account this password belongs to */}
      <input type="text" name="username" autoComplete="username" value={email} readOnly hidden />
      {state.error && <Notice tone="danger">{state.error}</Notice>}
      <div className="grid gap-4 sm:grid-cols-2">
        {hasPassword && (
          <Field label="Current password" htmlFor="current" error={fe.current}>
            <Input id="current" name="current" type="password" autoComplete="current-password" required maxLength={200}
              aria-invalid={fe.current ? true : undefined} />
          </Field>
        )}
        <PasswordField label={hasPassword ? 'New password' : 'Password'} error={fe.password} email={email} personName={name ?? undefined} />
      </div>
      <SubmitButton pendingText="Saving…">{hasPassword ? 'Change password' : 'Set password'}</SubmitButton>
    </form>
  );
}
