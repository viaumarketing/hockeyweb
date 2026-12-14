// A draft's board on the league's website: who is on the clock and the pick clock, who is up next,
// the last picks, and every pick by round or by team. It updates by itself while the draft runs.
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { ClockPanel, DraftBoard, RecentPicks } from '@/components/draft/Board';
import { LiveRefresh } from '@/components/live/LiveRefresh';
import { Page } from '@/components/site/Section';
import { Badge, LiveDot } from '@/components/ui/Badge';
import { PageHeader } from '@/components/ui/PageHeader';
import { TabLinks } from '@/components/ui/Tabs';
import { DRAFT_STATUS, DRAFT_TONE, ORDER_TEXT } from '@/lib/draft/logic';
import { draftBoard, findDraft, leagueDrafts } from '@/lib/draft/read';
import { siteStamp } from '@/lib/i18n/format';
import { siteT } from '@/lib/i18n/server';
import { href } from '@/lib/leagues';
import { one, siteOr404 } from '@/lib/site/params';

export async function generateMetadata({ params }: PageProps<'/[league]/draft/[id]'>): Promise<Metadata> {
  const { league, id } = await params;
  const site = await siteOr404(league);
  const d = await findDraft(site.league.id, id, { publicOnly: true });
  const t = await siteT(site.league);
  if (!d) return { title: t('Draft') };
  return { title: d.name, description: t('Every pick of the {league} {draft}, live.', { league: site.league.name, draft: d.name }) };
}

export default async function DraftBoardPage({ params, searchParams }: PageProps<'/[league]/draft/[id]'>) {
  const [{ league, id }, sp] = await Promise.all([params, searchParams]);
  const site = await siteOr404(league);
  const d = await findDraft(site.league.id, id, { publicOnly: true });
  if (!d) notFound();
  const t = await siteT(site.league);
  const view = one(sp.view) === 'team' ? 'team' : 'round';
  const [board, others] = await Promise.all([draftBoard(d), leagueDrafts(site.league.id, { publicOnly: true })]);
  const base = href(site, `/draft/${d.slug}`);
  const running = d.status === 'live' || d.status === 'paused';
  const when = d.draftAt ? siteStamp(t.locale, d.draftAt, site.league.timezone) : d.status === 'setup' ? t('Date to be announced') : null;
  return (
    <Page>
      <PageHeader
        title={d.name}
        subtitle={[when, ORDER_TEXT[d.orderType] ? t(ORDER_TEXT[d.orderType]) : null, t.n(d.rounds, '{n} round', '{n} rounds')].filter(Boolean).join(' · ')}
        crumbs={others.length > 1 ? [{ href: href(site, '/draft'), label: t('Draft') }, { label: d.name }] : undefined}
        eyebrow={(
          <Badge tone={DRAFT_TONE[d.status]}>
            {d.status === 'live' && <LiveDot className="mr-1" />}
            {d.status === 'setup' ? t('Coming up') : t(`${DRAFT_STATUS[d.status] ?? d.status}|draft`)}
          </Badge>
        )}
      />
      {d.status !== 'complete' && <LiveRefresh topics={[`draft:${d.id}`]} events={['draft']} fallbackSec={running ? 30 : 300} />}
      {d.description && <p className="mb-6 max-w-3xl whitespace-pre-line text-sm text-slate-700">{d.description}</p>}

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <ClockPanel board={board} t={t} />
        <RecentPicks board={board} playerHref={pid => href(site, `/players/${pid}`)} t={t} />
      </div>

      <TabLinks
        className="mb-4 mt-8"
        items={[
          { href: base, label: t('By round'), active: view === 'round' },
          { href: `${base}?view=team`, label: t('By team'), active: view === 'team' },
        ]}
      />
      <DraftBoard board={board} view={view} playerHref={pid => href(site, `/players/${pid}`)} t={t} />
    </Page>
  );
}
