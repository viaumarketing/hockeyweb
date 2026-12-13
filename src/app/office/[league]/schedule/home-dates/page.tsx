import Link from 'next/link';
import { forbidden } from 'next/navigation';
import { and, asc, eq } from 'drizzle-orm';
import { AlertTriangle, CalendarDays, CalendarPlus, Download, Eye, Pencil, Trash2 } from 'lucide-react';
import { db } from '@/db';
import { games, venues } from '@/db/schema';
import { ActionForm } from '@/components/office/ActionForm';
import { CheckAll, CsvFileInput, SeasonSelect } from '@/components/office/client';
import { RadioField, SelectField, TextAreaField, TextField } from '@/components/office/fields';
import { HomeDatesImportPreview } from '@/components/office/ImportPreview';
import { ScheduleTabs } from '@/components/office/ScheduleTabs';
import { Badge } from '@/components/ui/Badge';
import { ButtonLink } from '@/components/ui/Button';
import { Card, CardBody, CardHeader } from '@/components/ui/Card';
import { Empty } from '@/components/ui/Empty';
import { PageHeader } from '@/components/ui/PageHeader';
import { SubmitButton } from '@/components/ui/SubmitButton';
import { DAYS_LONG, formatDay, formatTime } from '@/lib/dates';
import { seasonTeamList } from '@/lib/hockey/queries';
import { listSeasons } from '@/lib/leagues';
import { office, officeSeason, toId } from '@/lib/office/context';
import { crowdedDays } from '@/lib/office/home-dates';
import { homeDatesFor, homeDateSummary } from '@/lib/office/schedule';
import { normalizeMatchups, type Matchups } from '@/lib/office/schedule-gen';
import { addHomeDatesAction, clearHomeDates, importHomeDates, removeHomeDates, saveHomeDate } from '../actions';

export const metadata = { title: 'Home dates' };

const STATE = {
  ok: { tone: 'green', label: 'Enough' },
  short: { tone: 'amber', label: 'Short' },
  extra: { tone: 'blue', label: 'Extra' },
  none: { tone: 'red', label: 'None yet' },
} as const;

export default async function HomeDatesPage({ params, searchParams }: PageProps<'/office/[league]/schedule/home-dates'>) {
  const slug = (await params).league;
  const sp = await searchParams;
  // the league's admins keep every team's home dates; a team manager keeps their own team's
  const o = await office(slug);
  if (!o.isAdmin && !o.teamIds.length) forbidden();
  const b = o.base;
  const [season, seasons] = await Promise.all([officeSeason(o, sp.season), listSeasons(o.league.id)]);
  const header = o.isAdmin ? (
    <PageHeader
      title="Schedule builder"
      subtitle="Home dates are the ice times each team has booked. The generator gives each one a visitor, keeping home and away even."
    />
  ) : (
    <PageHeader
      title="Home dates"
      subtitle="The ice times your team has booked for home games. The league builds the schedule from them, giving each date a visitor."
    />
  );
  if (!season) {
    return (
      <>
        {header}
        <Empty icon={<CalendarDays />} title="Create a season first" action={<ButtonLink href={`${b}/seasons`}>Seasons</ButtonLink>}>Home dates belong to a season.</Empty>
      </>
    );
  }

  const [teamList, dates, venueRows, booked] = await Promise.all([
    seasonTeamList(o.league.id, season.id),
    homeDatesFor(o.league.id, season.id),
    db.select({ id: venues.id, name: venues.name }).from(venues).where(eq(venues.leagueId, o.league.id)).orderBy(asc(venues.name)),
    db.select({ date: games.date, homeTeamId: games.homeTeamId, awayTeamId: games.awayTeamId, status: games.status }).from(games)
      .where(and(eq(games.leagueId, o.league.id), eq(games.seasonId, season.id), eq(games.autoCancelled, false))),
  ]);
  const tm = new Map(teamList.map(t => [t.id, t]));
  const want = toId(sp.team);
  const mine = (id: number) => o.isAdmin || o.teamIds.includes(id);
  const team = want && mine(want) ? tm.get(want) ?? null : o.isAdmin ? null : tm.get(o.teamIds.find(id => tm.has(id)) ?? 0) ?? null;
  const editing = toId(sp.edit) ? dates.find(d => d.id === toId(sp.edit) && mine(d.teamId)) ?? null : null;
  const active = teamList.filter(t => t.active);
  const crowded = crowdedDays(dates.filter(d => tm.get(d.teamId)?.active), active.length);
  const matchups = normalizeMatchups(o.league.settings.scheduleMatchups as Partial<Record<keyof Matchups, unknown>> | undefined);
  const summary = homeDateSummary(active.map(t => ({ id: t.id, divisionId: t.divisionId })), dates, matchups).filter(x => mine(x.teamId));
  const shown = team ? dates.filter(d => d.teamId === team.id) : dates;
  const gameOn = new Map<string, (typeof booked)[number]>();
  for (const g of booked) if (g.status !== 'cancelled') gameOn.set(`${g.date}:${g.homeTeamId}`, g);
  const seasonQ = season.isCurrent ? '' : `season=${season.id}&`;

  return (
    <>
      {header}
      {o.isAdmin && <ScheduleTabs base={b} seasonId={season.isCurrent ? null : season.id} active="home-dates" />}
      <div className="mb-4"><SeasonSelect seasons={seasons} value={season.id} /></div>

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_22rem]">
        <div className="min-w-0 space-y-6">
          <Card>
            <CardHeader title="By team" subtitle={`Home games needed with the league’s matchups (${matchups.mode === 'all' ? `every pair ${matchups.all}×` : `division ${matchups.div}×, others ${matchups.other}×`}).`} />
            {summary.length ? (
              <div className="overflow-x-auto">
                <table className="data-table">
                  <thead><tr><th>Team</th><th className="num">Home dates</th><th className="num">Needed</th><th>State</th></tr></thead>
                  <tbody>
                    {summary.map(s => {
                      const t = tm.get(s.teamId);
                      return (
                        <tr key={s.teamId} className={team?.id === s.teamId ? 'bg-brand-soft/40' : undefined}>
                          <td><Link href={`${b}/schedule/home-dates?${seasonQ}team=${s.teamId}`} className="font-medium hover:underline">{t?.city} {t?.name}</Link></td>
                          <td className="num">{s.have}</td>
                          <td className="num">{s.need ? (s.need.homeMin === s.need.homeMax ? s.need.homeMin : `${s.need.homeMin}–${s.need.homeMax}`) : '–'}</td>
                          <td><Badge tone={STATE[s.state].tone}>{STATE[s.state].label}</Badge></td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            ) : <CardBody><p className="text-sm text-slate-500">No active teams in this season.</p></CardBody>}
          </Card>

          <Card>
            <CardHeader
              title={team ? `${team.city} ${team.name}` : 'Every home date'}
              subtitle={`${shown.length} date${shown.length === 1 ? '' : 's'}`}
              action={(
                <span className="flex items-center gap-3">
                  <a href={`${b}/schedule/home-dates.csv?season=${season.id}${team ? `&team=${team.id}` : ''}`} className="inline-flex items-center gap-1 text-sm font-medium text-brand hover:underline">
                    <Download className="size-3.5" aria-hidden /> CSV
                  </a>
                  {team && o.isAdmin && <Link href={`${b}/schedule/home-dates${season.isCurrent ? '' : `?season=${season.id}`}`} className="text-sm font-medium text-brand hover:underline">All teams</Link>}
                </span>
              )}
            />
            {shown.length ? (
              <form action={removeHomeDates.bind(null, slug, season.id)}>
                {team && <input type="hidden" name="team" value={team.id} />}
                <div className="max-h-[32rem] overflow-auto">
                  <table className="data-table">
                    <thead className="sticky top-0 z-10">
                      <tr>
                        <th className="w-8"><CheckAll prefix="hd" label="Select all" hideLabel /></th>
                        <th>Date</th>{!team && <th>Team</th>}<th>Time</th><th>Venue</th><th>Game</th><th className="w-8"><span className="sr-only">Change</span></th>
                      </tr>
                    </thead>
                    <tbody>
                      {shown.map(d => {
                        const g = gameOn.get(`${d.date}:${d.teamId}`);
                        return (
                          <tr key={d.id}>
                            <td><input type="checkbox" name="hd" value={d.id} aria-label={`Select ${formatDay(d.date, 'medium')}`} className="size-4 accent-[var(--brand)]" /></td>
                            <td className="font-medium">{formatDay(d.date, 'medium')}</td>
                            {!team && <td>{tm.get(d.teamId)?.abbr}</td>}
                            <td>{formatTime(d.time)}</td>
                            <td className="max-w-48 truncate">{d.venueName ?? <span className="text-slate-400">Home venue</span>}</td>
                            <td>
                              {g ? <Badge tone="green">vs {tm.get(g.awayTeamId)?.abbr ?? '?'}</Badge>
                                : d.opponentId ? <Badge tone="blue">wants {tm.get(d.opponentId)?.abbr ?? '?'}</Badge>
                                  : <span className="text-xs text-slate-400">Open</span>}
                              {d.notes && <span className="ml-2 text-xs text-slate-500">{d.notes}</span>}
                            </td>
                            <td>
                              <Link href={`${b}/schedule/home-dates?${seasonQ}team=${d.teamId}&edit=${d.id}`} aria-label={`Change ${formatDay(d.date, 'medium')}`} className="text-slate-400 hover:text-brand">
                                <Pencil className="size-4" aria-hidden />
                              </Link>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
                <div className="flex flex-wrap items-center gap-2 border-t border-slate-100 px-5 py-3">
                  <SubmitButton variant="secondary" size="sm" icon={<Trash2 className="size-4" aria-hidden />} confirm="Remove the ticked home dates? Games already created stay.">Remove ticked</SubmitButton>
                  {team && (
                    <SubmitButton
                      variant="ghost"
                      size="sm"
                      className="text-red-700 hover:bg-red-50"
                      formAction={clearHomeDates.bind(null, slug, season.id, team.id)}
                      confirm={`Remove all ${shown.length} of ${team.abbr}’s home dates? Games already created stay.`}
                    >
                      Remove all of {team.abbr}’s
                    </SubmitButton>
                  )}
                </div>
              </form>
            ) : (
              <CardBody>
                <Empty icon={<CalendarPlus />} title="No home dates yet">Add each team’s ice times with the form, or import them all from a spreadsheet.</Empty>
              </CardBody>
            )}
          </Card>

          <Card>
            <CardHeader title="Import home dates" subtitle="One row per date: Team, Date, Time, Venue, Opponent (if already agreed), Notes." />
            <CardBody>
              <ActionForm action={importHomeDates.bind(null, slug, season.id)}>
                <div className="grid gap-5 md:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
                  <TextAreaField name="csv" label="Home dates" rows={7} spellCheck={false} className="[&_textarea]:font-mono [&_textarea]:text-xs" placeholder={'Team,Date,Time,Venue\nRAP,2027-01-08,7:30 PM,Memorial Arena'} />
                  <CsvFileInput target="csv" />
                </div>
                <SubmitButton name="intent" value="preview" variant="secondary" icon={<Eye className="size-4" aria-hidden />} pendingText="Reading…">Preview</SubmitButton>
                <HomeDatesImportPreview />
              </ActionForm>
            </CardBody>
          </Card>
        </div>

        <div className="space-y-6 self-start">
        {editing && (
          <Card>
            <CardHeader title={`Change ${formatDay(editing.date, 'medium')}`} subtitle={`${tm.get(editing.teamId)?.city ?? ''} ${tm.get(editing.teamId)?.name ?? ''}`} />
            <CardBody>
              <ActionForm action={saveHomeDate.bind(null, slug, season.id, editing.id)}>
                <TextField name="time" label="Start time" type="time" defaultValue={editing.time ?? ''} />
                <TextField name="venueName" label="Venue" list="league-venues" maxLength={120} defaultValue={editing.venueName ?? ''} placeholder="Home venue" />
                <SelectField name="opponentId" label="Opponent agreed" defaultValue={editing.opponentId ?? ''} hint="Leave it open for the schedule builder to choose.">
                  <option value="">Open</option>
                  {active.filter(t => t.id !== editing.teamId).map(t => <option key={t.id} value={t.id}>{t.city} {t.name}</option>)}
                </SelectField>
                <TextField name="notes" label="Notes" maxLength={200} defaultValue={editing.notes ?? ''} />
                <div className="flex flex-wrap items-center gap-3">
                  <SubmitButton>Save the date</SubmitButton>
                  <Link href={`${b}/schedule/home-dates?${seasonQ}team=${editing.teamId}`} className="text-sm font-medium text-slate-600 hover:underline">Cancel</Link>
                </div>
              </ActionForm>
            </CardBody>
          </Card>
        )}
        {crowded.length > 0 && (
          <Card>
            <CardHeader title="Dates to check" subtitle={`More than half the teams are at home: with ${active.length} teams, only ${Math.floor(active.length / 2)} games fit in a day.`} />
            <ul className="divide-y divide-slate-100">
              {crowded.slice(0, 30).map(c => (
                <li key={c.date} className="flex items-start gap-2 px-5 py-2 text-sm">
                  <AlertTriangle className="mt-0.5 size-4 shrink-0 text-amber-600" aria-hidden />
                  <span className="min-w-0">
                    <span className="font-medium text-slate-900">{formatDay(c.date, 'medium')}</span>
                    <span className="text-slate-600"> · {c.teamIds.length} teams at home{o.isAdmin || c.teamIds.some(mine) ? `: ${c.teamIds.map(id => tm.get(id)?.abbr ?? '?').join(', ')}` : ''}</span>
                  </span>
                </li>
              ))}
            </ul>
          </Card>
        )}
        <Card>
          <CardHeader title="Add home dates" />
          <CardBody>
            <ActionForm action={addHomeDatesAction.bind(null, slug, season.id)}>
              <SelectField name="teamId" label="Team" defaultValue={team?.id ?? ''} required>
                <option value="">Pick a team…</option>
                {active.filter(t => mine(t.id)).map(t => <option key={t.id} value={t.id}>{t.city} {t.name}</option>)}
              </SelectField>
              <fieldset className="space-y-3 rounded-xl border border-slate-200 p-3">
                <legend className="px-1 text-sm font-medium text-slate-800">Every week</legend>
                <RadioField name="how" value="weekly" label="Use these settings" defaultChecked />
                <SelectField name="weekday" label="On" defaultValue="5">
                  {[1, 2, 3, 4, 5, 6, 0].map(d => <option key={d} value={d}>{DAYS_LONG[d]}s</option>)}
                </SelectField>
                <div className="grid grid-cols-2 gap-2">
                  <TextField name="from" label="From" type="date" defaultValue={season.startDate} />
                  <TextField name="to" label="To" type="date" defaultValue={season.endDate} />
                </div>
                <TextField name="skip" label="Except" placeholder="2026-12-25, 2027-01-01" />
              </fieldset>
              <fieldset className="space-y-3 rounded-xl border border-slate-200 p-3">
                <legend className="px-1 text-sm font-medium text-slate-800">Or a list</legend>
                <RadioField name="how" value="list" label="Use this list" />
                <TextAreaField name="dates" label="Dates" rows={4} placeholder={'2027-01-08\n2027-01-15 8:00 PM'} hint="One per line; a time after a date overrides the time below." />
              </fieldset>
              <TextField name="time" label="Start time" type="time" defaultValue={typeof o.league.settings.defaultGameTime === 'string' ? o.league.settings.defaultGameTime : '19:30'} />
              <TextField name="venueName" label="Venue" list="league-venues" maxLength={120} placeholder="Home venue" hint="Empty: the team’s home venue." />
              <datalist id="league-venues">{venueRows.map(v => <option key={v.id} value={v.name} />)}</datalist>
              <TextField name="notes" label="Notes" maxLength={200} />
              <SubmitButton icon={<CalendarPlus className="size-4" aria-hidden />}>Save home dates</SubmitButton>
            </ActionForm>
          </CardBody>
        </Card>
        </div>
      </div>
    </>
  );
}
