import Link from 'next/link';
import { asc, count, eq, sql } from 'drizzle-orm';
import { CalendarRange, Layers, Plus, Trash2 } from 'lucide-react';
import { db } from '@/db';
import { divisions, games, seasonTeams } from '@/db/schema';
import { ActionForm } from '@/components/office/ActionForm';
import { CheckField, SelectField, TextField } from '@/components/office/fields';
import { Badge } from '@/components/ui/Badge';
import { Card, CardBody, CardHeader } from '@/components/ui/Card';
import { Empty } from '@/components/ui/Empty';
import { Input } from '@/components/ui/Field';
import { PageHeader } from '@/components/ui/PageHeader';
import { SubmitButton } from '@/components/ui/SubmitButton';
import { formatDay } from '@/lib/dates';
import { listSeasons } from '@/lib/leagues';
import { officeAdmin } from '@/lib/office/context';
import { addDivision, createSeason, deleteDivision, makeCurrent, saveDivision } from './actions';

export const metadata = { title: 'Seasons & divisions' };

export default async function SeasonsPage({ params }: PageProps<'/office/[league]/seasons'>) {
  const slug = (await params).league;
  const o = await officeAdmin(slug);
  const [list, divs, teamCounts, gameCounts, divTeams] = await Promise.all([
    listSeasons(o.league.id),
    db.select().from(divisions).where(eq(divisions.leagueId, o.league.id)).orderBy(asc(divisions.sortOrder), asc(divisions.name)),
    db.select({ seasonId: seasonTeams.seasonId, n: count() }).from(seasonTeams).where(eq(seasonTeams.leagueId, o.league.id)).groupBy(seasonTeams.seasonId),
    db.select({ seasonId: games.seasonId, total: count(), played: sql<number>`count(*) filter (where ${games.status} = 'final')` })
      .from(games).where(eq(games.leagueId, o.league.id)).groupBy(games.seasonId),
    db.select({ divisionId: seasonTeams.divisionId, n: count() }).from(seasonTeams).where(eq(seasonTeams.leagueId, o.league.id)).groupBy(seasonTeams.divisionId),
  ]);
  const teamsIn = new Map(teamCounts.map(t => [t.seasonId, Number(t.n)]));
  const gamesIn = new Map(gameCounts.map(g => [g.seasonId, g]));
  const usedBy = new Map(divTeams.map(d => [d.divisionId, Number(d.n)]));
  const current = list.find(s => s.isCurrent);

  return (
    <>
      <PageHeader title="Seasons & divisions" subtitle="A season holds its games, rosters and standings. Divisions group teams in the standings and the playoffs; each season says which teams play and where." />

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_22rem]">
        <Card>
          <CardHeader title="Seasons" subtitle={current ? `The league’s site shows ${current.name}.` : 'Make a season current to show it on the league’s site.'} />
          {list.length ? (
            <div className="overflow-x-auto">
              <table className="data-table">
                <thead>
                  <tr><th>Season</th><th>Dates</th><th className="num">Teams</th><th className="num">Games</th><th><span className="sr-only">Status</span></th></tr>
                </thead>
                <tbody>
                  {list.map(s => {
                    const g = gamesIn.get(s.id);
                    return (
                      <tr key={s.id}>
                        <td><Link href={`${o.base}/seasons/${s.id}`} className="link font-semibold">{s.name}</Link></td>
                        <td className="text-slate-600">{s.startDate ? formatDay(s.startDate, 'medium') : '–'}{s.endDate ? ` to ${formatDay(s.endDate, 'medium')}` : ''}</td>
                        <td className="num">{teamsIn.get(s.id) ?? 0}</td>
                        <td className="num">{g ? `${Number(g.played)} / ${Number(g.total)}` : '0'}</td>
                        <td className="text-right">
                          {s.isCurrent ? <Badge tone="green">Current</Badge> : (
                            <form action={makeCurrent.bind(null, slug, s.id)}>
                              <SubmitButton size="xs" variant="secondary" confirm={`Make ${s.name} the current season? The league’s site will show it.`}>Make current</SubmitButton>
                            </form>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          ) : (
            <CardBody>
              <Empty icon={<CalendarRange />} title="No seasons yet">Create the first season with the form on this page.</Empty>
            </CardBody>
          )}
        </Card>

        <Card>
          <CardHeader title="New season" />
          <CardBody>
            <ActionForm action={createSeason.bind(null, slug)}>
              <TextField name="name" label="Name" placeholder="2027–28" required maxLength={60} />
              <div className="grid grid-cols-2 gap-3">
                <TextField name="startDate" label="Starts" type="date" />
                <TextField name="endDate" label="Ends" type="date" />
              </div>
              <TextField name="gamesPerTeam" label="Games per team" type="number" min={1} max={200} hint="For the standings’ “games left” before the schedule is complete." />
              {list.length > 0 && (
                <SelectField name="copyFrom" label="Teams and divisions" defaultValue={current?.id ?? ''}>
                  <option value="">Every active team, no divisions</option>
                  {list.map(s => <option key={s.id} value={s.id}>Copy from {s.name}</option>)}
                </SelectField>
              )}
              {list.length > 0 && (
                <CheckField name="copyRosters" label="Copy the teams’ rosters too" defaultChecked
                  hint="When you copy a season: players keep their team, number and letter. Released and traded players stay behind." />
              )}
              <CheckField name="isCurrent" label="Make it the current season" hint="The league’s site and the office show the current season first." defaultChecked={!list.length} />
              <SubmitButton icon={<Plus className="size-4" />} pendingText="Creating…">Create season</SubmitButton>
            </ActionForm>
          </CardBody>
        </Card>
      </div>

      <section id="divisions" className="mt-6 scroll-mt-6">
        <Card>
          <CardHeader title="Divisions" subtitle="Give a division a conference to group divisions in the standings." />
          {divs.length ? (
            <ul className="divide-y divide-slate-100">
              <li className="hidden grid-cols-[1fr_1fr_6rem_10rem] gap-3 bg-slate-50/80 px-5 py-2 text-[0.6875rem] font-semibold uppercase tracking-wider text-slate-500 sm:grid">
                <span>Division</span><span>Conference</span><span>Order</span><span className="sr-only">Actions</span>
              </li>
              {divs.map(d => (
                <li key={d.id}>
                  <form action={saveDivision.bind(null, slug, d.id)} className="grid grid-cols-2 items-center gap-3 px-5 py-3 sm:grid-cols-[1fr_1fr_6rem_10rem]">
                    <Input name="name" defaultValue={d.name} aria-label="Division name" required maxLength={60} className="col-span-2 sm:col-span-1" />
                    <Input name="conference" defaultValue={d.conference ?? ''} aria-label="Conference" placeholder="No conference" maxLength={60} className="col-span-2 sm:col-span-1" />
                    <Input name="sortOrder" type="number" min={0} max={999} defaultValue={d.sortOrder} aria-label="Order" />
                    <div className="flex items-center justify-end gap-2">
                      <SubmitButton size="sm" variant="secondary">Save</SubmitButton>
                      <SubmitButton
                        size="sm"
                        variant="ghost"
                        formAction={deleteDivision.bind(null, slug, d.id)}
                        confirm={`Delete the ${d.name}?${usedBy.get(d.id) ? ` ${usedBy.get(d.id)} season alignments use it.` : ''}`}
                        aria-label={`Delete ${d.name}`}
                        icon={<Trash2 className="size-4" />}
                      />
                    </div>
                  </form>
                </li>
              ))}
            </ul>
          ) : (
            <CardBody><Empty icon={<Layers />} title="No divisions">A league can play without divisions: the standings then show one table.</Empty></CardBody>
          )}
          <div className="border-t border-slate-100 bg-slate-50/50 px-5 py-4">
            <ActionForm action={addDivision.bind(null, slug)} className="!space-y-0">
              <div className="grid gap-3 sm:grid-cols-[1fr_1fr_6rem_auto] sm:items-end">
                <TextField name="name" label="New division" placeholder="North" maxLength={60} />
                <TextField name="conference" label="Conference" placeholder="Optional" maxLength={60} />
                <TextField name="sortOrder" label="Order" type="number" min={0} max={999} />
                <SubmitButton variant="secondary" icon={<Plus className="size-4" />}>Add</SubmitButton>
              </div>
            </ActionForm>
          </div>
        </Card>
      </section>
    </>
  );
}
