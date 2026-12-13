'use client';
import { MailCheck } from 'lucide-react';
import Link from 'next/link';
import { useActionState } from 'react';
import { AuthNotice } from '@/components/account/AuthShell';
import { Field, Input } from '@/components/ui/Field';
import { Notice } from '@/components/ui/Notice';
import { SubmitButton } from '@/components/ui/SubmitButton';
import type { FormState } from '@/lib/forms';
import { requestMagicAction } from './actions';

export function MagicForm({ next, email }: { next: string; email: string }) {
  const [state, action] = useActionState<FormState, FormData>(requestMagicAction, {});
  if (state.ok) {
    return (
      <AuthNotice icon={<MailCheck />} title="Check your email">
        <p>If <strong className="text-slate-800">{state.values?.email}</strong> has an account, we sent it a link that signs you in. It works once, for 20 minutes.</p>
        <p>Open it on this device for the quickest sign-in.</p>
        <p className="pt-2"><Link href="/login" className="link">Sign in with a password instead</Link></p>
      </AuthNotice>
    );
  }
  return (
    <form action={action} className="space-y-4" noValidate>
      <input type="hidden" name="next" value={next} />
      {state.error && <Notice tone="danger">{state.error}</Notice>}
      <Field label="Email address" htmlFor="email" error={state.fieldErrors?.email}>
        <Input id="email" name="email" type="email" autoComplete="email" required autoFocus defaultValue={state.values?.email ?? email} />
      </Field>
      <SubmitButton className="w-full" size="lg" pendingText="Sending…">Email me a sign-in link</SubmitButton>
    </form>
  );
}
