'use client';
import { MailCheck } from 'lucide-react';
import Link from 'next/link';
import { useActionState } from 'react';
import { AuthNotice } from '@/components/account/AuthShell';
import { Field, Input } from '@/components/ui/Field';
import { Notice } from '@/components/ui/Notice';
import { SubmitButton } from '@/components/ui/SubmitButton';
import type { FormState } from '@/lib/forms';
import { forgotAction } from './actions';

export function ForgotForm({ email }: { email: string }) {
  const [state, action] = useActionState<FormState, FormData>(forgotAction, {});
  if (state.ok) {
    return (
      <AuthNotice icon={<MailCheck />} title="Check your email">
        <p>If <strong className="text-slate-800">{state.values?.email}</strong> has an account, we sent it a link to choose a new password. The link works for one hour.</p>
        <p>Nothing there? Check your spam or junk folder, or ask again in a few minutes.</p>
        <p className="pt-2"><Link href="/login" className="link">Back to sign in</Link></p>
      </AuthNotice>
    );
  }
  return (
    <form action={action} className="space-y-4" noValidate>
      {state.error && <Notice tone="danger">{state.error}</Notice>}
      <Field label="Email address" htmlFor="email" error={state.fieldErrors?.email}>
        <Input id="email" name="email" type="email" autoComplete="email" required autoFocus defaultValue={state.values?.email ?? email} />
      </Field>
      <SubmitButton className="w-full" size="lg" pendingText="Sending…">Send me a link</SubmitButton>
    </form>
  );
}
