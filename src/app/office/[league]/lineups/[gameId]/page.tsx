import type { Metadata } from 'next';
import { eq } from 'drizzle-orm';
import { forbidden, notFound } from 'next/navigation';
import { db } from '@/db';
import { games } from '@/db/schema';
import { Notice } from '@/components/ui/Notice';
import { PageHeader } from '@/components/ui/PageHeader';
import { PillLinks } from '@/components/ui/Tabs';
import { formatDay, formatStamp, formatTime, localParts } from '@/lib/dates';
import { idOf, runsTeam, teamsOffice } from '@/lib/people/context';
import { lineupForm } from '@/lib/people/lineups';
import { sendLineup } from '../actions';
import { LineupForm } from './LineupForm';

export const metadata: Metadata = { title: 'Lineup' };

export default async function LineupPage({ params, searchParams }: PageProps<'/office/[league]/lineups/[gameId]'>) {
  const p = await params;
  const sp = await searchParams;
  const o = await teamsOffice(p.league);
  const gameId = idOf(p.gameId);
  if (!gameId) notFound();
  const [g] = await db.select({ leagueId: games.leagueId, homeTeamId: games.homeTeamId, awayTeamId: games.awayTeamId })
    .from(games).where(eq(games.id, gameId)).limit(1);
  if (!g || g.leagueId !== o.league.id) notFound();
  // the teams in this game this person sends for; ?team= picks one when it's both
  const allowed = [g.awayTeamId, g.homeTeamId].filter(t => runsTeam(o, t));
  if (!allowed.length) forbidden();
  const want = idOf(Array.isArray(sp.team) ? sp.team[0] : sp.team);
  const teamId = want && allowed.includes(want) ? want : allowed[0];
  const form = await lineupForm(o.league, gameId, teamId);
  if (!form) notFound();

  const tz = o.league.timezone;
  const { team, opponent, sent, lock, settings } = form;
  const away = form.home ? opponent : team;
  const home = form.home ? team : opponent;
  const back = `${o.base}/lineups`;
  const when = [formatDay(form.game.date, 'long'), form.game.time ? formatTime(form.game.time) : 'time to be announced', form.game.venueName].filter(Boolean).join(' · ');
  const locked = !settings.teams ? 'Team lineups are off. The league office turns them on under Lineups.' : lock.reason;
  const lockLine = lock.lockAt && !lock.locked ? (() => {
    const at = localParts(lock.lockAt, tz);
    return `You can change it until ${at.date === form.game.date ? formatTime(at.time) : `${formatDay(at.date, 'day')}, ${formatTime(at.time)}`}.`;
  })() : null;

  return (
    <>
      <PageHeader crumbs={[{ href: back, label: 'Lineups' }, { label: `${away.abbr} at ${home.abbr}` }]}
        title={`${team.city} ${team.name} lineup`}
        subtitle={`${form.home ? 'At home against' : 'Away at'} ${opponent.city} ${opponent.name} · ${when}`} />
      {allowed.length > 1 && (
        <PillLinks className="mb-4" items={allowed.map(id => {
          const t = id === team.id ? team : opponent;
          return { href: `${o.base}/lineups/${gameId}?team=${id}`, label: `${id === g.homeTeamId ? 'Home' : 'Visitors'}: ${t.city} ${t.name}`, active: id === team.id };
        })} />
      )}
      <div className="mb-6 space-y-3">
        {sent && (
          <Notice tone={sent.appliedAt ? 'success' : 'info'} title={`Sent by ${sent.by}, ${formatStamp(sent.at, tz)}`}>
            {sent.appliedAt
              ? `The scorekeeper (${sent.appliedBy}) put it on the game sheet, ${formatStamp(sent.appliedAt, tz)}.`
              : 'The scorekeeper sees it in the console. Sending it again replaces it.'}
          </Notice>
        )}
        {locked ? <Notice tone="warning" title="This lineup is locked">{locked}</Notice> : lockLine && <p className="text-sm text-slate-600">{lockLine}</p>}
      </div>
      <LineupForm
        action={sendLineup.bind(null, o.league.slug, gameId, team.id)}
        players={form.players.map(x => ({ ...x, birthdate: x.birthdate ?? null, isImport: !!x.isImport }))}
        limits={form.limits}
        start={form.start}
        locked={locked}
        sendLabel={sent ? 'Send the lineup again' : 'Send lineup'}
      />
    </>
  );
}
