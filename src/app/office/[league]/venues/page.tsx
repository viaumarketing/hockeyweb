import { asc, count, eq } from 'drizzle-orm';
import { MapPin, Plus, Trash2 } from 'lucide-react';
import { db } from '@/db';
import { games, teams, venues } from '@/db/schema';
import { ActionForm } from '@/components/office/ActionForm';
import { TextField } from '@/components/office/fields';
import { Card, CardBody, CardHeader } from '@/components/ui/Card';
import { Empty } from '@/components/ui/Empty';
import { Input, Select } from '@/components/ui/Field';
import { PageHeader } from '@/components/ui/PageHeader';
import { SubmitButton } from '@/components/ui/SubmitButton';
import { officeAdmin } from '@/lib/office/context';
import { mapLink } from '@/lib/office/venues';
import { addVenue, deleteVenue, saveVenue } from './actions';

export const metadata = { title: 'Venues' };

export default async function VenuesPage({ params }: PageProps<'/office/[league]/venues'>) {
  const slug = (await params).league;
  const o = await officeAdmin(slug);
  const [list, homeOf, gameCounts] = await Promise.all([
    db.select().from(venues).where(eq(venues.leagueId, o.league.id)).orderBy(asc(venues.name)),
    db.select({ venueId: teams.homeVenueId, abbr: teams.abbr }).from(teams).where(eq(teams.leagueId, o.league.id)).orderBy(asc(teams.abbr)),
    db.select({ venueId: games.venueId, n: count() }).from(games).where(eq(games.leagueId, o.league.id)).groupBy(games.venueId),
  ]);
  const homes = new Map<number, string[]>();
  for (const h of homeOf) if (h.venueId) homes.set(h.venueId, [...(homes.get(h.venueId) || []), h.abbr]);
  const used = new Map(gameCounts.map(g => [g.venueId, Number(g.n)]));

  return (
    <>
      <PageHeader
        title="Venues"
        subtitle="Where games are played. A team’s home venue is used for its home games unless a game names another."
      />
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <Card>
          <CardHeader title={`${list.length} venue${list.length === 1 ? '' : 's'}`} />
          {list.length ? (
            <ul className="divide-y divide-slate-100">
              {list.map(v => {
                const n = used.get(v.id) ?? 0;
                const home = homes.get(v.id) ?? [];
                const others = list.filter(x => x.id !== v.id);
                return (
                  <li key={v.id} className="px-5 py-4">
                    <form action={saveVenue.bind(null, slug, v.id)} className="grid gap-2 sm:grid-cols-[1.3fr_1.3fr_1fr_auto] sm:items-center">
                      <Input name="name" defaultValue={v.name} aria-label={`Name of ${v.name}`} required maxLength={120} />
                      <Input name="address" defaultValue={v.address ?? ''} aria-label={`Address of ${v.name}`} placeholder="Street address" maxLength={200} />
                      <Input name="city" defaultValue={v.city ?? ''} aria-label={`City of ${v.name}`} placeholder="City" maxLength={80} />
                      <SubmitButton size="sm" variant="secondary">Save</SubmitButton>
                    </form>
                    <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-500">
                      <a href={mapLink(v)} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 font-medium text-brand hover:underline">
                        <MapPin className="size-3.5" aria-hidden /> Map
                      </a>
                      <span>{home.length ? `Home of ${home.join(', ')}` : 'No home team'}</span>
                      <span>{n} game{n === 1 ? '' : 's'}</span>
                      <details className="group ml-auto">
                        <summary className="cursor-pointer list-none font-medium text-slate-500 hover:text-red-700 [&::-webkit-details-marker]:hidden">
                          <span className="inline-flex items-center gap-1"><Trash2 className="size-3.5" aria-hidden /> Delete…</span>
                        </summary>
                        <form action={deleteVenue.bind(null, slug, v.id)} className="mt-2 flex flex-wrap items-center gap-2 rounded-lg border border-red-100 bg-red-50/60 p-2.5">
                          {(n > 0 || home.length > 0) && others.length > 0 ? (
                            <label className="flex items-center gap-2 text-slate-700">
                              Move its games and teams to
                              <Select name="into" defaultValue="" className="h-8 !w-44 py-0 text-xs">
                                <option value="">No venue</option>
                                {others.map(x => <option key={x.id} value={x.id}>{x.name}</option>)}
                              </Select>
                            </label>
                          ) : (
                            <span className="text-slate-700">{n || home.length ? 'Its games and teams will have no venue.' : 'Nothing uses this venue.'}</span>
                          )}
                          <SubmitButton size="xs" variant="danger" confirm={`Delete ${v.name}?`}>Delete venue</SubmitButton>
                        </form>
                      </details>
                    </div>
                  </li>
                );
              })}
            </ul>
          ) : (
            <CardBody>
              <Empty icon={<MapPin />} title="No venues yet">Add the rinks your teams play at, then pick each team’s home venue on its page.</Empty>
            </CardBody>
          )}
        </Card>
        <Card className="self-start">
          <CardHeader title="Add a venue" />
          <CardBody>
            <ActionForm action={addVenue.bind(null, slug)}>
              <TextField name="name" label="Name" required maxLength={120} placeholder="Memorial Arena" />
              <TextField name="address" label="Address" maxLength={200} placeholder="100 Main Street" />
              <TextField name="city" label="City" maxLength={80} />
              <SubmitButton icon={<Plus className="size-4" aria-hidden />}>Add venue</SubmitButton>
            </ActionForm>
          </CardBody>
        </Card>
      </div>
    </>
  );
}
