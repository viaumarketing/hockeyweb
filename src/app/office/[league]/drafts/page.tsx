// The league's drafts: the league office sets them up and runs them; team managers open the draft
// room to make their picks.
import type { Metadata } from 'next';
import Link from 'next/link';
import { ExternalLink, ListOrdered, Plus, Radio, Settings2 } from 'lucide-react';
import { Badge } from '@/components/ui/Badge';
import { ButtonLink } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { Empty } from '@/components/ui/Empty';
import { PageHeader } from '@/components/ui/PageHeader';
import { formatStamp } from '@/lib/dates';
import { DRAFT_STATUS, DRAFT_TONE } from '@/lib/draft/logic';
import { leagueDrafts } from '@/lib/draft/read';
import { leagueAbsoluteUrl } from '@/lib/leagues';
import { officeTeams } from '@/lib/office/context';

export const metadata: Metadata = { title: 'Draft' };

export default async function DraftsOfficePage({ params }: PageProps<'/office/[league]/drafts'>) {
  const o = await officeTeams((await params).league);
  const list = await leagueDrafts(o.league.id);
  const links = await Promise.all(list.map(d => (d.public ? leagueAbsoluteUrl(o.league, `/draft/${d.slug}`) : null)));
  return (
    <>
      <PageHeader
        title="Draft"
        subtitle="Run your draft live. Teams sign in and open the draft room: they see who is on the clock, and when it’s their turn they enter their pick. Fans follow every pick live on the website."
        actions={o.isAdmin ? <ButtonLink href={`${o.base}/drafts/new`} icon={<Plus />}>New draft</ButtonLink> : undefined}
      />
      {list.length === 0 ? (
        <Card>
          <Empty
            className="py-12"
            icon={<ListOrdered />}
            title="No drafts yet"
            action={o.isAdmin ? <ButtonLink href={`${o.base}/drafts/new`} icon={<Plus />}>Set up a draft</ButtonLink> : undefined}
          >
            {o.isAdmin ? 'Set up the order, add your prospects, and run the draft from here.' : 'When the league sets up a draft, it appears here.'}
          </Empty>
        </Card>
      ) : (
        <ul className="space-y-3">
          {list.map((d, i) => (
            <li key={d.id}>
              <Card className="flex flex-wrap items-center gap-x-5 gap-y-3 p-4 sm:p-5">
                <div className="min-w-0 flex-1">
                  <p className="flex flex-wrap items-center gap-2">
                    <Link href={`${o.base}/drafts/${d.id}/room`} className="font-display text-lg font-bold text-slate-900 hover:text-brand">{d.name}</Link>
                    <Badge tone={DRAFT_TONE[d.status]}>{DRAFT_STATUS[d.status] ?? d.status}</Badge>
                    {!d.public && <Badge>Not on the website</Badge>}
                  </p>
                  <p className="mt-0.5 text-sm text-slate-500">
                    {[
                      d.draftAt ? formatStamp(d.draftAt, o.league.timezone) : 'Date to be announced',
                      `${d.rounds} round${d.rounds === 1 ? '' : 's'}`,
                      d.picks ? `${d.made} of ${d.picks} picks made` : 'No picks yet',
                    ].join(' · ')}
                  </p>
                </div>
                <div className="flex flex-wrap gap-2">
                  {o.isAdmin && <ButtonLink href={`${o.base}/drafts/${d.id}`} variant="secondary" size="sm" icon={<Settings2 />}>Set up</ButtonLink>}
                  <ButtonLink href={`${o.base}/drafts/${d.id}/room`} variant={d.status === 'live' ? 'primary' : 'secondary'} size="sm" icon={<Radio />}>Draft room</ButtonLink>
                  {links[i] && <ButtonLink href={links[i]!} variant="ghost" size="sm" icon={<ExternalLink />} target="_blank" rel="noopener">Public board</ButtonLink>}
                </div>
              </Card>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
