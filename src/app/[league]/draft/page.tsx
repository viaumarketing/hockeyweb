// The league's drafts on its website. With one draft, its board opens straight away.
import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { ChevronRight, ListOrdered } from 'lucide-react';
import { Page } from '@/components/site/Section';
import { Badge } from '@/components/ui/Badge';
import { Empty } from '@/components/ui/Empty';
import { PageHeader } from '@/components/ui/PageHeader';
import { DRAFT_STATUS, DRAFT_TONE } from '@/lib/draft/logic';
import { leagueDrafts } from '@/lib/draft/read';
import { siteStamp } from '@/lib/i18n/format';
import { siteT } from '@/lib/i18n/server';
import { href } from '@/lib/leagues';
import { siteOr404 } from '@/lib/site/params';

export async function generateMetadata({ params }: PageProps<'/[league]/draft'>): Promise<Metadata> {
  const site = await siteOr404((await params).league);
  const t = await siteT(site.league);
  return { title: t('Draft'), description: t('Follow the {league} draft pick by pick.', { league: site.league.name }) };
}

export default async function DraftsPage({ params }: PageProps<'/[league]/draft'>) {
  const site = await siteOr404((await params).league);
  const list = await leagueDrafts(site.league.id, { publicOnly: true });
  if (list.length === 1) redirect(href(site, `/draft/${list[0].slug}`));
  const t = await siteT(site.league);
  return (
    <Page narrow>
      <PageHeader title={t('Draft')} subtitle={t('Follow every pick live as it happens.')} />
      {list.length === 0 ? (
        <Empty icon={<ListOrdered />} title={t('No drafts yet')}>{t('No drafts have been announced yet.')}</Empty>
      ) : (
        <ul className="space-y-3">
          {list.map(d => (
            <li key={d.id}>
              <Link href={href(site, `/draft/${d.slug}`)} className="card group flex items-center gap-4 p-4 transition-colors hover:border-brand/40 sm:p-5">
                <div className="min-w-0 flex-1">
                  <p className="flex flex-wrap items-center gap-2">
                    <span className="font-display text-lg font-bold text-slate-900 group-hover:text-brand">{d.name}</span>
                    <Badge tone={DRAFT_TONE[d.status]}>{d.status === 'setup' ? t('Coming up') : t(`${DRAFT_STATUS[d.status] ?? d.status}|draft`)}</Badge>
                  </p>
                  <p className="mt-0.5 text-sm text-slate-500">
                    {[
                      d.draftAt ? siteStamp(t.locale, d.draftAt, site.league.timezone) : d.status === 'setup' ? t('Date to be announced') : null,
                      t.n(d.rounds, '{n} round', '{n} rounds'),
                      d.made ? t.n(d.made, '{n} player drafted', '{n} players drafted') : null,
                    ].filter(Boolean).join(' · ')}
                  </p>
                </div>
                <ChevronRight className="size-5 shrink-0 text-slate-400 group-hover:text-brand" aria-hidden />
              </Link>
            </li>
          ))}
        </ul>
      )}
    </Page>
  );
}
