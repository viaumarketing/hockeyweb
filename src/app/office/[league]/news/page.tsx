import type { Metadata } from 'next';
import Link from 'next/link';
import { and, asc, count, desc, eq, ilike, inArray, isNull, lte, gt, or, sql, type SQL } from 'drizzle-orm';
import { Newspaper, PenSquare, Pin, Search } from 'lucide-react';
import { SectionTabs } from '@/components/people/SectionTabs';
import { Badge } from '@/components/ui/Badge';
import { Button, ButtonLink } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { Empty } from '@/components/ui/Empty';
import { Input, Select } from '@/components/ui/Field';
import { PageHeader } from '@/components/ui/PageHeader';
import { SubmitButton } from '@/components/ui/SubmitButton';
import { db } from '@/db';
import { news, teams } from '@/db/schema';
import { managedTeamIds } from '@/lib/auth/permissions';
import { formatStamp, relativeTime } from '@/lib/dates';
import { editsAllNews, newsOffice } from '@/lib/people/context';
import { newsState } from '@/lib/people/news-status';
import { storyImage } from '@/lib/site/story-image';
import { togglePinned } from './actions';

export const metadata: Metadata = { title: 'News' };

const PAGE = 40;
const TABS = ['all', 'draft', 'scheduled', 'published'] as const;
type Tab = (typeof TABS)[number];

export default async function NewsPage({ params, searchParams }: PageProps<'/office/[league]/news'>) {
  const o = await newsOffice((await params).league);
  const sp = await searchParams;
  const leagueId = o.league.id;
  const all = editsAllNews(o.viewer, leagueId);
  const mine = managedTeamIds(o.viewer, leagueId);
  const tab: Tab = TABS.includes(sp.tab as Tab) ? (sp.tab as Tab) : 'all';
  const team = typeof sp.team === 'string' ? sp.team : '';
  const q = typeof sp.q === 'string' ? sp.q.trim().slice(0, 80) : '';
  // recaps only (the game recaps the site writes), or the other stories only
  const kind = sp.kind === 'recap' || sp.kind === 'story' ? sp.kind : '';
  const page = Math.max(1, Math.min(500, Number(sp.page) || 1));

  const teamRows = await db.select({ id: teams.id, city: teams.city, name: teams.name, abbr: teams.abbr }).from(teams)
    .where(eq(teams.leagueId, leagueId)).orderBy(asc(teams.city), asc(teams.name));
  const teamName = new Map(teamRows.map(t => [t.id, `${t.city || ''} ${t.name}`.trim()]));

  // what this person may see, then the filters they picked
  const base: SQL[] = [eq(news.leagueId, leagueId)];
  if (!all) base.push(mine.length ? inArray(news.teamId, mine) : sql`false`);
  if (team === 'league') base.push(isNull(news.teamId));
  else if (/^\d+$/.test(team)) base.push(eq(news.teamId, Number(team)));
  if (kind) base.push(eq(news.kind, kind));
  if (q) {
    const like = `%${q.replace(/[%_\\]/g, m => `\\${m}`)}%`;
    base.push(or(ilike(news.title, like), ilike(news.summary, like))!);
  }
  const isDraft = or(eq(news.status, 'draft'), isNull(news.publishedAt))!;
  const isScheduled = and(eq(news.status, 'published'), gt(news.publishedAt, sql`now()`))!;
  const isPublished = and(eq(news.status, 'published'), lte(news.publishedAt, sql`now()`))!;
  const tabWhere: Record<Tab, SQL | undefined> = { all: undefined, draft: isDraft, scheduled: isScheduled, published: isPublished };

  const [[counts], rows] = await Promise.all([
    db.select({
      all: count(),
      draft: sql<number>`count(*) filter (where ${isDraft})`.mapWith(Number),
      scheduled: sql<number>`count(*) filter (where ${isScheduled})`.mapWith(Number),
      published: sql<number>`count(*) filter (where ${isPublished})`.mapWith(Number),
    }).from(news).where(and(...base)),
    db.select({
      id: news.id, title: news.title, summary: news.summary, status: news.status, publishedAt: news.publishedAt, kind: news.kind,
      featured: news.featured, teamId: news.teamId, author: news.author, imageKey: news.imageKey, updatedAt: news.updatedAt, slug: news.slug,
      gameId: news.gameId,
    }).from(news).where(and(...base, tabWhere[tab]))
      .orderBy(desc(sql`coalesce(${news.publishedAt}, ${news.updatedAt})`), desc(news.id))
      .limit(PAGE + 1).offset((page - 1) * PAGE),
  ]);
  const more = rows.length > PAGE;
  const list = rows.slice(0, PAGE);

  const link = (p: Record<string, string | number | undefined>) => {
    const u = new URLSearchParams();
    const merged = { tab, team, q, kind, ...p };
    for (const [k, v] of Object.entries(merged)) if (v && !(k === 'tab' && v === 'all') && !(k === 'page' && String(v) === '1')) u.set(k, String(v));
    const s = u.toString();
    return `${o.base}/news${s ? `?${s}` : ''}`;
  };
  const tabs = [
    { key: 'all', label: 'All', count: counts.all },
    { key: 'draft', label: 'Drafts', count: counts.draft },
    { key: 'scheduled', label: 'Scheduled', count: counts.scheduled },
    { key: 'published', label: 'Published', count: counts.published },
  ].map(t => ({ ...t, href: link({ tab: t.key, page: undefined }) }));
  const filtered = !!(team || q || kind);

  return (
    <>
      <PageHeader
        title="News"
        subtitle={all ? 'Stories for the league site and the team pages, game recaps included.' : 'Your team’s stories, shown on its page and in the league’s news.'}
        actions={<ButtonLink href={`${o.base}/news/new`} icon={<PenSquare className="size-4" />}>Write a story</ButtonLink>}
      />
      <SectionTabs tabs={tabs} active={tab} />

      <form className="mb-4 flex flex-wrap items-center gap-2" action={`${o.base}/news`}>
        {tab !== 'all' && <input type="hidden" name="tab" value={tab} />}
        <div className="relative w-full sm:w-auto sm:min-w-0 sm:max-w-xs sm:flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-slate-400" aria-hidden />
          <Input name="q" defaultValue={q} placeholder="Search headlines" aria-label="Search headlines" className="pl-9" />
        </div>
        {(all || mine.length > 1) && (
          <Select name="team" defaultValue={team} aria-label="Team" className="w-auto min-w-0 flex-1 sm:max-w-56 sm:flex-none">
            <option value="">{all ? 'Every story' : 'All my teams'}</option>
            {all && <option value="league">League stories (no team)</option>}
            {teamRows.filter(t => all || mine.includes(t.id)).map(t => <option key={t.id} value={t.id}>{teamName.get(t.id)}</option>)}
          </Select>
        )}
        <Select name="kind" defaultValue={kind} aria-label="Kind of story" className="w-auto min-w-0 flex-1 sm:max-w-44 sm:flex-none">
          <option value="">Stories and recaps</option>
          <option value="recap">Game recaps only</option>
          <option value="story">Stories only</option>
        </Select>
        <Button type="submit" variant="secondary">Show</Button>
        {filtered && <Link href={link({ team: '', q: '', kind: '', page: undefined })} className="text-sm font-medium text-slate-500 hover:text-slate-800">Clear</Link>}
      </form>

      <Card>
        {list.length === 0 ? (
          <Empty
            className="py-14"
            icon={<Newspaper />}
            title={filtered || tab !== 'all' ? 'No stories match' : 'No stories yet'}
            action={!filtered && tab === 'all' ? <ButtonLink href={`${o.base}/news/new`} icon={<PenSquare className="size-4" />}>Write the first story</ButtonLink> : undefined}
          >
            {filtered || tab !== 'all' ? 'Try another tab, team or search.' : 'Stories show in the league site’s news and on its home page.'}
          </Empty>
        ) : (
          <ul className="divide-y divide-slate-100">
            {list.map(n => {
              const st = newsState(n);
              const img = storyImage(n);
              return (
                <li key={n.id} className="flex items-start gap-3 px-4 py-3 sm:gap-4 sm:px-5">
                  <Link href={`${o.base}/news/${n.id}`} className="hidden shrink-0 sm:block" tabIndex={-1} aria-hidden>
                    {img
                      // eslint-disable-next-line @next/next/no-img-element
                      ? <img src={img} alt="" className="h-14 w-24 rounded-md bg-slate-100 object-cover" loading="lazy" />
                      : <span className="grid h-14 w-24 place-items-center rounded-md bg-slate-100 text-slate-300"><Newspaper className="size-5" /></span>}
                  </Link>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      {st === 'draft' && <Badge>Draft</Badge>}
                      {st === 'scheduled' && <Badge tone="amber">Scheduled · {formatStamp(n.publishedAt, o.league.timezone)}</Badge>}
                      {st === 'published' && <Badge tone="green">Published</Badge>}
                      {n.kind === 'recap' && <Badge tone="blue">Recap</Badge>}
                      {n.featured && <Badge tone="purple"><Pin className="size-3" /> Pinned</Badge>}
                      {n.teamId && <Badge tone="neutral">{teamName.get(n.teamId) ?? 'Team'}</Badge>}
                    </div>
                    <Link href={`${o.base}/news/${n.id}`} className="mt-1 block font-semibold text-slate-900 hover:text-brand hover:underline">{n.title}</Link>
                    {n.summary && <p className="mt-0.5 line-clamp-1 text-sm text-slate-600">{n.summary}</p>}
                    <p className="mt-1 text-xs text-slate-500">
                      {st === 'published' && n.publishedAt ? `Published ${relativeTime(n.publishedAt)}` : `Changed ${relativeTime(n.updatedAt)}`}
                      {n.author ? ` · ${n.author}` : ''}
                    </p>
                  </div>
                  {all && (
                    <form action={togglePinned.bind(null, o.league.slug, n.id)} className="shrink-0">
                      <SubmitButton variant="ghost" size="sm" aria-label={n.featured ? `Unpin ${n.title}` : `Pin ${n.title}`} title={n.featured ? 'Unpin' : 'Pin to the top'}
                        className={n.featured ? 'text-violet-600' : 'text-slate-400'} icon={<Pin className="size-4" />} />
                    </form>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </Card>
      {(page > 1 || more) && (
        <div className="mt-4 flex items-center justify-between text-sm">
          {page > 1 ? <Link className="font-medium text-brand hover:underline" href={link({ page: page - 1 })}>← Newer</Link> : <span />}
          {more && <Link className="font-medium text-brand hover:underline" href={link({ page: page + 1 })}>Older →</Link>}
        </div>
      )}
    </>
  );
}
