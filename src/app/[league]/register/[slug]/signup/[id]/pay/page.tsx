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
import { href } from '@/lib/leagues';
import { formatMoney } from '@/lib/money';
import { formBySlug } from '@/lib/registration/forms';
import { demoPayPath } from '@/lib/registration/paths';
import { ownSignup } from '@/lib/registration/signups';
import { siteOr404 } from '@/lib/site/params';
import { demoPayments } from '@/lib/stripe';
import { demoPayAction, leaveDemoAction } from '../../../actions';

export const metadata: Metadata = { title: 'Pay the registration fee', robots: { index: false } };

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

  return (
    <Page narrow>
      <div className="mx-auto max-w-lg">
        <p className="eyebrow text-center">Checkout</p>
        <h1 className="mt-1 text-center font-display text-3xl font-extrabold uppercase">Pay the registration fee</h1>
        <Notice tone="warning" className="mt-6" title="Demo checkout">
          Payments aren&apos;t set up on this site, so no card is asked for and nothing is charged.
        </Notice>
        <Card className="mt-4">
          <CardBody className="space-y-4 p-6">
            <div>
              <p className="eyebrow">Registration</p>
              <p className="mt-1 font-display text-xl font-bold uppercase leading-tight">{p.label}</p>
              <p className="mt-1 text-sm text-slate-600">Paid to the {site.league.name}.</p>
            </div>
            <dl className="space-y-2 border-t border-slate-100 pt-4 text-sm">
              <div className="flex justify-between text-base font-semibold"><dt>Due today</dt><dd className="tabular-nums">{formatMoney(p.amount, p.currency)}</dd></div>
            </dl>
            <form action={demoPayAction.bind(null, league, form.id, r.id)}>
              <SubmitButton variant="accent" size="lg" className="w-full" pendingText="Confirming…" icon={<Lock />}>
                Pay {formatMoney(p.amount, p.currency)} (demo)
              </SubmitButton>
            </form>
            <form action={leaveDemoAction.bind(null, league, form.id, r.id)} className="text-center">
              <button type="submit" className="text-sm font-medium text-slate-500 hover:text-slate-800 hover:underline">Cancel and go back</button>
            </form>
          </CardBody>
        </Card>
        <p className="mt-4 text-center text-xs text-slate-500">Signed in as {viewer.email}.</p>
      </div>
    </Page>
  );
}
