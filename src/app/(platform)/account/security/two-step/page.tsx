// Two-step sign-in: set it up with a phone app (QR code, then a first code), backup codes for a lost
// phone, moving to a new phone, and turning it off. Each change asks for the password again.
import { ArrowLeft, ExternalLink, KeyRound, ShieldCheck, Smartphone } from 'lucide-react';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { Badge } from '@/components/ui/Badge';
import { ButtonLink } from '@/components/ui/Button';
import { Card, CardBody, CardHeader } from '@/components/ui/Card';
import { Notice } from '@/components/ui/Notice';
import { SubmitButton } from '@/components/ui/SubmitButton';
import { setupInfo, twoStepStatus } from '@/lib/accounts/twostep';
import { userById } from '@/lib/accounts/users';
import { safeNext } from '@/lib/auth/next-path';
import { requireViewer } from '@/lib/auth/viewer';
import { platformName } from '@/lib/commerce/settings';
import { formatDay } from '@/lib/dates';
import { cancelSetupAction } from './actions';
import { CopyKey } from './CopyKey';
import { BackupCodesForm, ConfirmForm, StartForm, TurnOffForm, TwoStepFlow } from './forms';

export const metadata = { title: 'Two-step sign-in', robots: { index: false } };

const APPS = 'Google Authenticator, Microsoft Authenticator, 1Password, Authy, or the Passwords app on an iPhone';

function Step({ n, title, children }: { n: number; title: string; children: React.ReactNode }) {
  return (
    <li className="flex gap-4">
      <span aria-hidden className="flex size-8 shrink-0 items-center justify-center rounded-full bg-brand font-display text-lg font-bold text-brand-contrast">{n}</span>
      <div className="min-w-0 flex-1 pb-2">
        <h3 className="font-semibold text-slate-900">{title}</h3>
        <div className="mt-1 text-sm text-slate-600">{children}</div>
      </div>
    </li>
  );
}

export default async function TwoStepSettingsPage({ searchParams }: PageProps<'/account/security/two-step'>) {
  const sp = await searchParams;
  // sent here by a rule (a league's, or the platform's): back to where they were going once it's on
  const next = safeNext(typeof sp.next === 'string' ? sp.next : '', '');
  const required = sp.required === '1';
  const viewer = await requireViewer(`/account/security/two-step${next ? `?${new URLSearchParams({ ...(required ? { required: '1' } : {}), next })}` : ''}`);
  const user = await userById(viewer.id);
  if (!user) redirect('/login');
  const st = twoStepStatus(user);
  const issuer = await platformName();
  const setup = user.totpPending ? setupInfo(user.email, user.totpPending, issuer) : null;
  const needsPassword = !!user.passwordHash;

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Link href="/account/security" className="inline-flex items-center gap-1.5 text-sm font-medium text-slate-600 hover:text-slate-900">
          <ArrowLeft className="size-4" aria-hidden /> Sign-in &amp; security
        </Link>
        {st.on ? <Badge tone="green">Two-step sign-in is on</Badge> : <Badge>Two-step sign-in is off</Badge>}
      </div>

      {required && !st.on && (
        <Notice tone="warning" title="Two-step sign-in is required">
          {next.startsWith('/admin') ? 'The platform asks its admins' : 'Your league asks the people who run it'} to sign in with a code from their phone as well as
          their password. Set it up below (about two minutes), then carry on where you were going.
        </Notice>
      )}
      {required && st.on && next && !setup && (
        <Notice tone="success" title="Two-step sign-in is on">
          <ButtonLink href={next} size="sm" className="mt-2">Continue</ButtonLink>
        </Notice>
      )}
      <TwoStepFlow issuer={issuer} account={user.email} doneHref={next || undefined}>
        {setup ? (
          <Card>
            <CardHeader title={st.on ? 'Set up your new phone' : 'Set up two-step sign-in'}
              subtitle={st.on ? 'Your current phone keeps working until the new one is confirmed.' : 'About two minutes. Keep this page open.'} />
            <CardBody>
              <ol className="space-y-5">
                <Step n={1} title="Get an authenticator app">
                  <p>Any app that makes sign-in codes works: {APPS}.</p>
                </Step>
                <Step n={2} title="Add this account to the app">
                  <div className="mt-2 flex flex-col gap-4 sm:flex-row sm:items-start">
                    {setup.qr && (
                      <div className="w-44 shrink-0 rounded-xl border border-slate-200 bg-white p-2 [&>svg]:block [&>svg]:size-full"
                        dangerouslySetInnerHTML={{ __html: setup.qr }} />
                    )}
                    <div className="min-w-0 space-y-2">
                      <p>{setup.qr ? 'Scan the QR code with the app.' : 'In the app, choose to enter a key by hand.'} Can’t scan it? Enter this key instead (time-based):</p>
                      <p className="flex flex-wrap items-center gap-1">
                        <code className="break-all rounded-md bg-slate-100 px-2 py-1 font-mono text-sm tracking-wider text-slate-900">{setup.key}</code>
                        <CopyKey value={setup.key} />
                      </p>
                      <p className="text-xs text-slate-500">Account: {setup.account} · Issuer: {setup.issuer}</p>
                      <a href={setup.url} className="inline-flex items-center gap-1.5 text-sm font-semibold text-brand hover:underline sm:hidden">
                        <ExternalLink className="size-4" aria-hidden /> On this phone? Open it in your app
                      </a>
                    </div>
                  </div>
                </Step>
                <Step n={3} title="Type the code the app shows">
                  <div className="mt-2"><ConfirmForm /></div>
                </Step>
              </ol>
              <form action={cancelSetupAction} className="mt-4 border-t border-slate-100 pt-4">
                <SubmitButton variant="ghost" size="sm" pendingText="Cancelling…">Cancel setup</SubmitButton>
              </form>
            </CardBody>
          </Card>
        ) : st.on ? (
          <>
            <Card>
              <CardBody className="flex items-start gap-4">
                <span className="flex size-11 shrink-0 items-center justify-center rounded-full bg-emerald-50 text-emerald-600"><ShieldCheck className="size-6" aria-hidden /></span>
                <div className="text-sm text-slate-600">
                  <h2 className="font-display text-xl font-bold uppercase text-slate-900">Your account is protected</h2>
                  <p className="mt-1">Signing in takes your password and a code from your phone{st.since ? `, since ${formatDay(st.since.toISOString().slice(0, 10), 'long')}` : ''}.</p>
                </div>
              </CardBody>
            </Card>
            <Card>
              <CardHeader title="Backup codes" subtitle={st.backupsLeft === 0 ? 'None left: make new ones now.' : `${st.backupsLeft} left. Each signs you in once without your phone.`} />
              <CardBody>
                <p className="mb-4 text-sm text-slate-600">Lost your codes, or used most of them? New codes replace all the old ones.</p>
                <BackupCodesForm needsPassword={needsPassword} issuer={issuer} account={user.email} />
              </CardBody>
            </Card>
            <Card>
              <CardHeader title="New phone?" subtitle="Move your codes to another phone or app." />
              <CardBody>
                <StartForm needsPassword={needsPassword} label="Set up a new phone" />
              </CardBody>
            </Card>
            <Card className="border-red-200">
              <CardHeader title="Turn off two-step sign-in" subtitle="Signing in will take only your password. Your other devices will be signed out." />
              <CardBody>
                <TurnOffForm needsPassword={needsPassword} />
              </CardBody>
            </Card>
          </>
        ) : (
          <Card>
            <CardHeader title="Two-step sign-in" subtitle="A code from your phone, on top of your password." />
            <CardBody className="space-y-5">
              <div className="grid gap-4 sm:grid-cols-3">
                {[
                  { icon: Smartphone, title: 'A code from your phone', text: 'An authenticator app shows a new 6-digit code every 30 seconds. It works without a signal.' },
                  { icon: ShieldCheck, title: 'A password isn’t enough', text: 'Someone who guesses, steals or reuses your password still can’t get in.' },
                  { icon: KeyRound, title: 'Backup codes', text: 'Ten one-time codes for when your phone is lost or out of battery.' },
                ].map(b => (
                  <div key={b.title} className="rounded-xl bg-slate-50 p-4">
                    <b.icon className="size-5 text-brand" aria-hidden />
                    <h3 className="mt-2 text-sm font-semibold text-slate-900">{b.title}</h3>
                    <p className="mt-1 text-xs text-slate-600">{b.text}</p>
                  </div>
                ))}
              </div>
              <p className="text-sm text-slate-600">You’ll need an authenticator app: {APPS}.</p>
              <StartForm needsPassword={needsPassword} label="Get started" />
            </CardBody>
          </Card>
        )}
      </TwoStepFlow>
    </div>
  );
}
