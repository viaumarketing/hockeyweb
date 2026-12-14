// A ballot fans vote on: pick the right number of players in each group, from player cards, and
// send it (an account is needed). Then a thank-you that says when they can vote again, and the
// results when the ballot shows them. The league's office can look at a draft before opening it.
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { headers } from 'next/headers';
import { Users } from 'lucide-react';
import { BallotPicker, type PickerGroup } from '@/components/site/BallotPicker';
import { BallotResults } from '@/components/site/BallotResults';
import { Page } from '@/components/site/Section';
import { Card, CardBody } from '@/components/ui/Card';
import { Empty } from '@/components/ui/Empty';
import { Notice } from '@/components/ui/Notice';
import { PageHeader } from '@/components/ui/PageHeader';
import { getViewer } from '@/lib/auth/viewer';
import { todayIn } from '@/lib/dates';
import { env } from '@/lib/env';
import { siteStamp } from '@/lib/i18n/format';
import { siteT } from '@/lib/i18n/server';
import { href } from '@/lib/leagues';
import { renderMarkdown } from '@/lib/markdown';
import { canManageContent } from '@/lib/people/context';
import {
  ballotBySlug, ballotChoices, ballotPeople, ballotState, ballotTotals, mayVote, myBallotDays, nextVoteAt, picksNeeded, rankResults, resultsPublic,
} from '@/lib/site/ballots';
import { siteOr404 } from '@/lib/site/params';
import { truncate } from '@/lib/text';
import { castBallot } from '../actions';
import { ballotWhenText, howOften } from '../words';

export async function generateMetadata({ params }: PageProps<'/[league]/vote/[slug]'>): Promise<Metadata> {
  const { league: seg, slug } = await params;
  const site = await siteOr404(seg);
  const b = await ballotBySlug(site.league.id, slug);
  const t = await siteT(site.league);
  if (!b || b.status === 'draft') return { title: t('Vote|page') };
  const about = truncate(String(b.intro ?? '').replace(/[#*_>`[\]!()]+/g, ' ').replace(/\s+/g, ' ').trim(), 160);
  return { title: b.title, description: about || t('Vote on the {league}’s {ballot}.', { league: site.league.name, ballot: b.title }) };
}

export default async function BallotPage({ params }: PageProps<'/[league]/vote/[slug]'>) {
  const { league: seg, slug } = await params;
  const site = await siteOr404(seg);
  const { league } = site;
  const b = await ballotBySlug(league.id, slug);
  if (!b) notFound();
  const t = await siteT(league);
  const l = t.locale;
  // custom domains don't share the platform's sign-in cookie
  const viewer = site.mode === 'domain' ? null : await getViewer();
  const office = canManageContent(viewer, league.id);
  const now = Date.now();
  const state = ballotState(b, now);
  if (state === 'draft' && !office) notFound();
  const tz = league.timezone;
  const showResults = resultsPublic(b, now) || (office && state === 'draft');
  const days = viewer ? await myBallotDays(b.id, viewer.id) : [];
  const canVote = mayVote(b, days, todayIn(tz, now));
  const voted = !!viewer && state === 'open' && !canVote;
  const playerHref = (id: number) => href(site, `/players/${id}`);
  const [choices, totals, who] = await Promise.all([
    state === 'open' || state === 'draft' ? ballotChoices(league, b) : Promise.resolve(new Map()),
    showResults ? ballotTotals(b.id) : Promise.resolve(null),
    showResults ? ballotPeople(league, b) : Promise.resolve(null),
  ]);
  const groups: PickerGroup[] = b.groups.map(g => {
    const list = choices.get(g.id) ?? [];
    return { id: g.id, label: g.label, need: picksNeeded(g, list.length), candidates: list };
  }).filter(g => g.need > 0);

  let blocked: { text: string; href: string; label: string } | null = null;
  if (state === 'draft') blocked = { text: t('Fans can vote once the ballot is open.'), href: `/office/${league.slug}/voting/${b.id}`, label: t('Open it in the office') };
  else if (site.mode === 'domain') blocked = { text: t('Ballots are sent from the league’s page on the main site, where you sign in.'), href: `${env.appUrl}/${encodeURIComponent(league.slug)}/vote/${b.slug}`, label: t('Vote on the main site') };
  else if (!viewer) {
    const path = (await headers()).get('x-hw-path') || '/';
    const back = site.mode === 'path' ? path : `/${league.slug}${path === '/' ? '' : path}`;
    blocked = { text: t('Sign in, or make a free account, to send your ballot.'), href: `/login?next=${encodeURIComponent(back)}`, label: t('Sign in to vote') };
  } else if (!viewer.emailVerified) {
    blocked = { text: t('Confirm your email address to vote: open the link we sent you, or send a new one.'), href: site.mode === 'path' ? '/account' : `${env.appUrl}/account`, label: t('Go to your account') };
  }

  const next = voted ? nextVoteAt(b, tz, now) : null;
  const ranked = totals && who ? rankResults(b.groups, totals.counts, totals.ballots, (x, y) => (who(x)?.lastName ?? '').localeCompare(who(y)?.lastName ?? '')) : null;
  const later = b.results === 'office' ? t('The league announces the results.') : b.results === 'after' ? t('The results show here when voting closes.') : null;

  return (
    <Page>
      <PageHeader
        title={b.title}
        crumbs={[{ href: href(site, '/vote'), label: t('Vote|page') }, { label: b.title }]}
        subtitle={state === 'draft' ? undefined : `${ballotWhenText(t, b, tz, now)} · ${howOften(t, b.daily)}`}
      />
      {state === 'draft' && <Notice tone="warning" className="mb-6" title={t('This ballot is a draft')}>{t('Only the league’s office sees this page. Open it in the office when it’s ready for fans.')}</Notice>}
      {b.intro && <div className="prose-hw mb-8 max-w-3xl" dangerouslySetInnerHTML={{ __html: renderMarkdown(b.intro) }} />}

      {state === 'scheduled' && <Notice tone="info" className="mb-8" title={t('Voting opens {when}', { when: siteStamp(l, b.opensAt, tz) })}>{t('Come back then to pick your players.')}</Notice>}
      {state === 'closed' && <Notice tone="info" className="mb-8" title={t('Voting is closed')}>{showResults ? t('Thanks to everyone who voted. Here are the results.') : later ?? t('Thanks to everyone who voted.')}</Notice>}

      {voted && (
        <Card className="mb-8">
          <CardBody>
            <p className="font-display text-2xl font-extrabold uppercase leading-tight text-slate-900">{t('Thanks for voting')}</p>
            <p className="mt-1 text-slate-700">
              {b.daily ? (next ? t('You can vote again from {when}.', { when: siteStamp(l, next, tz) }) : t('Voting closes before you can vote again: your last ballot is in.')) : t('One ballot for each fan: yours is in.')}
              {!showResults && later ? ` ${later}` : ''}
            </p>
          </CardBody>
        </Card>
      )}

      {(state === 'open' || state === 'draft') && !voted && (
        groups.length
          ? <div className="mb-10"><BallotPicker action={castBallot.bind(null, league.slug, b.id)} groups={groups} blocked={blocked} /></div>
          : <Empty className="mb-10" icon={<Users />} title={t('No players on this ballot yet')}>{t('The league is still choosing who you can vote for. Come back soon.')}</Empty>
      )}

      {showResults && totals && ranked && who && (
        totals.ballots > 0
          ? <BallotResults groups={b.groups} ranked={ranked} who={who} ballots={totals.ballots} closed={state === 'closed'} playerHref={playerHref} />
          : state !== 'draft' && <p className="text-sm text-slate-500">{t('No ballots cast yet: the results show here as fans vote.')}</p>
      )}
    </Page>
  );
}
