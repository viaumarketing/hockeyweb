import type { Metadata } from 'next';
import Link from 'next/link';
import { LinkIcon } from 'lucide-react';
import { ButtonLink } from '@/components/ui/Button';
import { Card, CardBody } from '@/components/ui/Card';
import { SubmitButton } from '@/components/ui/SubmitButton';
import { peekUserToken } from '@/lib/auth/user-tokens';
import { getViewer } from '@/lib/auth/viewer';
import { formatStamp } from '@/lib/dates';
import { platformName } from '@/lib/commerce/settings';
import { describeInvite, roleText } from '@/lib/people/invites';
import { acceptInvite, joinFromInvite, signOutForInvite } from './actions';
import { JoinForm } from './JoinForm';

export const metadata: Metadata = { title: 'Invitation', robots: { index: false } };

function Shell({ title, lead, children }: { title: string; lead?: React.ReactNode; children: React.ReactNode }) {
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

export default async function InvitePage({ params }: PageProps<'/invite/[token]'>) {
  const { token } = await params;
  const [view, viewer] = await Promise.all([peekUserToken('invite', token).then(describeInvite), getViewer()]);

  if (!view) {
    return (
      <Shell title="Invitation">
        <div className="text-center">
          <span className="mx-auto mb-4 grid size-12 place-items-center rounded-full bg-slate-100 text-slate-500"><LinkIcon className="size-5" /></span>
          <p className="font-semibold text-slate-900">This invitation link doesn’t work any more.</p>
          <p className="mt-2 text-sm text-slate-600">It was already used, the league cancelled it, or it is more than two weeks old. Ask the person who invited you to send a new one.</p>
          <div className="mt-6 flex justify-center gap-2">
            {viewer ? <ButtonLink href="/account" variant="secondary">Your account</ButtonLink> : <ButtonLink href="/login" variant="secondary">Sign in</ButtonLink>}
          </div>
        </div>
      </Shell>
    );
  }

  const what = roleText(view.data.role, view.teamName);
  const lead = <>You’re invited to help run <span className="font-semibold text-slate-900">{view.league.name}</span> as <span className="font-semibold text-slate-900">{what}</span>.</>;
  const until = <p className="mt-4 text-center text-xs text-slate-500">The invitation works until {formatStamp(view.expiresAt, view.league.timezone)}.</p>;

  if (viewer && viewer.email.toLowerCase() === view.email) {
    return (
      <Shell title="Join the office" lead={lead}>
        <p className="text-sm text-slate-600">You’re signed in as <span className="font-medium text-slate-900">{viewer.email}</span>. Accepting adds the role to your account; you’ll find the league in your office menu.</p>
        <form action={acceptInvite.bind(null, token)} className="mt-6">
          <SubmitButton className="w-full" size="lg" pendingText="Accepting…">Accept and open the office</SubmitButton>
        </form>
        {until}
      </Shell>
    );
  }

  if (viewer) {
    return (
      <Shell title="Join the office" lead={lead}>
        <p className="text-sm text-slate-600">
          This invitation is for <span className="font-medium text-slate-900">{view.email}</span>, but you’re signed in as <span className="font-medium text-slate-900">{viewer.email}</span>.
          Sign out, then sign in or create the account for {view.email}.
        </p>
        <form action={signOutForInvite.bind(null, token)} className="mt-6">
          <SubmitButton className="w-full" size="lg" variant="secondary" pendingText="Signing out…">Sign out and continue</SubmitButton>
        </form>
        <p className="mt-4 text-center text-xs text-slate-500">Wrong address? Ask the league to invite {viewer.email} instead.</p>
      </Shell>
    );
  }

  if (view.hasAccount) {
    return (
      <Shell title="Join the office" lead={lead}>
        <p className="text-sm text-slate-600">There is an account for <span className="font-medium text-slate-900">{view.email}</span> on {await platformName()}. Sign in to accept the invitation.</p>
        <ButtonLink href={`/login?next=${encodeURIComponent(`/invite/${token}`)}`} size="lg" className="mt-6 w-full">Sign in to accept</ButtonLink>
        <p className="mt-4 text-center text-sm text-slate-600"><Link href="/forgot" className="link">Forgot your password?</Link></p>
        {until}
      </Shell>
    );
  }

  return (
    <Shell title="Join the office" lead={lead}>
      <p className="mb-5 text-sm text-slate-600">Create your account to accept. It’s one account for every league on {await platformName()}, for the office and for watching games.</p>
      <JoinForm action={joinFromInvite.bind(null, token)} email={view.email} />
      {until}
    </Shell>
  );
}
