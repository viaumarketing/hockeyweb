// A registration form on the league's website. Registering needs an account (to come back to the
// registration, pay, and get the emails): signed-out visitors sign in or create one and come back
// here. A league's own domain doesn't share the platform's sign-in, so there the form links to the
// platform's address. The league's admins preview a draft with ?preview=1.
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ChevronRight, LogIn, UserPlus } from 'lucide-react';
import { Page } from '@/components/site/Section';
import { Badge } from '@/components/ui/Badge';
import { ButtonLink } from '@/components/ui/Button';
import { Card, CardBody } from '@/components/ui/Card';
import { Notice } from '@/components/ui/Notice';
import { PageHeader } from '@/components/ui/PageHeader';
import { isLeagueAdmin } from '@/lib/auth/permissions';
import { getViewer } from '@/lib/auth/viewer';
import { platformName } from '@/lib/commerce/settings';
import { env } from '@/lib/env';
import { leagueTeams } from '@/lib/hockey/queries';
import { siteDay, siteMoney, siteShortDate } from '@/lib/i18n/format';
import { siteT } from '@/lib/i18n/server';
import { href } from '@/lib/leagues';
import { plainText, renderMarkdown } from '@/lib/markdown';
import { formBySlug, formSeason, takenSpots } from '@/lib/registration/forms';
import { formPath } from '@/lib/registration/paths';
import { DEMO_ONLY_TEXT, demoOnly, formAgeDay, formState, spotsLeft } from '@/lib/registration/rules';
import { signupsFor } from '@/lib/registration/signups';
import { one, siteOr404 } from '@/lib/site/params';
import { demoPayments } from '@/lib/stripe';
import { teamName } from '@/lib/text';
import { signupAction } from './actions';
import { SignupForm } from './SignupForm';
import { feeWords, kindText, spotsWords, stateWords, timingWords } from '../words';

export async function generateMetadata({ params }: PageProps<'/[league]/register/[slug]'>): Promise<Metadata> {
  const { league, slug } = await params;
  const site = await siteOr404(league);
  const form = await formBySlug(site.league.id, slug);
  const t = await siteT(site.league);
  if (!form || form.status === 'draft') return { title: t('Register'), robots: { index: false } };
  return { title: form.title, description: plainText(form.intro, 160) || t('Register online: {form}, {league}.', { form: form.title, league: site.league.name }) };
}

export default async function RegistrationFormPage({ params, searchParams }: PageProps<'/[league]/register/[slug]'>) {
  const { league, slug } = await params;
  const site = await siteOr404(league);
  const form = await formBySlug(site.league.id, slug);
  if (!form) notFound();
  const sp = await searchParams;
  // a league's own domain doesn't share the platform's sign-in
  const viewer = site.mode === 'domain' ? null : await getViewer();
  const preview = form.status === 'draft' && one(sp.preview) === '1' && isLeagueAdmin(viewer, site.league.id);
  if (form.status === 'draft' && !preview) notFound();

  const t = await siteT(site.league);
  const l = t.locale;
  const tz = site.league.timezone;
  const now = new Date();
  const state = formState(form, now);
  const [season, taken, teams, mine] = await Promise.all([
    formSeason(site.league.id, form),
    takenSpots(form.id, { now }),
    form.teamId ? leagueTeams(site.league.id) : Promise.resolve(null),
    viewer ? signupsFor(viewer, form.id) : Promise.resolve([]),
  ]);
  const team = form.teamId ? teams?.get(form.teamId) ?? null : null;
  const left = spotsLeft(form.capacity, taken);
  const full = left === 0;
  const day = formAgeDay(form, season, tz, now);
  const takes = state === 'open' || preview;
  // a demo league on a live site: the form is there to look at, and sends nothing
  const demo = takes && !preview && demoOnly(site.league.settings, demoPayments());
  const back = formPath(site.league.slug, form.slug); // on the platform's address, after signing in
  const app = site.mode === 'path' ? '' : env.appUrl;
  const next = encodeURIComponent(back);
  const facts = [team ? teamName(team) : null, feeWords(t, form.fee, form.currency), timingWords(t, form, tz, now), takes ? spotsWords(t, left) : null].filter(Boolean);
  const paying = form.fee > 0 && !full;
  const submitLabel = full ? t('Join the waiting list') : form.fee > 0 ? t('Continue to payment ({amount})', { amount: siteMoney(l, form.fee, form.currency) }) : t('Send the registration');

  return (
    <Page narrow>
      <PageHeader
        crumbs={[{ href: href(site, '/register'), label: t('Register') }, { label: form.title }]}
        eyebrow={kindText(t, form.kind)}
        title={form.title}
        subtitle={facts.join(' · ')}
      />
      <div className="space-y-6">
        {preview && (
          <Notice tone="warning" title={t('Preview|form')}>{t('This form is a draft: only the league’s admins see it, and it can’t be sent. Open it in the office to take registrations.')}</Notice>
        )}
        {form.intro && (
          <Card><CardBody><div className="prose-hw" dangerouslySetInnerHTML={{ __html: renderMarkdown(form.intro) }} /></CardBody></Card>
        )}

        {mine.length > 0 && (
          <Card>
            <CardBody className="space-y-2">
              <p className="font-semibold text-slate-900">{t('Your registrations for this form')}</p>
              <ul className="divide-y divide-slate-100">
                {mine.map(r => {
                  const st = stateWords(t, r);
                  return (
                    <li key={r.id}>
                      <Link href={href(site, `/register/${form.slug}/signup/${r.id}`)} className="group flex items-center gap-3 py-2.5">
                        <span className="min-w-0 flex-1 font-medium text-slate-800 group-hover:text-brand">{r.firstName} {r.lastName}</span>
                        <Badge tone={st.tone}>{st.label}</Badge>
                        <ChevronRight className="size-4 text-slate-400" aria-hidden />
                      </Link>
                    </li>
                  );
                })}
              </ul>
              {takes && <p className="text-sm text-slate-500">{t('To register someone else, fill in the form below again.')}</p>}
            </CardBody>
          </Card>
        )}

        {state === 'closed' && !preview && <Notice tone="info" title={t('Registration is closed')}>{t('This form no longer takes registrations. Contact the league with any questions.')}</Notice>}
        {state === 'upcoming' && !preview && <Notice tone="info" title={t('Not open yet')}>{t('Registration opens {date}. Come back then to register.', { date: siteShortDate(l, form.opensAt, tz) })}</Notice>}

        {takes && full && (
          <Notice tone="info" title={t('The form is full')}>{form.fee > 0 ? t('New registrations go on the waiting list, without paying. If a spot opens, the league emails you a link to pay.') : t('New registrations go on the waiting list, without paying. If a spot opens, the league emails you.')}</Notice>
        )}

        {demo && <Notice tone="info" title={t('Demo league')}>{t(DEMO_ONLY_TEXT)}</Notice>}

        {takes && !demo && !viewer && site.mode === 'domain' && (
          <Card>
            <CardBody className="space-y-3">
              <p className="font-semibold text-slate-900">{t('Register on {platform}', { platform: await platformName() })}</p>
              <p className="text-sm text-slate-600">{t('The league takes registrations on {platform}, where your account keeps your registration, its payment and the league’s emails.', { platform: await platformName() })}</p>
              <ButtonLink href={`${env.appUrl}${back}`} variant="accent" icon={<ChevronRight />}>{t('Go to the form')}</ButtonLink>
            </CardBody>
          </Card>
        )}
        {takes && !demo && !viewer && site.mode !== 'domain' && (
          <Card>
            <CardBody className="space-y-3">
              <p className="font-semibold text-slate-900">{t('Sign in to register')}</p>
              <p className="text-sm text-slate-600">{t('Your account keeps your registration, its payment and the league’s emails in one place. It takes a minute to create one, and you come straight back here.')}</p>
              <div className="flex flex-wrap gap-2">
                <ButtonLink href={`${app}/login?next=${next}`} icon={<LogIn />}>{t('Sign in')}</ButtonLink>
                <ButtonLink href={`${app}/signup?next=${next}`} variant="secondary" icon={<UserPlus />}>{t('Create an account')}</ButtonLink>
              </div>
            </CardBody>
          </Card>
        )}
        {takes && (viewer || demo) && (
          <SignupForm
            action={signupAction.bind(null, league, form.id)}
            questions={form.questions}
            waivers={form.waivers.map(w => ({ id: w.id, title: w.title, html: renderMarkdown(w.body), required: w.required !== false }))}
            ageDay={day}
            ageDayText={siteDay(l, day, 'medium')}
            email={demo ? null : viewer?.email ?? null}
            leagueName={site.league.name}
            submitLabel={submitLabel}
            paying={paying}
            disabled={preview || demo}
          />
        )}
      </div>
    </Page>
  );
}
