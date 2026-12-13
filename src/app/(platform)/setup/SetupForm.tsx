'use client';
import { useActionState, useState } from 'react';
import { PasswordField } from '@/components/account/PasswordField';
import { Field, Input } from '@/components/ui/Field';
import { Notice } from '@/components/ui/Notice';
import { SubmitButton } from '@/components/ui/SubmitButton';
import type { FormState } from '@/lib/forms';
import { setupAction } from './actions';

export function SetupForm({ code }: { code: string }) {
  const [state, action] = useActionState<FormState, FormData>(setupAction, {});
  const [email, setEmail] = useState('');
  const [name, setName] = useState('');
  const fe = state.fieldErrors || {};
  return (
    <form action={action} className="space-y-4" noValidate>
      <input type="hidden" name="code" value={code} />
      {state.error && <Notice tone="danger">{state.error}</Notice>}
      <Field label="Your name" htmlFor="name" error={fe.name}>
        <Input id="name" name="name" autoComplete="name" maxLength={80} defaultValue={state.values?.name} onChange={e => setName(e.target.value)} />
      </Field>
      <Field label="Email address" htmlFor="email" error={fe.email} hint="If this address already has an account, type that account's password below.">
        <Input id="email" name="email" type="email" autoComplete="email" required maxLength={254} defaultValue={state.values?.email}
          aria-invalid={fe.email ? true : undefined} onChange={e => setEmail(e.target.value)} />
      </Field>
      <PasswordField error={fe.password} email={email || state.values?.email} personName={name || state.values?.name} />
      <SubmitButton className="w-full" size="lg" variant="accent" pendingText="Setting up…">Create the owner account</SubmitButton>
    </form>
  );
}
