// A person's own registration: where it stands (received, approved, on the waiting list...), what
// they sent and paid, and what they can do: pay the fee (a checkout left unfinished, or a spot that
// opened on the waiting list) or withdraw a registration not paid for. Stripe brings people back
// here after paying (?session_id=), and here the payment is caught up if Stripe's notice is late.
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { CreditCard, Undo2 } from 'lucide-react';
import { Fact } from '@/components/admin/bits';
import { Page } from '@/components/site/Section';
import { Badge } from '@/components/ui/Badge';
import { Card, CardBody, CardHeader } from '@/components/ui/Card';
import { Notice } from '@/components/ui/Notice';
import { PageHeader } from '@/components/ui/PageHeader';
import { SubmitButton } from '@/components/ui/SubmitButton';
import { requireViewer } from '@/lib/auth/viewer';
import { formatDay, formatStamp } from '@/lib/dates';
import { env } from '@/lib/env';
import { POSITIONS } from '@/lib/hockey/format';
import { href } from '@/lib/leagues';
import { formatMoney } from '@/lib/money';
import { formBySlug } from '@/lib/registration/forms';
import { healSignup } from '@/lib/registration/payments';
import { signupPath } from '@/lib/registration/paths';
import { canWithdraw, formState, kindLabel, paymentDue, signupState } from '@/lib/registration/rules';
import { ownSignup } from '@/lib/registration/signups';
import { one, siteOr404 } from '@/lib/site/params';
import { payAction, withdrawAction } from '../../actions';

export const metadata: Metadata = { title: 'Your registration', robots: { index: false } };

export default async function SignupPage({ params, searchParams }: PageProps<'/[league]/register/[slug]/signup/[id]'>) {
  const { league, slug, id } = await params;
  const site = await siteOr404(league);
  const form = await formBySlug(site.league.id, slug);
  const signupId = /^\d{1,9}$/.test(id) ? Number(id) : null;
  if (!form || !signupId) notFound();
  const path = signupPath(site.league.slug, form.slug, signupId);
  // a league's own domain doesn't share the platform's sign-in
  if (site.mode === 'domain') redirect(`${env.appUrl}${path}`);
  const viewer = await requireViewer(path);
  const found = await ownSignup(viewer, form.id, signupId);
  if (!found) notFound();
  const sp = await searchParams;
  const r = await healSignup(found, one(sp.session_id) || null);
  const tz = site.league.timezone;
  const st = signupState(r);
  const due = r.status === 'pending_payment' || paymentDue(r);
  const open = formState(form) === 'open';
  const name = `${r.firstName} ${r.lastName}`;

  return (
    <Page narrow>
      <PageHeader
        crumbs={[{ href: href(site, '/register'), label: 'Register' }, { href: href(site, `/register/${form.slug}`), label: form.title }, { label: name }]}
        eyebrow={`${kindLabel(form.kind)} · ${site.league.name}`}
        title={form.title}
        subtitle={`The registration of ${name}`}
      />
      <div className="space-y-6">
        {one(sp.cancelled) === '1' && due && <Notice tone="info">Payment not finished. Nothing was charged. Pay when you’re ready: the registration goes to the league once it’s paid.</Notice>}

        <Card>
          <CardBody className="space-y-4">
            <div className="flex flex-wrap items-center gap-3">
              <Badge tone={st.tone} className="text-sm">{st.label}</Badge>
              <p className="text-sm text-slate-600">{st.detail}</p>
            </div>
            {(due || canWithdraw(r)) && (
              <div className="flex flex-wrap gap-2 border-t border-slate-100 pt-4">
                {due && (
                  <form action={payAction.bind(null, league, form.id, r.id)}>
                    <SubmitButton variant="accent" icon={<CreditCard />} pendingText="Opening the payment…">Pay {formatMoney(r.amount, r.currency)}</SubmitButton>
                  </form>
                )}
                {canWithdraw(r) && (
                  <form action={withdrawAction.bind(null, league, form.id, r.id)}>
                    <SubmitButton variant="secondary" icon={<Undo2 />} confirm={`Withdraw ${name}’s registration? You can register again while the form is open.`}>Withdraw the registration</SubmitButton>
                  </form>
                )}
              </div>
            )}
          </CardBody>
        </Card>

        <Card>
          <CardHeader title="What you sent" />
          <dl className="grid gap-4 p-5 sm:grid-cols-2">
            <Fact label="Player">{name}</Fact>
            {r.birthdate && <Fact label="Birthdate">{formatDay(r.birthdate, 'medium')}</Fact>}
            {r.position && <Fact label="Position">{POSITIONS[r.position] ?? r.position}</Fact>}
            <Fact label="Sent">{formatStamp(r.createdAt, tz)}</Fact>
            <Fact label="Emails go to">{r.email}</Fact>
            <Fact label="Fee">
              {r.amount === 0 ? 'Free' : r.paidAt ? `${formatMoney(r.amount, r.currency)}, paid ${formatStamp(r.paidAt, tz)}` : `${formatMoney(r.amount, r.currency)}, not paid`}
            </Fact>
            {r.waivers.length > 0 && (
              <Fact label="Waivers signed" className="sm:col-span-2">
                <ul className="space-y-0.5">{r.waivers.map(w => <li key={w.id}>{w.title}: “{w.signedName}”, {formatStamp(new Date(w.acceptedAt), tz)}</li>)}</ul>
              </Fact>
            )}
          </dl>
          <p className="border-t border-slate-100 px-5 py-3 text-xs text-slate-500">
            The {site.league.name} runs this registration: only its administrators see your answers. To change an answer, contact the league.
          </p>
        </Card>

        <p className="flex flex-wrap gap-x-5 gap-y-2 text-sm">
          {open && <Link href={href(site, `/register/${form.slug}`)} className="font-semibold text-brand hover:underline">Register someone else</Link>}
          <a href={`${site.mode === 'path' ? '' : env.appUrl}/my#registrations`} className="font-semibold text-brand hover:underline">All your registrations</a>
        </p>
      </div>
    </Page>
  );
}
