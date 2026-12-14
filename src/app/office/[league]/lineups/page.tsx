import type { Metadata } from 'next';
import { CalendarDays, ClipboardCheck, Lock, Users } from 'lucide-react';
import { CheckField, FormFooter, StateForm, TextField } from '@/components/people/form';
import { TeamLogo } from '@/components/hockey/TeamLogo';
import { Badge } from '@/components/ui/Badge';
import { ButtonLink } from '@/components/ui/Button';
import { Card, CardBody, CardHeader } from '@/components/ui/Card';
import { Empty } from '@/components/ui/Empty';
import { Notice } from '@/components/ui/Notice';
import { PageHeader } from '@/components/ui/PageHeader';
import { SubmitButton } from '@/components/ui/SubmitButton';
import { formatDay, formatTime, localParts, todayIn } from '@/lib/dates';
import { teamsOffice } from '@/lib/people/context';
import { LINEUP_DAYS, leagueLineups, lineupGames, type LineupGame, type LineupSide } from '@/lib/people/lineups';
import { minutesText } from '@/lib/scoring/submissions';
import { saveLineupSettings } from './actions';

export const metadata: Metadata = { title: 'Lineups' };

/** "6:30 PM" on the day, "Dec 12, 6:30 PM" another day. */
function at(ms: number | Date, tz: string, day?: string): string {
  const p = localParts(ms, tz);
  return p.date === day ? formatTime(p.time) : `${formatDay(p.date, 'day')}, ${formatTime(p.time)}`;
}

function SideRow({ side, game, base, tz }: { side: LineupSide; game: LineupGame; base: string; tz: string }) {
  const { team, sent, lock } = side;
  const href = `${base}/lineups/${game.id}?team=${team.id}`;
  let status;
  if (sent?.appliedAt) status = <Badge tone="green">Used by the scorekeeper</Badge>;
  else if (sent) status = <Badge tone="blue">Sent</Badge>;
  else status = <Badge tone={lock.locked ? 'neutral' : 'amber'}>Not sent</Badge>;
  return (
    <li className="flex flex-wrap items-center gap-x-4 gap-y-2 py-3">
      <TeamLogo team={team} size={32} />
      <div className="min-w-0 flex-1">
        <p className="flex flex-wrap items-center gap-2 font-semibold text-slate-900">{team.city} {team.name} {status}</p>
        <p className="text-sm text-slate-500">
          {sent
            ? <>Sent by {sent.by} at {at(sent.at, tz, game.date)}{sent.appliedAt ? ` · used by ${sent.appliedBy} at ${at(sent.appliedAt, tz, game.date)}` : ''}</>
            : 'The scorekeeper sets the lineup at the console unless the team sends one.'}
        </p>
        <p className="mt-0.5 flex items-center gap-1.5 text-xs text-slate-500">
          {lock.locked
            ? <><Lock className="size-3.5" aria-hidden /> {lock.reason}</>
            : lock.lockAt ? <>Open until {at(lock.lockAt, tz, game.date)}</> : 'Open until the game starts'}
        </p>
      </div>
      <ButtonLink href={href} size="sm" variant={lock.locked ? 'ghost' : sent ? 'secondary' : 'primary'}>
        {lock.locked ? 'See the lineup' : sent ? 'Change the lineup' : 'Send lineup'}
      </ButtonLink>
    </li>
  );
}

export default async function LineupsPage({ params }: PageProps<'/office/[league]/lineups'>) {
  const o = await teamsOffice((await params).league);
  const settings = leagueLineups(o.league);
  const tz = o.league.timezone;
  const list = settings.teams || o.isAdmin ? await lineupGames(o.league, o.isAdmin ? 'all' : o.teamIds) : [];
  const days = new Map<string, LineupGame[]>();
  for (const g of list) days.set(g.date, [...(days.get(g.date) ?? []), g]);
  const today = todayIn(tz);

  return (
    <>
      <PageHeader title="Lineups"
        subtitle={`Teams send the players who dress for their games in the next ${LINEUP_DAYS} days: numbers, the starting goalie and the captains. The scorekeeper puts a lineup on the game sheet from the console.`} />

      {o.isAdmin && (
        <StateForm action={saveLineupSettings.bind(null, o.league.slug)} fieldPrefix="ls-" className="mb-6">
          <Card>
            <CardHeader title="Team lineups" subtitle={settings.teams ? `On: lineups lock ${settings.lockMinutes ? `${minutesText(settings.lockMinutes)} before the start` : 'at the start'}.` : 'Off: the scorekeeper sets the lineups at the console.'} />
            <CardBody className="space-y-4">
              <CheckField name="teams" checked={settings.teams} label="Teams send their lineups before games"
                hint="Team managers choose who dresses from their roster, with numbers, the starting goalie and the C and A. The scorekeeper uses the lineup in the console with one tap." />
              <TextField name="lockMinutes" label="Lineups lock this many minutes before the start" value={settings.lockMinutes} inputMode="numeric"
                className="max-w-xs" hint={`From 0 (at the start) to ${24 * 60}. A lineup also locks once the scorekeeper has used it.`} />
            </CardBody>
          </Card>
          <FormFooter className="border-0 pt-0">
            <SubmitButton pendingText="Saving…">Save lineup settings</SubmitButton>
          </FormFooter>
        </StateForm>
      )}

      {!settings.teams && !o.isAdmin ? (
        <Empty icon={<ClipboardCheck />} title="Team lineups are off">
          The league office hasn’t turned team lineups on. The scorekeeper sets the lineups at the console.
        </Empty>
      ) : (
        <>
          {!settings.teams && (
            <Notice tone="info" className="mb-4">Team lineups are off, so teams can’t send theirs yet. Turn them on above to let team managers send lineups.</Notice>
          )}
          {list.length ? (
            <div className="space-y-6">
              {[...days].map(([day, gamesOfDay]) => (
                <section key={day} aria-labelledby={`day-${day}`}>
                  <h2 id={`day-${day}`} className="mb-2 font-display text-lg font-bold uppercase tracking-wide text-slate-900">
                    {day === today ? 'Today' : formatDay(day, 'long')}
                  </h2>
                  <div className="space-y-3">
                    {gamesOfDay.map(g => (
                      <Card key={g.id}>
                        <CardHeader
                          title={`${g.away.abbr} at ${g.home.abbr}`}
                          subtitle={[g.time ? formatTime(g.time) : 'Time to be announced', g.venueName, g.gameNumber ? `Game ${g.gameNumber}` : null,
                            g.status === 'postponed' ? 'Postponed' : g.status === 'live' ? 'Under way' : g.status === 'final' ? 'Final' : null].filter(Boolean).join(' · ')}
                        />
                        <CardBody className="py-0">
                          <ul className="divide-y divide-slate-100">
                            {g.sides.map(s => <SideRow key={s.team.id} side={s} game={g} base={o.base} tz={tz} />)}
                          </ul>
                        </CardBody>
                      </Card>
                    ))}
                  </div>
                </section>
              ))}
            </div>
          ) : (
            <Empty icon={o.isAdmin ? <CalendarDays /> : <Users />} title={`No games in the next ${LINEUP_DAYS} days`}>
              {o.isAdmin ? 'Games on the schedule show here two weeks ahead.' : 'Your team’s games show here two weeks ahead.'}
            </Empty>
          )}
        </>
      )}
    </>
  );
}
