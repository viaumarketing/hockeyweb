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
import { env } from '@/lib/env';
import { POSITIONS } from '@/lib/hockey/format';
import { siteDay, siteMoney, siteStamp } from '@/lib/i18n/format';
import { siteT } from '@/lib/i18n/server';
import { href } from '@/lib/leagues';
import { formBySlug } from '@/lib/registration/forms';
import { healSignup } from '@/lib/registration/payments';
import { signupPath } from '@/lib/registration/paths';
import { canWithdraw, formState, paymentDue } from '@/lib/registration/rules';
import { ownSignup } from '@/lib/registration/signups';
import { one, siteOr404 } from '@/lib/site/params';
import { kindText, stateWords } from '../../../words';
import { payAction, withdrawAction } from '../../actions';

export async function generateMetadata({ params }: PageProps<'/[league]/register/[slug]/signup/[id]'>): Promise<Metadata> {
  const site = await siteOr404((await params).league);
  const t = await siteT(site.league);
  return { title: t('Your registration'), robots: { index: false } };
}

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
  const t = await siteT(site.league);
  const l = t.locale;
  const st = stateWords(t, r);
  const money = siteMoney(l, r.amount, r.currency);
  const due = r.status === 'pending_payment' || paymentDue(r);
  const open = formState(form) === 'open';
  const name = `${r.firstName} ${r.lastName}`;

  return (
    <Page narrow>
      <PageHeader
        crumbs={[{ href: href(site, '/register'), label: t('Register') }, { href: href(site, `/register/${form.slug}`), label: form.title }, { label: name }]}
        eyebrow={`${kindText(t, form.kind)} · ${site.league.name}`}
        title={form.title}
        subtitle={t('The registration of {name}', { name })}
      />
      <div className="space-y-6">
        {one(sp.cancelled) === '1' && due && <Notice tone="info">{t('Payment not finished. Nothing was charged. Pay when you’re ready: the registration goes to the league once it’s paid.')}</Notice>}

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
                    <SubmitButton variant="accent" icon={<CreditCard />} pendingText={t('Opening the payment…')}>{t('Pay {amount}', { amount: money })}</SubmitButton>
                  </form>
                )}
                {canWithdraw(r) && (
                  <form action={withdrawAction.bind(null, league, form.id, r.id)}>
                    <SubmitButton variant="secondary" icon={<Undo2 />} confirm={t('Withdraw {name}’s registration? You can register again while the form is open.', { name })}>{t('Withdraw the registration')}</SubmitButton>
                  </form>
                )}
              </div>
            )}
          </CardBody>
        </Card>

        <Card>
          <CardHeader title={t('What you sent')} />
          <dl className="grid gap-4 p-5 sm:grid-cols-2">
            <Fact label={t('Player')}>{name}</Fact>
            {r.birthdate && <Fact label={t('Birthdate')}>{siteDay(l, r.birthdate, 'medium')}</Fact>}
            {r.position && <Fact label={t('Position')}>{POSITIONS[r.position] ? t(POSITIONS[r.position]) : r.position}</Fact>}
            <Fact label={t('Sent|registration')}>{siteStamp(l, r.createdAt, tz)}</Fact>
            <Fact label={t('Emails go to')}>{r.email}</Fact>
            <Fact label={t('Fee')}>
              {r.amount === 0 ? t('Free|fee') : r.paidAt ? t('{amount}, paid {when}', { amount: money, when: siteStamp(l, r.paidAt, tz) }) : t('{amount}, not paid', { amount: money })}
            </Fact>
            {r.waivers.length > 0 && (
              <Fact label={t('Waivers signed')} className="sm:col-span-2">
                <ul className="space-y-0.5">{r.waivers.map(w => <li key={w.id}>{t('{waiver}: “{name}”, {when}', { waiver: w.title, name: w.signedName, when: siteStamp(l, new Date(w.acceptedAt), tz) })}</li>)}</ul>
              </Fact>
            )}
          </dl>
          <p className="border-t border-slate-100 px-5 py-3 text-xs text-slate-500">
            {t('The {league} runs this registration: only its administrators see your answers. To change an answer, contact the league.', { league: site.league.name })}
          </p>
        </Card>

        <p className="flex flex-wrap gap-x-5 gap-y-2 text-sm">
          {open && <Link href={href(site, `/register/${form.slug}`)} className="font-semibold text-brand hover:underline">{t('Register someone else')}</Link>}
          <a href={`${site.mode === 'path' ? '' : env.appUrl}/my#registrations`} className="font-semibold text-brand hover:underline">{t('All your registrations')}</a>
        </p>
      </div>
    </Page>
  );
}
