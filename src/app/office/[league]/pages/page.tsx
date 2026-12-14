// Pages & menu: the pages the league writes for its website (tickets, contact, code of conduct...)
// and the links its menu adds, in the order the menu lists them; the same for each team's website
// (?site=<team id>). Admins and editors.
import type { Metadata } from 'next';
import Link from 'next/link';
import { asc, eq } from 'drizzle-orm';
import { ArrowDown, ArrowUp, ExternalLink, FilePlus2, FileText, Link2, Trash2 } from 'lucide-react';
import { AutoSubmitSelect } from '@/components/office/client';
import { StateForm, TextField } from '@/components/people/form';
import { Badge } from '@/components/ui/Badge';
import { Button, ButtonLink } from '@/components/ui/Button';
import { Card, CardBody, CardHeader } from '@/components/ui/Card';
import { Empty } from '@/components/ui/Empty';
import { PageHeader } from '@/components/ui/PageHeader';
import { SubmitButton } from '@/components/ui/SubmitButton';
import { db } from '@/db';
import { teams } from '@/db/schema';
import { relativeTime } from '@/lib/dates';
import { contentOffice, idOf } from '@/lib/people/context';
import { officeLinks, officeMenu, officePages, siteCounts } from '@/lib/site/pages';
import { leagueUrl, teamSiteUrls } from '@/lib/site/teamsite';
import { addLink, deleteLink, moveMenuItem, saveLink } from './actions';

export const metadata: Metadata = { title: 'Pages & menu' };

export default async function PagesPage({ params, searchParams }: PageProps<'/office/[league]/pages'>) {
  const o = await contentOffice((await params).league);
  const sp = await searchParams;
  const leagueId = o.league.id;
  const teamRows = await db.select({ id: teams.id, slug: teams.slug, city: teams.city, name: teams.name, active: teams.active }).from(teams)
    .where(eq(teams.leagueId, leagueId)).orderBy(asc(teams.city), asc(teams.name));
  const counts = await siteCounts(leagueId);
  const asked = idOf(sp.site);
  const team = asked ? teamRows.find(t => t.id === asked) ?? null : null;
  const teamId = team?.id ?? null;
  const [pages, links, menu, address] = await Promise.all([
    officePages(leagueId, teamId),
    officeLinks(leagueId, teamId),
    officeMenu(leagueId, teamId),
    team ? teamSiteUrls(o.league).then(m => m.get(team.id)?.url ?? '') : leagueUrl(o.league),
  ]);
  const siteName = team ? `${team.city} ${team.name}`.trim() : o.league.name;
  const platformPath = team ? `/${o.league.slug}/sites/${team.slug}` : `/${o.league.slug}`;
  const newHref = `${o.base}/pages/new${teamId ? `?site=${teamId}` : ''}`;
  const french = o.league.settings?.languages?.switcher || o.league.settings?.languages?.default === 'fr';
  const countLabel = (id: number) => {
    const c = counts.get(id);
    return c && (c.pages || c.links) ? ` (${[c.pages && `${c.pages} page${c.pages === 1 ? '' : 's'}`, c.links && `${c.links} link${c.links === 1 ? '' : 's'}`].filter(Boolean).join(', ')})` : '';
  };

  return (
    <>
      <PageHeader
        title="Pages & menu"
        subtitle="Pages like tickets, contact and code of conduct, and links to other websites, for the league’s website and each team’s."
        actions={<ButtonLink href={newHref} icon={<FilePlus2 className="size-4" />}>New page</ButtonLink>}
      />

      <form method="get" action={`${o.base}/pages`} className="mb-6 flex flex-wrap items-center gap-2">
        <label htmlFor="site-pick" className="text-sm font-medium text-slate-700">Website</label>
        <AutoSubmitSelect id="site-pick" name="site" defaultValue={teamId ?? ''} className="w-auto min-w-0 max-w-full flex-1 sm:max-w-sm sm:flex-none">
          <option value="">{o.league.name} (the league’s website){countLabel(0)}</option>
          <optgroup label="Team websites">
            {teamRows.filter(t => t.active || counts.has(t.id)).map(t => <option key={t.id} value={t.id}>{`${t.city} ${t.name}`.trim()}{countLabel(t.id)}</option>)}
          </optgroup>
        </AutoSubmitSelect>
        <noscript><Button type="submit" variant="secondary" size="sm">Show</Button></noscript>
        {address && (
          <a href={address} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-sm font-medium text-brand hover:underline">
            {address.replace(/^https?:\/\//, '')} <ExternalLink className="size-3.5" aria-hidden />
          </a>
        )}
      </form>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1fr)_24rem]">
        <Card className="min-w-0 self-start">
          <CardHeader title="Pages" subtitle={`On ${siteName}’s website, at ${address.replace(/^https?:\/\//, '') || platformPath}/p/…`} />
          {pages.length === 0 ? (
            <Empty className="py-12" icon={<FileText />} title="No pages yet"
              action={<ButtonLink href={newHref} icon={<FilePlus2 className="size-4" />}>Write the first page</ButtonLink>}>
              Tickets, contact details, a code of conduct, a sponsorship package: anything the website’s other sections don’t cover.
            </Empty>
          ) : (
            <ul className="divide-y divide-slate-100">
              {pages.map(p => (
                <li key={p.id} className="flex items-start gap-3 px-4 py-3 sm:px-5">
                  <FileText className="mt-1 size-4 shrink-0 text-slate-400" aria-hidden />
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      {p.status === 'published' ? <Badge tone="green">Published</Badge> : <Badge>Draft</Badge>}
                      {p.menu ? <Badge tone="blue">In the menu</Badge> : <Badge>Not in the menu</Badge>}
                      {p.hasFrench && <Badge tone="purple">French</Badge>}
                    </div>
                    <Link href={`${o.base}/pages/${p.id}`} className="mt-1 block font-semibold text-slate-900 hover:text-brand hover:underline">{p.title}</Link>
                    <p className="mt-0.5 text-xs text-slate-500">
                      /p/{p.slug} · {p.words === 1 ? '1 word' : `${p.words.toLocaleString('en-CA')} words`} · changed {relativeTime(p.updatedAt)}
                    </p>
                  </div>
                  {p.status === 'published' && (
                    <a href={`${platformPath}/p/${p.slug}`} target="_blank" rel="noopener noreferrer" className="shrink-0 text-sm font-medium text-brand hover:underline">
                      View<span className="sr-only"> {p.title} on the website</span>
                    </a>
                  )}
                </li>
              ))}
            </ul>
          )}
        </Card>

        <div className="min-w-0 space-y-6">
          <Card>
            <CardHeader title="Menu" subtitle="After the website’s own sections (scores, standings…), in this order. The footer lists them too." />
            {menu.length === 0 ? (
              <p className="px-5 py-6 text-sm text-slate-500">Nothing added to the menu yet. Pages set to show in the menu and the links below appear here.</p>
            ) : (
              <ol className="divide-y divide-slate-100">
                {menu.map((e, i) => {
                  const link = e.kind === 'link' ? links.find(l => l.id === e.id) : null;
                  return (
                    <li key={e.key} className="px-4 py-2.5 sm:px-5">
                      <div className="flex items-center gap-2">
                        {e.kind === 'page' ? <FileText className="size-4 shrink-0 text-slate-400" aria-hidden /> : <Link2 className="size-4 shrink-0 text-slate-400" aria-hidden />}
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-sm font-semibold text-slate-900">{e.label}</p>
                          <p className="truncate text-xs text-slate-500">
                            {e.kind === 'page' ? (e.status === 'published' ? `Page · /p/${e.slug}` : 'Page · a draft, not shown yet') : e.url?.replace(/^https?:\/\//, '')}
                          </p>
                        </div>
                        <form action={moveMenuItem.bind(null, o.league.slug, teamId, e.key, 'up')}>
                          <SubmitButton variant="ghost" size="xs" disabled={i === 0} aria-label={`Move ${e.label} up`} title="Move up" icon={<ArrowUp className="size-4" />} />
                        </form>
                        <form action={moveMenuItem.bind(null, o.league.slug, teamId, e.key, 'down')}>
                          <SubmitButton variant="ghost" size="xs" disabled={i === menu.length - 1} aria-label={`Move ${e.label} down`} title="Move down" icon={<ArrowDown className="size-4" />} />
                        </form>
                      </div>
                      {link && (
                        <details className="group mt-1 pl-6">
                          <summary className="inline-block cursor-pointer text-xs font-semibold text-brand hover:underline">
                            <span className="group-open:hidden">Edit link</span><span className="hidden group-open:inline">Close</span>
                          </summary>
                          <div className="mt-2 rounded-lg border border-slate-200 bg-slate-50/60 p-3">
                            <StateForm action={saveLink.bind(null, o.league.slug, link.id)} fieldPrefix={`l${link.id}-`} className="space-y-3">
                              <TextField name="label" label="Label" value={link.label} maxLength={60} required />
                              {(french || link.labelFr) && <TextField name="labelFr" label="French label" value={link.labelFr} maxLength={60} lang="fr" />}
                              <TextField name="url" label="Web address" value={link.url} maxLength={500} type="url" inputMode="url" required />
                              <SubmitButton size="sm" pendingText="Saving…">Save link</SubmitButton>
                            </StateForm>
                            <form action={deleteLink.bind(null, o.league.slug, link.id)} className="mt-3 border-t border-slate-200 pt-3">
                              <SubmitButton variant="ghost" size="sm" className="text-red-700 hover:bg-red-50" icon={<Trash2 className="size-4" />} confirm={`Take “${link.label}” off the menu?`}>
                                Delete link
                              </SubmitButton>
                            </form>
                          </div>
                        </details>
                      )}
                    </li>
                  );
                })}
              </ol>
            )}
          </Card>

          <Card>
            <CardHeader title="Add a link" subtitle="To another website: the ticket seller, the store, a registration form." />
            <CardBody>
              <StateForm action={addLink.bind(null, o.league.slug, teamId)} fieldPrefix="new-link-" className="space-y-4">
                <TextField name="label" label="Label" maxLength={60} required placeholder="Tickets" />
                {french && <TextField name="labelFr" label="French label" maxLength={60} placeholder="Billets" lang="fr" />}
                <TextField name="url" label="Web address" maxLength={500} type="url" inputMode="url" required placeholder="https://tickets.example.com" />
                <SubmitButton pendingText="Adding…" icon={<Link2 className="size-4" />}>Add to the menu</SubmitButton>
              </StateForm>
            </CardBody>
          </Card>
        </div>
      </div>
    </>
  );
}
