// Profile: name, photo, time zone, and the email address (a new one is confirmed at that address).
import { AlertTriangle, BadgeCheck, ChevronRight, CreditCard, Shield, Star, Trash2 } from 'lucide-react';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { Avatar } from '@/components/ui/Avatar';
import { Badge } from '@/components/ui/Badge';
import { Card, CardBody, CardHeader } from '@/components/ui/Card';
import { Field, Input, Select } from '@/components/ui/Field';
import { SubmitButton } from '@/components/ui/SubmitButton';
import { pendingEmailChange } from '@/lib/accounts/email-change';
import { userById } from '@/lib/accounts/users';
import { timeZoneGroups } from '@/lib/accounts/zones';
import { displayName } from '@/lib/auth/permissions';
import { requireViewer } from '@/lib/auth/viewer';
import { relativeTime } from '@/lib/dates';
import { cancelEmailChangeAction, removeAvatarAction, resendVerifyAction, saveEmailLanguageAction, saveProfileAction } from './actions';
import { AvatarForm } from './AvatarForm';
import { EmailForm } from './EmailForm';

export const metadata = { title: 'Your account', robots: { index: false } };

const LINKS = [
  { href: '/my', icon: Star, title: 'My Hockey', text: 'Your teams’ games, standings and news' },
  { href: '/account/following', icon: BadgeCheck, title: 'Following & alerts', text: 'Teams, leagues and alert emails' },
  { href: '/account/purchases', icon: CreditCard, title: 'Packages & passes', text: 'What you can watch, receipts' },
  { href: '/account/security', icon: Shield, title: 'Sign-in & security', text: 'Password, two-step, devices' },
];

export default async function AccountPage() {
  const viewer = await requireViewer('/account');
  const user = await userById(viewer.id);
  if (!user) redirect('/login');
  const pending = await pendingEmailChange(user.id);
  const name = displayName(viewer);
  return (
    <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_18rem]">
      <div className="space-y-6">
        <Card>
          <CardHeader title="Profile" subtitle="Your name and photo show in your account menu, and to the leagues you help run." />
          <CardBody className="space-y-6">
            <div className="flex flex-wrap items-center gap-4">
              <Avatar name={name} photoKey={user.avatarKey} size={72} />
              <div className="flex flex-wrap items-center gap-2">
                <AvatarForm hasPhoto={!!user.avatarKey} />
                {user.avatarKey && (
                  <form action={removeAvatarAction}>
                    <SubmitButton variant="ghost" size="sm" pendingText="Removing…">Remove</SubmitButton>
                  </form>
                )}
              </div>
              <p className="w-full text-xs text-slate-500 sm:w-auto">JPEG, PNG, WebP or GIF, up to 5 MB.</p>
            </div>
            <form action={saveProfileAction} className="space-y-4">
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label="Your name" htmlFor="name">
                  <Input id="name" name="name" autoComplete="name" maxLength={80} defaultValue={user.name ?? ''} placeholder="First and last name" />
                </Field>
                <Field label="Time zone" htmlFor="timezone" hint="Your game-day email arrives around 8 in the morning here.">
                  <Select id="timezone" name="timezone" defaultValue={user.timezone ?? ''}>
                    <option value="">Use my teams’ local time</option>
                    {timeZoneGroups().map(g => (
                      <optgroup key={g.label} label={g.label}>
                        {g.zones.map(z => <option key={`${g.label}:${z.value}`} value={z.value}>{z.label}</option>)}
                      </optgroup>
                    ))}
                  </Select>
                </Field>
              </div>
              <SubmitButton pendingText="Saving…">Save profile</SubmitButton>
            </form>
          </CardBody>
        </Card>

        <Card>
          <CardHeader title="Email address" subtitle="Where your sign-in links, receipts and alerts go." />
          <CardBody className="space-y-5">
            <div className="flex flex-wrap items-center gap-2">
              <span className="break-all font-semibold text-slate-900">{user.email}</span>
              {user.emailVerifiedAt ? <Badge tone="green">Confirmed</Badge> : <Badge tone="amber">Not confirmed</Badge>}
            </div>
            {!user.emailVerifiedAt && (
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
                <p className="flex items-start gap-2"><AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />Open the link we emailed you to confirm this address. Until then, alert emails are off.</p>
                <form action={resendVerifyAction}>
                  <SubmitButton variant="secondary" size="sm" pendingText="Sending…">Send a new link</SubmitButton>
                </form>
              </div>
            )}
            {pending && (
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-blue-200 bg-blue-50 px-4 py-3 text-sm text-blue-900">
                <p>Waiting for you to confirm <strong className="break-all">{pending.email}</strong> (link sent {relativeTime(pending.at)}).</p>
                <form action={cancelEmailChangeAction}>
                  <SubmitButton variant="ghost" size="sm" pendingText="Cancelling…">Cancel the change</SubmitButton>
                </form>
              </div>
            )}
            <div className="border-t border-slate-100 pt-5">
              <h3 className="mb-3 text-sm font-semibold text-slate-800">Use a different address</h3>
              <EmailForm needsPassword={!!user.passwordHash} />
            </div>
          </CardBody>
        </Card>

        <Card>
          <CardHeader title="Email language" subtitle="The language of the emails you get about a league: game days, alerts, registrations and votes." />
          <CardBody>
            <form action={saveEmailLanguageAction} className="flex flex-wrap items-end gap-3">
              <Field label="Emails about a league" htmlFor="locale" className="min-w-0 flex-1 sm:max-w-sm">
                <Select id="locale" name="locale" defaultValue={user.locale === 'en' || user.locale === 'fr' ? user.locale : ''}>
                  <option value="">The league’s language</option>
                  <option value="en">English</option>
                  <option value="fr">French (Français)</option>
                </Select>
              </Field>
              <SubmitButton pendingText="Saving…">Save email language</SubmitButton>
            </form>
          </CardBody>
        </Card>
      </div>

      <aside className="space-y-6">
        <Card>
          <nav aria-label="Account" className="divide-y divide-slate-100">
            {LINKS.map(l => (
              <Link key={l.href} href={l.href} className="group flex items-center gap-3 px-4 py-3.5 hover:bg-slate-50">
                <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-brand-soft text-brand"><l.icon className="size-4" aria-hidden /></span>
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-semibold text-slate-900">{l.title}</span>
                  <span className="block truncate text-xs text-slate-500">{l.text}</span>
                </span>
                <ChevronRight className="size-4 text-slate-300 group-hover:text-slate-500" aria-hidden />
              </Link>
            ))}
          </nav>
        </Card>
        <Card>
          <CardBody className="text-sm">
            <h2 className="font-display text-lg font-bold uppercase tracking-wide text-slate-900">Delete your account</h2>
            <p className="mt-1 text-slate-600">Removes your account, the teams you follow and your alerts. Receipts stay with the platform.</p>
            <Link href="/account/delete" className="mt-3 inline-flex items-center gap-1.5 font-semibold text-red-600 hover:underline">
              <Trash2 className="size-4" aria-hidden /> Delete my account
            </Link>
          </CardBody>
        </Card>
      </aside>
    </div>
  );
}
