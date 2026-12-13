import type { Metadata } from 'next';
import { asc, desc, eq } from 'drizzle-orm';
import { ArrowDown, ArrowUp, ExternalLink, Handshake, Plus, Trash2 } from 'lucide-react';
import { CheckField, SelectField, StateForm, TextField } from '@/components/people/form';
import { ImageField } from '@/components/people/ImageField';
import { Badge } from '@/components/ui/Badge';
import { Card, CardBody, CardHeader } from '@/components/ui/Card';
import { Empty } from '@/components/ui/Empty';
import { PageHeader } from '@/components/ui/PageHeader';
import { SubmitButton } from '@/components/ui/SubmitButton';
import { db } from '@/db';
import { mediaFiles, sponsors, teams } from '@/db/schema';
import { contentOffice } from '@/lib/people/context';
import { mediaUrl } from '@/lib/storage-url';
import { deleteSponsor, moveSponsor, saveSponsor } from './actions';

export const metadata: Metadata = { title: 'Sponsors' };

type Sponsor = typeof sponsors.$inferSelect;

function SponsorFields({ s, teamOptions, tiers, library }: {
  s: Sponsor | null; teamOptions: { value: number; label: string }[]; tiers: string[]; library: { key: string; name: string }[];
}) {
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
        <SelectField name="teamId" label="Sponsor of" value={s?.teamId ?? ''} className="sm:col-span-2">
          <option value="">The whole league</option>
          {teamOptions.map(t => <option key={t.value} value={t.value}>{t.label}</option>)}
        </SelectField>
        {s && <CheckField name="active" label="Shown on the site" checked={s.active} className="sm:col-span-2" />}
      </div>
      <ImageField label="Logo" current={s?.logoKey ?? null} library={library} fit="contain" hint="A PNG or SVG on a transparent background looks best." />
    </div>
  );
}

export default async function SponsorsPage({ params }: PageProps<'/office/[league]/sponsors'>) {
  const o = await contentOffice((await params).league);
  const leagueId = o.league.id;
  const [rows, teamRows, library] = await Promise.all([
    db.select().from(sponsors).where(eq(sponsors.leagueId, leagueId)).orderBy(asc(sponsors.sortOrder), asc(sponsors.id)),
    db.select({ id: teams.id, city: teams.city, name: teams.name, active: teams.active }).from(teams).where(eq(teams.leagueId, leagueId)).orderBy(asc(teams.city), asc(teams.name)),
    db.select({ key: mediaFiles.key, name: mediaFiles.name }).from(mediaFiles).where(eq(mediaFiles.leagueId, leagueId)).orderBy(desc(mediaFiles.createdAt)).limit(80),
  ]);
  const teamName = new Map(teamRows.map(t => [t.id, `${t.city || ''} ${t.name}`.trim()]));
  const teamOptions = teamRows.filter(t => t.active || rows.some(r => r.teamId === t.id)).map(t => ({ value: t.id, label: teamName.get(t.id)! }));
  const tiers = [...new Set(rows.map(r => r.tier).filter((t): t is string => !!t))].sort();
  const groups: { key: string; title: string; list: Sponsor[] }[] = [];
  const league = rows.filter(r => !r.teamId);
  groups.push({ key: 'league', title: 'League sponsors', list: league });
  for (const t of teamRows) {
    const list = rows.filter(r => r.teamId === t.id);
    if (list.length) groups.push({ key: `t${t.id}`, title: teamName.get(t.id)!, list });
  }

  return (
    <>
      <PageHeader title="Sponsors" subtitle="Shown on the league site in their order; a team’s sponsors show on the team’s page." />
      <div className="space-y-6">
        {rows.length === 0 && (
          <Card><Empty className="py-12" icon={<Handshake />} title="No sponsors yet">Add the businesses that support the league and its teams below.</Empty></Card>
        )}
        {groups.filter(g => g.list.length).map(g => (
          <Card key={g.key}>
            <CardHeader title={g.title} subtitle={`${g.list.length} sponsor${g.list.length === 1 ? '' : 's'}`} />
            <ul className="divide-y divide-slate-100 border-t border-slate-100">
              {g.list.map((s, i) => {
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
                        <StateForm action={saveSponsor.bind(null, o.league.slug, s.id)} fieldPrefix={`s${s.id}-`}>
                          <SponsorFields s={s} teamOptions={teamOptions} tiers={tiers} library={library} />
                          <div className="mt-4 flex flex-wrap justify-end gap-2">
                            {s.url && <a href={s.url} target="_blank" rel="noopener noreferrer" className="inline-flex h-10 items-center gap-1.5 px-2 text-sm font-medium text-slate-600 hover:text-slate-900"><ExternalLink className="size-4" /> Open the website</a>}
                            <SubmitButton pendingText="Saving…">Save</SubmitButton>
                          </div>
                        </StateForm>
                        <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-4">
                          <div className="flex gap-1">
                            <form action={moveSponsor.bind(null, o.league.slug, s.id, 'up')}>
                              <SubmitButton variant="secondary" size="sm" disabled={i === 0} icon={<ArrowUp className="size-4" />}>Earlier</SubmitButton>
                            </form>
                            <form action={moveSponsor.bind(null, o.league.slug, s.id, 'down')}>
                              <SubmitButton variant="secondary" size="sm" disabled={i === g.list.length - 1} icon={<ArrowDown className="size-4" />}>Later</SubmitButton>
                            </form>
                          </div>
                          <form action={deleteSponsor.bind(null, o.league.slug, s.id)}>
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
        ))}

        <Card>
          <CardHeader title="Add a sponsor" />
          <CardBody>
            <StateForm action={saveSponsor.bind(null, o.league.slug, null)} fieldPrefix="new-">
              <SponsorFields s={null} teamOptions={teamOptions} tiers={tiers} library={library} />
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
