// Sign-in & security: the password, two-step sign-in, and the devices signed in.
import { Laptop, ShieldCheck, ShieldOff, Smartphone } from 'lucide-react';
import { redirect } from 'next/navigation';
import { Badge } from '@/components/ui/Badge';
import { ButtonLink } from '@/components/ui/Button';
import { Card, CardBody, CardFooter, CardHeader } from '@/components/ui/Card';
import { SubmitButton } from '@/components/ui/SubmitButton';
import { listSessions } from '@/lib/accounts/sessions';
import { twoStepStatus } from '@/lib/accounts/twostep';
import { userById } from '@/lib/accounts/users';
import { requireViewer } from '@/lib/auth/viewer';
import { formatDay, relativeTime } from '@/lib/dates';
import { revokeOthersAction, revokeSessionAction } from './actions';
import { PasswordForm } from './PasswordForm';

export const metadata = { title: 'Sign-in & security', robots: { index: false } };

const isPhone = (device: string) => /iPhone|Android|iPad/.test(device);

export default async function SecurityPage() {
  const viewer = await requireViewer('/account/security');
  const user = await userById(viewer.id);
  if (!user) redirect('/login');
  const [sessions, ts] = [await listSessions(user.id), twoStepStatus(user)];
  const others = sessions.filter(s => !s.current).length;
  return (
    <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
      <Card className="lg:col-span-2">
        <CardHeader title={user.passwordHash ? 'Password' : 'Set a password'}
          subtitle={user.passwordHash ? 'Changing it signs out your other devices.' : 'Your account signs in with email links. A password lets you sign in without one.'} />
        <CardBody>
          <PasswordForm hasPassword={!!user.passwordHash} email={user.email} name={user.name} />
        </CardBody>
      </Card>

      <Card>
        <CardHeader title="Two-step sign-in" action={ts.on ? <Badge tone="green">On</Badge> : <Badge>Off</Badge>} />
        <CardBody className="space-y-3 text-sm text-slate-600">
          {ts.on ? (
            <>
              <p className="flex items-start gap-2.5"><ShieldCheck className="mt-0.5 size-5 shrink-0 text-emerald-600" aria-hidden />
                Signing in takes your password and a code from your phone app{ts.since ? `, since ${formatDay(ts.since.toISOString().slice(0, 10), 'medium')}` : ''}.</p>
              <p className={ts.backupsLeft <= 2 ? 'font-semibold text-amber-700' : ''}>
                {ts.backupsLeft === 0 ? 'You have no backup codes left. Make new ones so a lost phone can’t lock you out.' : `${ts.backupsLeft} backup ${ts.backupsLeft === 1 ? 'code' : 'codes'} left.`}
              </p>
            </>
          ) : (
            <p className="flex items-start gap-2.5"><ShieldOff className="mt-0.5 size-5 shrink-0 text-slate-400" aria-hidden />
              Add a code from your phone to your password, so a stolen or guessed password isn’t enough to get in.</p>
          )}
        </CardBody>
        <CardFooter>
          <ButtonLink href="/account/security/two-step" variant={ts.on ? 'secondary' : 'primary'} size="sm">
            {ts.on ? 'Manage two-step sign-in' : 'Turn on two-step sign-in'}
          </ButtonLink>
        </CardFooter>
      </Card>

      <Card>
        <CardHeader title="Where you’re signed in" subtitle={user.lastLoginAt ? `Last sign-in ${relativeTime(user.lastLoginAt)}` : undefined} />
        <ul className="divide-y divide-slate-100">
          {sessions.map(s => {
            const Icon = isPhone(s.device) ? Smartphone : Laptop;
            return (
              <li key={s.id} className="flex items-center gap-3 px-5 py-3">
                <Icon className="size-5 shrink-0 text-slate-400" aria-hidden />
                <div className="min-w-0 flex-1">
                  <p className="flex flex-wrap items-center gap-2 text-sm font-semibold text-slate-900">
                    {s.device}
                    {s.current && <Badge tone="blue">This device</Badge>}
                  </p>
                  <p className="truncate text-xs text-slate-500">
                    {s.current ? 'Active now' : `Active ${relativeTime(s.lastSeenAt ?? s.createdAt)}`}
                    {s.ip ? ` · ${s.ip}` : ''} · signed in {formatDay(s.createdAt.toISOString().slice(0, 10), 'medium')}
                  </p>
                </div>
                {!s.current && (
                  <form action={revokeSessionAction.bind(null, s.id)}>
                    <SubmitButton variant="ghost" size="xs" pendingText="…" aria-label={`Sign out ${s.device}`}>Sign out</SubmitButton>
                  </form>
                )}
              </li>
            );
          })}
        </ul>
        {others > 0 && (
          <CardFooter>
            <form action={revokeOthersAction}>
              <SubmitButton variant="secondary" size="sm" pendingText="Signing out…" confirm="Sign out of every other device?">
                Sign out everywhere else
              </SubmitButton>
            </form>
          </CardFooter>
        )}
      </Card>
    </div>
  );
}
