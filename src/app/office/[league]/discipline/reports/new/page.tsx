import type { Metadata } from 'next';
import Link from 'next/link';
import { and, eq } from 'drizzle-orm';
import { FilePlus2 } from 'lucide-react';
import { PersonPicker } from '@/components/people/DisciplineFields';
import { FormFooter, SelectField, StateForm, TextAreaField, TextField } from '@/components/people/form';
import { Button } from '@/components/ui/Button';
import { Card, CardBody, CardHeader } from '@/components/ui/Card';
import { Select } from '@/components/ui/Field';
import { PageHeader } from '@/components/ui/PageHeader';
import { SubmitButton } from '@/components/ui/SubmitButton';
import { db } from '@/db';
import { games } from '@/db/schema';
import { formatDay } from '@/lib/dates';
import { adminOffice, idOf } from '@/lib/people/context';
import { leagueTeams, recentGames, teamAbbr, teamFormOptions, teamLabel } from '@/lib/people/discipline';
import { REPORT_KINDS } from '@/lib/people/suspensions';
import { fileReport } from '../../actions';

export const metadata: Metadata = { title: 'File an incident report' };

export default async function NewReportPage({ params, searchParams }: PageProps<'/office/[league]/discipline/reports/new'>) {
  const o = await adminOffice((await params).league);
  const sp = await searchParams;
  const gameId = idOf(sp.game);
  const teamMap = await leagueTeams(o.league.id);
  const abbr = (id: number) => teamAbbr(teamMap.get(id));
  const [game] = gameId ? await db.select().from(games).where(and(eq(games.id, gameId), eq(games.leagueId, o.league.id))).limit(1) : [];
  const b = `${o.base}/discipline`;
  const header = (
    <PageHeader title="File an incident report" crumbs={[{ label: 'Discipline', href: b }, { label: 'Incident reports', href: `${b}/reports` }, { label: 'New' }]}
      subtitle="A referee’s or a staff member’s report about something that happened in a game. File it, then decide on it." />
  );
  if (!game) {
    const recent = await recentGames(o.league.id);
    return (
      <>
        {header}
        <Card className="max-w-2xl">
          <CardHeader title="Which game?" />
          <CardBody>
            {recent.length === 0 ? <p className="text-sm text-slate-600">No game has been played yet.</p> : (
              <form action={`${b}/reports/new`} className="flex flex-wrap items-center gap-2">
                <Select name="game" aria-label="Game" className="min-w-0 flex-1" required defaultValue="">
                  <option value="" disabled>Pick the game…</option>
                  {recent.map(g => <option key={g.id} value={g.id}>{abbr(g.awayTeamId)} at {abbr(g.homeTeamId)}, {formatDay(g.date, 'medium')}{g.status === 'live' ? ' (on now)' : ''}</option>)}
                </Select>
                <Button type="submit">Continue</Button>
              </form>
            )}
          </CardBody>
        </Card>
      </>
    );
  }
  const [home, away] = await Promise.all([teamFormOptions(o.league.id, game.homeTeamId), teamFormOptions(o.league.id, game.awayTeamId)]);
  const people = [
    ...away.people.map(p => ({ ...p, group: `${abbr(game.awayTeamId)} ${p.group.toLowerCase()}` })),
    ...home.people.map(p => ({ ...p, group: `${abbr(game.homeTeamId)} ${p.group.toLowerCase()}` })),
  ];
  const eventId = idOf(sp.event);
  return (
    <>
      {header}
      <Card className="max-w-3xl">
        <CardBody>
          <StateForm action={fileReport.bind(null, o.league.slug)} className="grid gap-5">
            <input type="hidden" name="gameId" value={game.id} />
            {eventId && <input type="hidden" name="eventId" value={eventId} />}
            <p className="text-sm text-slate-600">
              Game: <b className="text-slate-900">{abbr(game.awayTeamId)} at {abbr(game.homeTeamId)}, {formatDay(game.date, 'medium')}</b> · <Link href={`${b}/reports/new`} className="font-medium text-brand hover:underline">Change</Link>
            </p>
            <div className="grid gap-4 sm:grid-cols-2">
              <SelectField name="kind" label="What it is about" value="">
                <option value="">Pick one…</option>
                {REPORT_KINDS.map(k => <option key={k} value={k}>{k}</option>)}
              </SelectField>
              <SelectField name="teamId" label="Team" value="">
                <option value="">Both teams, or neither</option>
                <option value={game.awayTeamId}>{teamLabel(teamMap.get(game.awayTeamId))}</option>
                <option value={game.homeTeamId}>{teamLabel(teamMap.get(game.homeTeamId))}</option>
              </SelectField>
            </div>
            <PersonPicker options={people} label="About whom" required={false} />
            <TextField name="reporter" label="Written by" maxLength={120} hint="The referee’s name, usually, and their role." placeholder="Jordan Price, referee" />
            <TextAreaField name="body" label="What happened" rows={8} maxLength={10_000} hint="In the official’s words. Only the office sees it." />
            <FormFooter>
              <SubmitButton icon={<FilePlus2 className="size-4" />}>File the report</SubmitButton>
            </FormFooter>
          </StateForm>
        </CardBody>
      </Card>
    </>
  );
}
