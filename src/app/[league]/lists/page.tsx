// The player lists the league publishes: protected and affiliate players for every team.
import type { Metadata } from 'next';
import Link from 'next/link';
import { ListChecks } from 'lucide-react';
import { Page } from '@/components/site/Section';
import { Empty } from '@/components/ui/Empty';
import { PageHeader } from '@/components/ui/PageHeader';
import { href } from '@/lib/leagues';
import { publicLists } from '@/lib/site/lists';
import { siteOr404 } from '@/lib/site/params';

export async function generateMetadata({ params }: PageProps<'/[league]/lists'>): Promise<Metadata> {
  const site = await siteOr404((await params).league);
  return { title: 'Player lists', description: `Protected and affiliate players for every team of the ${site.league.name}.` };
}

export default async function ListsPage({ params }: PageProps<'/[league]/lists'>) {
  const site = await siteOr404((await params).league);
  const lists = await publicLists(site.league.id);
  return (
    <Page>
      <PageHeader eyebrow={site.league.shortName || site.league.name} title="Player lists" subtitle="Protected and affiliate players for every team." />
      {lists.length === 0 ? (
        <Empty icon={<ListChecks />} title="No lists are published yet" />
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {lists.map(l => (
            <Link key={l.id} href={href(site, `/lists/${l.slug}`)} className="card group block p-5 transition-shadow hover:shadow-lift">
              <h2 className="font-display text-xl font-bold uppercase tracking-wide text-slate-900 group-hover:underline">{l.name}</h2>
              <p className="mt-0.5 text-sm text-slate-500">{l.total} player{l.total === 1 ? '' : 's'}{l.maxSize ? ` · up to ${l.maxSize} per team` : ''}</p>
              {l.description && <p className="mt-2 line-clamp-3 text-sm text-slate-600">{l.description}</p>}
            </Link>
          ))}
        </div>
      )}
    </Page>
  );
}
