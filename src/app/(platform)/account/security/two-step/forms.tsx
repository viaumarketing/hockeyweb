'use client';
// The forms of the two-step page. Each one that changes how the account signs in asks for the
// password again (an unattended signed-in browser isn't enough).
import { KeyRound } from 'lucide-react';
import Link from 'next/link';
import { createContext, use, useActionState } from 'react';
import { ButtonLink } from '@/components/ui/Button';
import { Card, CardBody, CardHeader } from '@/components/ui/Card';
import { Field, Input } from '@/components/ui/Field';
import { Notice } from '@/components/ui/Notice';
import { SubmitButton } from '@/components/ui/SubmitButton';
import type { FormState } from '@/lib/forms';
import { confirmSetupAction, newBackupCodesAction, startSetupAction, turnOffAction } from './actions';
import { BackupCodes } from './BackupCodes';

function PasswordInput({ id, error }: { id: string; error?: string }) {
  return (
    <Field label="Your password" htmlFor={id} error={error}>
      <Input id={id} name="password" type="password" autoComplete="current-password" required maxLength={200} aria-invalid={error ? true : undefined} />
    </Field>
  );
}

export function StartForm({ needsPassword, label }: { needsPassword: boolean; label: string }) {
  const [state, action] = useActionState<FormState, FormData>(startSetupAction, {});
  return (
    <form action={action} className="space-y-4">
      {state.error && !state.fieldErrors && <Notice tone="danger">{state.error}</Notice>}
      {needsPassword && <div className="max-w-sm"><PasswordInput id="start-password" error={state.fieldErrors?.password} /></div>}
      <SubmitButton pendingText="Starting…">{label}</SubmitButton>
    </form>
  );
}

type ConfirmState = FormState<{ codes: string[] }>;
const ConfirmContext = createContext<{ state: ConfirmState; action: (fd: FormData) => void } | null>(null);

/**
 * Holds the setup's confirm step above the page's views. Turning two-step on signs every other
 * device out and gives this browser a new session cookie, so the page re-renders as "on": the
 * new backup codes live here, outside the setup card, so they stay on screen until saved.
 */
export function TwoStepFlow({ issuer, account, doneHref = '/account/security', children }: { issuer: string; account: string; doneHref?: string; children: React.ReactNode }) {
  const [state, action] = useActionState<ConfirmState, FormData>(confirmSetupAction, {});
  if (state.ok && state.data) {
    return (
      <Card>
        <CardHeader title="Save your backup codes" subtitle="They won’t be shown again." />
        <CardBody className="space-y-4">
          <Notice tone="success" title={state.message}>Each code signs you in once if your phone is lost, broken or out of battery. Keep them somewhere safe, away from your phone.</Notice>
          <BackupCodes codes={state.data.codes} issuer={issuer} account={account} />
          <ButtonLink href={doneHref} className="w-full sm:w-auto">I’ve saved my codes</ButtonLink>
        </CardBody>
      </Card>
    );
  }
  return <ConfirmContext value={{ state, action }}>{children}</ConfirmContext>;
}

export function ConfirmForm() {
  const ctx = use(ConfirmContext);
  if (!ctx) throw new Error('ConfirmForm needs a TwoStepFlow around it');
  const { state, action } = ctx;
  return (
    <form action={action} className="space-y-4">
      {state.error && <Notice tone="danger">{state.error}</Notice>}
      <Field label="The 6-digit code the app shows" htmlFor="setup-code">
        <Input id="setup-code" name="code" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9 ]{6,7}" maxLength={7} required
          className="max-w-48 text-center font-mono text-2xl tracking-[0.3em]" placeholder="000000" />
      </Field>
      <SubmitButton pendingText="Checking…">Turn on two-step sign-in</SubmitButton>
    </form>
  );
}

export function BackupCodesForm({ needsPassword, issuer, account }: { needsPassword: boolean; issuer: string; account: string }) {
  const [state, action] = useActionState<FormState<{ codes: string[] }>, FormData>(newBackupCodesAction, {});
  if (state.ok && state.data) {
    return (
      <div className="space-y-4">
        <Notice tone="success" title={state.message}>Save them somewhere safe: they won’t be shown again.</Notice>
        <BackupCodes codes={state.data.codes} issuer={issuer} account={account} />
        <Link href="/account/security" className="link text-sm">Back to sign-in &amp; security</Link>
      </div>
    );
  }
  return (
    <form action={action} className="space-y-4">
      {state.error && !state.fieldErrors && <Notice tone="danger">{state.error}</Notice>}
      {needsPassword && <div className="max-w-sm"><PasswordInput id="codes-password" error={state.fieldErrors?.password} /></div>}
      <SubmitButton variant="secondary" icon={<KeyRound className="size-4" aria-hidden />} pendingText="Making codes…">Make new backup codes</SubmitButton>
    </form>
  );
}

export function TurnOffForm({ needsPassword }: { needsPassword: boolean }) {
  const [state, action] = useActionState<FormState, FormData>(turnOffAction, {});
  return (
    <form action={action} className="space-y-4">
      {state.error && !state.fieldErrors && <Notice tone="danger">{state.error}</Notice>}
      {needsPassword && <div className="max-w-sm"><PasswordInput id="off-password" error={state.fieldErrors?.password} /></div>}
      <SubmitButton variant="danger" pendingText="Turning off…" confirm="Turn off two-step sign-in? Signing in will take only your password.">
        Turn off two-step sign-in
      </SubmitButton>
    </form>
  );
}
