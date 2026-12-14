// The demo checkout of a registration fee: where no Stripe key is set and it can't be a real store
// (src/lib/stripe.ts: demoPayments), this stands in for Stripe's page. No card, no charge.
import type { Metadata } from 'next';
import { notFound, redirect } from 'next/navigation';
import { Lock } from 'lucide-react';
import { Page } from '@/components/site/Section';
import { Card, CardBody } from '@/components/ui/Card';
import { Notice } from '@/components/ui/Notice';
import { SubmitButton } from '@/components/ui/SubmitButton';
import { requireViewer } from '@/lib/auth/viewer';
import { purchaseById } from '@/lib/commerce/purchases';
import { env } from '@/lib/env';
import { siteMoney } from '@/lib/i18n/format';
import { siteT } from '@/lib/i18n/server';
import { href } from '@/lib/leagues';
import { formBySlug } from '@/lib/registration/forms';
import { demoPayPath } from '@/lib/registration/paths';
import { ownSignup } from '@/lib/registration/signups';
import { siteOr404 } from '@/lib/site/params';
import { demoPayments } from '@/lib/stripe';
import { demoPayAction, leaveDemoAction } from '../../../actions';

export async function generateMetadata({ params }: PageProps<'/[league]/register/[slug]/signup/[id]/pay'>): Promise<Metadata> {
  const site = await siteOr404((await params).league);
  const t = await siteT(site.league);
  return { title: t('Pay the registration fee'), robots: { index: false } };
}

export default async function DemoPayPage({ params }: PageProps<'/[league]/register/[slug]/signup/[id]/pay'>) {
  const { league, slug, id } = await params;
  if (!demoPayments()) notFound();
  const site = await siteOr404(league);
  const form = await formBySlug(site.league.id, slug);
  const signupId = /^\d{1,9}$/.test(id) ? Number(id) : null;
  if (!form || !signupId) notFound();
  const path = demoPayPath(site.league.slug, form.slug, signupId);
  if (site.mode === 'domain') redirect(`${env.appUrl}${path}`);
  const viewer = await requireViewer(path);
  const r = await ownSignup(viewer, form.id, signupId);
  if (!r) notFound();
  const page = href(site, `/register/${form.slug}/signup/${r.id}`);
  const p = r.purchaseId ? await purchaseById(r.purchaseId) : null;
  if (!p || p.userId !== viewer.id || p.source !== 'demo' || p.status !== 'pending') redirect(page);
  const t = await siteT(site.league);
  const money = siteMoney(t.locale, p.amount, p.currency);

  return (
    <Page narrow>
      <div className="mx-auto max-w-lg">
        <p className="eyebrow text-center">{t('Checkout')}</p>
        <h1 className="mt-1 text-center font-display text-3xl font-extrabold uppercase">{t('Pay the registration fee')}</h1>
        <Notice tone="warning" className="mt-6" title={t('Demo checkout')}>
          {t('Payments aren’t set up on this site, so no card is asked for and nothing is charged.')}
        </Notice>
        <Card className="mt-4">
          <CardBody className="space-y-4 p-6">
            <div>
              <p className="eyebrow">{t('Registration')}</p>
              <p className="mt-1 font-display text-xl font-bold uppercase leading-tight">{p.label}</p>
              <p className="mt-1 text-sm text-slate-600">{t('Paid to the {league}.', { league: site.league.name })}</p>
            </div>
            <dl className="space-y-2 border-t border-slate-100 pt-4 text-sm">
              <div className="flex justify-between text-base font-semibold"><dt>{t('Due today')}</dt><dd className="tabular-nums">{money}</dd></div>
            </dl>
            <form action={demoPayAction.bind(null, league, form.id, r.id)}>
              <SubmitButton variant="accent" size="lg" className="w-full" pendingText={t('Confirming…')} icon={<Lock />}>
                {t('Pay {amount} (demo)', { amount: money })}
              </SubmitButton>
            </form>
            <form action={leaveDemoAction.bind(null, league, form.id, r.id)} className="text-center">
              <button type="submit" className="text-sm font-medium text-slate-500 hover:text-slate-800 hover:underline">{t('Cancel and go back')}</button>
            </form>
          </CardBody>
        </Card>
        <p className="mt-4 text-center text-xs text-slate-500">{t('Signed in as {email}.', { email: viewer.email })}</p>
      </div>
    </Page>
  );
}
