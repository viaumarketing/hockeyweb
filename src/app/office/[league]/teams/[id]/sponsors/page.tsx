// A team's sponsors: shown on the team's page and in its website's footer. Team managers keep
// their own team's list here; the league's own sponsors stay on the office's Sponsors page.
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { and, eq } from 'drizzle-orm';
import { ArrowDown, ArrowUp, ExternalLink, Handshake, Plus, Trash2 } from 'lucide-react';
import { TeamLogo } from '@/components/hockey/TeamLogo';
import { CheckField, StateForm, TextField } from '@/components/people/form';
import { ImageField } from '@/components/people/ImageField';
import { Badge } from '@/components/ui/Badge';
import { Card, CardBody, CardHeader } from '@/components/ui/Card';
import { Empty } from '@/components/ui/Empty';
import { PageHeader } from '@/components/ui/PageHeader';
import { SubmitButton } from '@/components/ui/SubmitButton';
import { TabLinks } from '@/components/ui/Tabs';
import { db } from '@/db';
import { teams } from '@/db/schema';
import { office, requireTeam, toId } from '@/lib/office/context';
import { sponsorLibrary, teamSponsorList, type TeamSponsor } from '@/lib/office/team-sponsors';
import { teamSiteUrls } from '@/lib/site/teamsite';
import { mediaUrl } from '@/lib/storage-url';
import { deleteSponsor, moveSponsor, saveSponsor } from './actions';

export const metadata: Metadata = { title: 'Team sponsors' };

function SponsorFields({ s, tiers, library }: { s: TeamSponsor | null; tiers: string[]; library: { key: string; name: string }[] }) {
  const listId = `tiers-${s?.id ?? 'new'}`;
  return (
    <div className="grid grid-cols-1 gap-5 md:grid-cols-[minmax(0,1fr)_16rem]">
      <div className="grid content-start gap-4 sm:grid-cols-2">
        <TextField name="name" label="Name" value={s?.name} maxLength={120} required className="sm:col-span-2" />
        <TextField name="url" label="Website" value={s?.url} maxLength={300} placeholder="example.com" inputMode="url" />
        <div>
          <TextField name="tier" label="Level" value={s?.tier} maxLength={40} placeholder="Presenting, Gold…" list={listId} hint="Sponsors of the same level are shown together." />
          <datalist id={listId}>{tiers.map(t => <option key={t} value={t} />)}</datalist>
        </div>
        {s && <CheckField name="active" label="Shown on the team’s page and website" checked={s.active} className="sm:col-span-2" />}
      </div>
      <ImageField label="Logo" current={s?.logoKey ?? null} library={library} fit="contain" hint="A PNG or SVG on a transparent background looks best." />
    </div>
  );
}

export default async function TeamSponsorsPage({ params }: PageProps<'/office/[league]/teams/[id]/sponsors'>) {
  const { league: slug, id } = await params;
  const o = await office(slug);
  const teamId = toId(id);
  if (!teamId) notFound();
  requireTeam(o, teamId);
  const [[team], rows, library, urls] = await Promise.all([
    db.select().from(teams).where(and(eq(teams.id, teamId), eq(teams.leagueId, o.league.id))).limit(1),
    teamSponsorList(o, teamId),
    sponsorLibrary(o),
    teamSiteUrls(o.league),
  ]);
  if (!team) notFound();
  const b = `${o.base}/teams/${team.id}`;
  const tiers = [...new Set(rows.map(r => r.tier).filter((t): t is string => !!t))].sort();
  const site = urls.get(team.id)?.url;

  return (
    <>
      <PageHeader
        crumbs={[{ href: `${o.base}/teams`, label: 'Teams' }, { href: b, label: `${team.city} ${team.name}` }, { label: 'Sponsors' }]}
        title={<span className="flex items-center gap-3"><TeamLogo team={team} size={44} />{team.name}</span>}
        subtitle={team.city}
      />
      <TabLinks
        className="mb-6"
        items={[
          { href: b, label: 'Team' },
          { href: `${b}/roster`, label: 'Roster' },
          { href: `${b}/sponsors`, label: 'Sponsors', active: true },
          { href: `${o.base}/games?team=${team.id}`, label: 'Games' },
        ]}
      />
      <p className="mb-6 max-w-3xl text-sm text-slate-600">
        The team’s sponsors show on its page on the league site and along the bottom of{' '}
        {site ? <a href={site} target="_blank" rel="noopener noreferrer" className="link">the team’s website</a> : 'the team’s website'}, in this order.
      </p>

      <div className="space-y-6">
        {rows.length === 0 ? (
          <Card><Empty className="py-12" icon={<Handshake />} title="No sponsors yet">Add the businesses that support the {team.name} below.</Empty></Card>
        ) : (
          <Card>
            <CardHeader title="Sponsors" subtitle={`${rows.length} sponsor${rows.length === 1 ? '' : 's'}`} />
            <ul className="divide-y divide-slate-100 border-t border-slate-100">
              {rows.map((s, i) => {
                const logo = mediaUrl(s.logoKey);
                return (
                  <li key={s.id} className={s.active ? '' : 'bg-slate-50/70'}>
                    <details className="group">
                      <summary className="flex cursor-pointer list-none items-center gap-3 px-4 py-3 sm:px-6 [&::-webkit-details-marker]:hidden">
                        <span className="grid h-12 w-20 shrink-0 place-items-center overflow-hidden rounded-md border border-slate-200 bg-white">
                          {logo
                            // eslint-disable-next-line @next/next/no-img-element
                            ? <img src={logo} alt="" className="max-h-10 max-w-[4.5rem] object-contain" loading="lazy" />
                            : <span className="px-1 text-center text-[10px] font-semibold uppercase leading-tight text-slate-400">{s.name.slice(0, 18)}</span>}
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="flex flex-wrap items-center gap-1.5">
                            <span className="truncate font-semibold text-slate-900">{s.name}</span>
                            {s.tier && <Badge tone="accent">{s.tier}</Badge>}
                            {!s.active && <Badge>Hidden</Badge>}
                          </span>
                          {s.url && <span className="block truncate text-xs text-slate-500">{s.url.replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, '')}</span>}
                        </span>
                        <span className="text-xs font-medium text-brand group-open:hidden">Edit</span>
                        <span className="hidden text-xs font-medium text-slate-500 group-open:inline">Close</span>
                      </summary>
                      <div className="border-t border-slate-100 bg-white px-4 py-4 sm:px-6">
                        <StateForm action={saveSponsor.bind(null, o.league.slug, team.id, s.id)} fieldPrefix={`s${s.id}-`}>
                          <SponsorFields s={s} tiers={tiers} library={library} />
                          <div className="mt-4 flex flex-wrap justify-end gap-2">
                            {s.url && <a href={s.url} target="_blank" rel="noopener noreferrer" className="inline-flex h-10 items-center gap-1.5 px-2 text-sm font-medium text-slate-600 hover:text-slate-900"><ExternalLink className="size-4" /> Open the website</a>}
                            <SubmitButton pendingText="Saving…">Save</SubmitButton>
                          </div>
                        </StateForm>
                        <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-4">
                          <div className="flex gap-1">
                            <form action={moveSponsor.bind(null, o.league.slug, team.id, s.id, 'up')}>
                              <SubmitButton variant="secondary" size="sm" disabled={i === 0} icon={<ArrowUp className="size-4" />}>Earlier</SubmitButton>
                            </form>
                            <form action={moveSponsor.bind(null, o.league.slug, team.id, s.id, 'down')}>
                              <SubmitButton variant="secondary" size="sm" disabled={i === rows.length - 1} icon={<ArrowDown className="size-4" />}>Later</SubmitButton>
                            </form>
                          </div>
                          <form action={deleteSponsor.bind(null, o.league.slug, team.id, s.id)}>
                            <SubmitButton variant="ghost" size="sm" className="text-red-600 hover:bg-red-50" icon={<Trash2 className="size-4" />} confirm={`Delete the sponsor ${s.name}?`}>Delete</SubmitButton>
                          </form>
                        </div>
                      </div>
                    </details>
                  </li>
                );
              })}
            </ul>
          </Card>
        )}

        <Card>
          <CardHeader title="Add a sponsor" />
          <CardBody>
            <StateForm action={saveSponsor.bind(null, o.league.slug, team.id, null)} fieldPrefix="new-">
              <SponsorFields s={null} tiers={tiers} library={library} />
              <div className="mt-4 flex justify-end">
                <SubmitButton icon={<Plus className="size-4" />} pendingText="Adding…">Add sponsor</SubmitButton>
              </div>
            </StateForm>
          </CardBody>
        </Card>
      </div>
    </>
  );
}
