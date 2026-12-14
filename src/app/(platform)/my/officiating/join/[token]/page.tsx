// A league office's invitation to sign in as an official (sent from the official's office page).
// Accepting links the account to the official: My officiating then shows their games, days away
// and pay. Someone without an account creates it here.
import type { Metadata } from 'next';
import Link from 'next/link';
import type { ReactNode } from 'react';
import { LinkIcon } from 'lucide-react';
import { JoinForm } from '@/app/(platform)/invite/[token]/JoinForm';
import { ButtonLink } from '@/components/ui/Button';
import { Card, CardBody } from '@/components/ui/Card';
import { SubmitButton } from '@/components/ui/SubmitButton';
import { platformName } from '@/lib/commerce/settings';
import { peekUserToken } from '@/lib/auth/user-tokens';
import { getViewer } from '@/lib/auth/viewer';
import { formatStamp } from '@/lib/dates';
import { describeOfficialInvite } from '@/lib/office/officials';
import { acceptOfficialInvite, joinAsOfficial, signOutForOfficialInvite } from './actions';

export const metadata: Metadata = { title: 'Invitation', robots: { index: false } };

function Shell({ title, lead, children }: { title: string; lead?: ReactNode; children: ReactNode }) {
  return (
    <main className="mx-auto max-w-md px-4 py-12 sm:py-20">
      <h1 className="text-center font-display text-4xl font-extrabold uppercase">{title}</h1>
      {lead && <p className="mt-2 text-center text-slate-600">{lead}</p>}
      <Card className="mt-8">
        <CardBody className="p-6 sm:p-8">{children}</CardBody>
      </Card>
    </main>
  );
}

export default async function OfficialInvitePage({ params }: PageProps<'/my/officiating/join/[token]'>) {
  const { token } = await params;
  const [view, viewer] = await Promise.all([peekUserToken('invite', token).then(describeOfficialInvite), getViewer()]);

  if (!view) {
    return (
      <Shell title="Invitation">
        <div className="text-center">
          <span className="mx-auto mb-4 grid size-12 place-items-center rounded-full bg-slate-100 text-slate-500"><LinkIcon className="size-5" aria-hidden /></span>
          <p className="font-semibold text-slate-900">This invitation link doesn’t work any more.</p>
          <p className="mt-2 text-sm text-slate-600">It was already used, the league cancelled it, or it is more than two weeks old. Ask the league office to send a new one.</p>
          <div className="mt-6 flex justify-center gap-2">
            {viewer ? <ButtonLink href="/my/officiating" variant="secondary">My officiating</ButtonLink> : <ButtonLink href="/login" variant="secondary">Sign in</ButtonLink>}
          </div>
        </div>
      </Shell>
    );
  }

  const who = `${view.official.firstName} ${view.official.lastName}`;
  const lead = <>The <span className="font-semibold text-slate-900">{view.league.name}</span> office invites you to sign in as <span className="font-semibold text-slate-900">{who}</span>, one of its officials.</>;
  const what = <p className="text-sm text-slate-600">With your account you see the games you’re assigned to and their crews, mark the days you can’t work, and follow your pay.</p>;
  const until = <p className="mt-4 text-center text-xs text-slate-500">The invitation works until {formatStamp(view.expiresAt, view.league.timezone)}.</p>;

  if (viewer && view.official.userId === viewer.id) {
    return (
      <Shell title="Officiating" lead={lead}>
        <p className="text-sm text-slate-600">Your account is linked to {who} already.</p>
        <ButtonLink href="/my/officiating" size="lg" className="mt-6 w-full">Open My officiating</ButtonLink>
      </Shell>
    );
  }

  if (viewer && viewer.email.toLowerCase() === view.email) {
    return (
      <Shell title="Officiating" lead={lead}>
        {what}
        <p className="mt-3 text-sm text-slate-600">You’re signed in as <span className="font-medium text-slate-900">{viewer.email}</span>. Accepting links this account to {who}.</p>
        <form action={acceptOfficialInvite.bind(null, token)} className="mt-6">
          <SubmitButton className="w-full" size="lg" pendingText="Linking…">Accept and link my account</SubmitButton>
        </form>
        {until}
      </Shell>
    );
  }

  if (viewer) {
    return (
      <Shell title="Officiating" lead={lead}>
        <p className="text-sm text-slate-600">
          This invitation is for <span className="font-medium text-slate-900">{view.email}</span>, but you’re signed in as <span className="font-medium text-slate-900">{viewer.email}</span>.
          Sign out, then sign in or create the account for {view.email}.
        </p>
        <form action={signOutForOfficialInvite.bind(null, token)} className="mt-6">
          <SubmitButton className="w-full" size="lg" variant="secondary" pendingText="Signing out…">Sign out and continue</SubmitButton>
        </form>
        <p className="mt-4 text-center text-xs text-slate-500">Wrong address? Ask the league office to invite {viewer.email} instead.</p>
      </Shell>
    );
  }

  if (view.hasAccount) {
    return (
      <Shell title="Officiating" lead={lead}>
        {what}
        <p className="mt-3 text-sm text-slate-600">There is an account for <span className="font-medium text-slate-900">{view.email}</span> on {await platformName()}. Sign in to accept the invitation.</p>
        <ButtonLink href={`/login?next=${encodeURIComponent(`/my/officiating/join/${token}`)}`} size="lg" className="mt-6 w-full">Sign in to accept</ButtonLink>
        <p className="mt-4 text-center text-sm text-slate-600"><Link href="/forgot" className="link">Forgot your password?</Link></p>
        {until}
      </Shell>
    );
  }

  return (
    <Shell title="Officiating" lead={lead}>
      {what}
      <p className="mb-5 mt-3 text-sm text-slate-600">Create your account to accept. It’s one account for every league on {await platformName()}.</p>
      <JoinForm action={joinAsOfficial.bind(null, token)} email={view.email} />
      {until}
    </Shell>
  );
}
