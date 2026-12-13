'use client';
import { useActionState } from 'react';
import { Field, Input } from '@/components/ui/Field';
import { Notice } from '@/components/ui/Notice';
import { SubmitButton } from '@/components/ui/SubmitButton';
import type { FormState } from '@/lib/forms';

export function JoinForm({ action, email }: { action: (s: FormState, fd: FormData) => Promise<FormState>; email: string }) {
  const [state, formAction] = useActionState(action, {} as FormState);
  return (
    <form action={formAction} className="space-y-4">
      {state.error && <Notice tone="danger">{state.error}</Notice>}
      <Field label="Email address" htmlFor="email" hint="The address the invitation was sent to.">
        <Input id="email" type="email" value={email} readOnly disabled autoComplete="username" />
      </Field>
      <Field label="Your name" htmlFor="name" error={state.fieldErrors?.name}>
        <Input id="name" name="name" autoComplete="name" required maxLength={80} defaultValue={state.values?.name} aria-invalid={!!state.fieldErrors?.name || undefined} autoFocus />
      </Field>
      <Field label="Choose a password" htmlFor="password" hint="At least 8 characters." error={state.fieldErrors?.password}>
        <Input id="password" name="password" type="password" autoComplete="new-password" required minLength={8} maxLength={200} aria-invalid={!!state.fieldErrors?.password || undefined} />
      </Field>
      <SubmitButton className="w-full" size="lg" pendingText="Creating your account…">Create my account and accept</SubmitButton>
    </form>
  );
}
