'use client';
import { useActionState } from 'react';
import { ExpiredLink } from '@/components/account/ExpiredLink';
import { PasswordField } from '@/components/account/PasswordField';
import { SubmitButton } from '@/components/ui/SubmitButton';
import type { FormState } from '@/lib/forms';
import { resetAction } from './actions';

export function ResetForm({ token, email, name }: { token: string; email: string; name: string | null }) {
  const [state, action] = useActionState<FormState, FormData>(resetAction, {});
  if (state.error === 'expired') return <ExpiredLink kind="reset" />;
  return (
    <form action={action} className="space-y-4">
      <input type="hidden" name="token" value={token} />
      {/* lets a password manager save the new password under the right account */}
      <input type="email" name="username" autoComplete="username" value={email} readOnly hidden />
      <p className="text-sm text-slate-600">For <strong className="text-slate-800">{email}</strong></p>
      <PasswordField label="New password" error={state.fieldErrors?.password} email={email} personName={name ?? undefined} autoFocus />
      <SubmitButton className="w-full" size="lg" pendingText="Saving…">Set my new password</SubmitButton>
    </form>
  );
}
