// The league's registration forms on its website: the ones taking registrations now and the ones
// opening soon, each with its fee, closing date and spots left. On a team's website, the team's own.
import type { Metadata } from 'next';
import Link from 'next/link';
import { ChevronRight, ClipboardCheck } from 'lucide-react';
import { Page } from '@/components/site/Section';
import { Badge } from '@/components/ui/Badge';
import { Empty } from '@/components/ui/Empty';
import { PageHeader } from '@/components/ui/PageHeader';
import { siteT } from '@/lib/i18n/server';
import { href } from '@/lib/leagues';
import { siteForms } from '@/lib/registration/forms';
import { siteOr404 } from '@/lib/site/params';
import { teamName } from '@/lib/text';
import { feeWords, kindText, spotsWords, timingWords } from './words';

export async function generateMetadata({ params }: PageProps<'/[league]/register'>): Promise<Metadata> {
  const site = await siteOr404((await params).league);
  const t = await siteT(site.league);
  return { title: t('Register'), description: t('Register online for the {league}: seasons, tryouts and camps.', { league: site.league.name }) };
}

export default async function RegisterPage({ params }: PageProps<'/[league]/register'>) {
  const site = await siteOr404((await params).league);
  const t = await siteT(site.league);
  const tz = site.league.timezone;
  const now = new Date();
  const list = await siteForms(site.league.id, { teamId: site.teamId, now });
  return (
    <Page narrow>
      <PageHeader title={t('Register')} subtitle={t('Sign up online for the {league}’s seasons, tryouts and camps.', { league: site.league.name })} />
      {list.length === 0 ? (
        <Empty icon={<ClipboardCheck />} title={t('Registration isn’t open right now')}>
          {t('When the league opens registration for a season, a tryout or a camp, the form shows here.')}
        </Empty>
      ) : (
        <ul className="space-y-3">
          {list.map(({ form: f, state, team, spotsLeft }) => {
            const spots = spotsWords(t, spotsLeft);
            return (
              <li key={f.id}>
                <Link href={href(site, `/register/${f.slug}`)} className="card group flex items-center gap-4 p-4 transition-colors hover:border-brand/40 sm:p-5">
                  <div className="min-w-0 flex-1">
                    <p className="flex flex-wrap items-center gap-2">
                      <span className="font-display text-lg font-bold text-slate-900 group-hover:text-brand">{f.title}</span>
                      <Badge tone={state === 'open' ? 'green' : 'blue'}>{state === 'open' ? t('Open|form') : t('Opens soon')}</Badge>
                      {spotsLeft === 0 && <Badge tone="purple">{t('Waiting list|signup')}</Badge>}
                    </p>
                    <p className="mt-0.5 text-sm text-slate-500">
                      {[kindText(t, f.kind), team && !site.teamId ? teamName(team) : null, feeWords(t, f.fee, f.currency), timingWords(t, f, tz, now), state === 'open' ? spots : null].filter(Boolean).join(' · ')}
                    </p>
                  </div>
                  <ChevronRight className="size-5 shrink-0 text-slate-400 group-hover:text-brand" aria-hidden />
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </Page>
  );
}
