// A new draft (league admins). Its order starts from the standings of its season.
import type { Metadata } from 'next';
import { DraftForm } from '@/components/draft/DraftForm';
import { PageHeader } from '@/components/ui/PageHeader';
import { getCurrentSeason, listSeasons } from '@/lib/leagues';
import { officeAdmin } from '@/lib/office/context';
import { leagueLists } from '@/lib/people/lists';
import { createDraftAction } from '../actions';

export const metadata: Metadata = { title: 'New draft' };

export default async function NewDraftPage({ params }: PageProps<'/office/[league]/drafts/new'>) {
  const o = await officeAdmin((await params).league);
  const [seasons, current, lists] = await Promise.all([listSeasons(o.league.id), getCurrentSeason(o.league.id), leagueLists(o.league.id)]);
  return (
    <>
      <PageHeader
        title="New draft"
        subtitle="Name it and choose how it runs. Next you’ll check the order and add your prospects."
        crumbs={[{ href: `${o.base}/drafts`, label: 'Draft' }, { label: 'New draft' }]}
      />
      <DraftForm
        action={createDraftAction.bind(null, o.league.slug)}
        seasons={seasons}
        lists={lists}
        tz={o.league.timezone}
        sitePath={`/${o.league.slug}/draft/`}
        defaultSeasonId={current?.id ?? null}
        defaultListId={lists.find(l => l.kind === 'protected')?.id ?? null}
      />
    </>
  );
}
