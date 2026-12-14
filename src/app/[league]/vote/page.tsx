// The league's ballots fans vote on: the open ones first, then the ones coming up, then the closed
// ones (with their results when the league shows them).
import type { Metadata } from 'next';
import Link from 'next/link';
import { CalendarClock, ChevronRight, Vote } from 'lucide-react';
import { Page, SectionTitle } from '@/components/site/Section';
import { buttonClass } from '@/components/ui/Button';
import { Empty } from '@/components/ui/Empty';
import { PageHeader } from '@/components/ui/PageHeader';
import { siteT } from '@/lib/i18n/server';
import { href } from '@/lib/leagues';
import { ballotState, resultsPublic, siteBallots, type SiteBallot } from '@/lib/site/ballots';
import { siteOr404 } from '@/lib/site/params';
import { truncate } from '@/lib/text';
import { ballotWhenText, howOften } from './words';

export async function generateMetadata({ params }: PageProps<'/[league]/vote'>): Promise<Metadata> {
  const site = await siteOr404((await params).league);
  const t = await siteT(site.league);
  return { title: t('Vote|page'), description: t('Vote on the {league}’s ballots: pick your all-stars and more.', { league: site.league.name }) };
}

/** The intro's first lines as plain text, for the list. */
const plain = (md: string | null) => truncate(String(md ?? '').replace(/[#*_>`[\]!()-]+/g, ' ').replace(/\s+/g, ' ').trim(), 180);

export default async function VotePage({ params }: PageProps<'/[league]/vote'>) {
  const site = await siteOr404((await params).league);
  const { league } = site;
  const t = await siteT(league);
  const now = Date.now();
  const list = await siteBallots(league.id);
  const open = list.filter(b => ballotState(b, now) === 'open');
  const soon = list.filter(b => ballotState(b, now) === 'scheduled');
  const closed = list.filter(b => ballotState(b, now) === 'closed');
  const link = (b: SiteBallot) => href(site, `/vote/${b.slug}`);

  return (
    <Page>
      <PageHeader title={t('Vote|page')} subtitle={t('Have your say: pick the players you want. You need a free account to vote.')} />
      {list.length === 0 ? (
        <Empty icon={<Vote />} title={t('No votes right now')}>{t('When the league opens a ballot, like its all-star team, you can vote here.')}</Empty>
      ) : (
        <div className="space-y-10">
          {open.length > 0 && (
            <section aria-labelledby="open-title">
              <SectionTitle id="open-title" title={t('Open now|ballots')} />
              <ul className="grid gap-4 md:grid-cols-2">
                {open.map(b => (
                  <li key={b.id} className="card flex flex-col p-5">
                    <h3 className="font-display text-2xl font-extrabold uppercase leading-tight text-slate-900">
                      <Link href={link(b)} className="hover:underline">{b.title}</Link>
                    </h3>
                    <p className="mt-1 text-sm font-medium text-slate-600">{ballotWhenText(t, b, league.timezone, now)} · {howOften(t, b.daily)}</p>
                    {b.intro && <p className="mt-2 text-sm text-slate-600">{plain(b.intro)}</p>}
                    <div className="mt-auto pt-4">
                      <Link href={link(b)} className={buttonClass('primary', 'md')}>{t('Vote now')}</Link>
                    </div>
                  </li>
                ))}
              </ul>
            </section>
          )}
          {soon.length > 0 && (
            <section aria-labelledby="soon-title">
              <SectionTitle id="soon-title" title={t('Coming up')} />
              <ul className="divide-y divide-line overflow-hidden rounded-card border border-line bg-white">
                {soon.map(b => (
                  <li key={b.id} className="flex items-center gap-3 px-5 py-4">
                    <CalendarClock className="size-5 shrink-0 text-slate-400" aria-hidden />
                    <div className="min-w-0">
                      <p className="font-semibold text-slate-900">{b.title}</p>
                      <p className="text-sm text-slate-500">{ballotWhenText(t, b, league.timezone, now)}</p>
                    </div>
                  </li>
                ))}
              </ul>
            </section>
          )}
          {closed.length > 0 && (
            <section aria-labelledby="closed-title">
              <SectionTitle id="closed-title" title={t('Closed|ballots')} />
              <ul className="divide-y divide-line overflow-hidden rounded-card border border-line bg-white">
                {closed.map(b => (
                  <li key={b.id}>
                    <Link href={link(b)} className="flex items-center gap-3 px-5 py-4 hover:bg-slate-50">
                      <div className="min-w-0 flex-1">
                        <p className="font-semibold text-slate-900">{b.title}</p>
                        <p className="text-sm text-slate-500">{ballotWhenText(t, b, league.timezone, now)} · {resultsPublic(b, now) ? t('See the results') : t('The league announces the results')}</p>
                      </div>
                      <ChevronRight className="size-5 shrink-0 text-slate-400" aria-hidden />
                    </Link>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>
      )}
    </Page>
  );
}
