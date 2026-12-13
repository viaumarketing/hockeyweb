// The scorekeeper's start page: the games this person can score, live first, then today's and the
// week ahead, across every league they score for. Big targets for a tablet at the rink.
import type { Metadata } from 'next';
import Link from 'next/link';
import { and, asc, eq, gte, inArray, lte, ne, or } from 'drizzle-orm';
import { ClipboardList, Radio } from 'lucide-react';
import { db } from '@/db';
import { games, leagues } from '@/db/schema';
import { BrandLogo } from '@/components/layout/BrandLogo';
import { TeamLogo } from '@/components/hockey/TeamLogo';
import { canScoreGame, isPlatformAdmin, rolesIn } from '@/lib/auth/permissions';
import { requireViewer } from '@/lib/auth/viewer';
import { addDays, formatDay, formatTime, todayIn } from '@/lib/dates';
import { periodLabel } from '@/lib/hockey/format';
import { decorate, type ScheduleGame } from '@/lib/hockey/queries';
import { getLeagueById, type League } from '@/lib/leagues';
import { platformName } from '@/lib/commerce/settings';

export const metadata: Metadata = { title: 'Your games' };

const AHEAD_DAYS = 7;

export default async function ScoreIndexPage() {
  const viewer = await requireViewer('/score');
  const admin = isPlatformAdmin(viewer);
  const leagueIds = admin
    ? (await db.select({ id: leagues.id }).from(leagues).where(eq(leagues.status, 'active'))).map(l => l.id)
    : [...new Set(viewer.memberships.filter(m => ['admin', 'scorekeeper', 'team'].includes(m.role)).map(m => m.leagueId))];

  const leagueRows = (await Promise.all(leagueIds.map(id => getLeagueById(id)))).filter((l): l is League => !!l);
  const byLeague = new Map(leagueRows.map(l => [l.id, l]));

  // a window wide enough for every time zone; each league's own "today" sorts it below
  const utcToday = new Date().toISOString().slice(0, 10);
  const rows = leagueIds.length
    ? await db.select().from(games).where(and(
      inArray(games.leagueId, leagueIds),
      ne(games.status, 'cancelled'),
      or(eq(games.status, 'live'), and(gte(games.date, addDays(utcToday, -1)), lte(games.date, addDays(utcToday, AHEAD_DAYS + 1)))),
    )).orderBy(asc(games.date), asc(games.time), asc(games.id))
    : [];

  const decorated: ScheduleGame[] = [];
  for (const id of new Set(rows.map(r => r.leagueId))) decorated.push(...await decorate(id, rows.filter(r => r.leagueId === id)));
  const order = new Map(rows.map((r, i) => [r.id, i]));
  decorated.sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0));

  const live: ScheduleGame[] = [];
  const today: ScheduleGame[] = [];
  const ahead: ScheduleGame[] = [];
  // team managers see their own teams' games; scorekeepers and admins the whole league
  const teamsOnly = (leagueId: number) => !admin && !rolesIn(viewer, leagueId).some(r => r === 'admin' || r === 'scorekeeper');
  const myTeams = new Set(viewer.memberships.filter(m => m.role === 'team' && m.teamId).map(m => m.teamId as number));
  for (const g of decorated) {
    const l = byLeague.get(g.leagueId);
    if (!l) continue;
    if (teamsOnly(g.leagueId) && !myTeams.has(g.homeTeamId) && !myTeams.has(g.awayTeamId)) continue;
    const day = todayIn(l.timezone);
    if (g.status === 'live') live.push(g);
    else if (g.date === day && (g.status === 'scheduled' || g.status === 'final' || g.status === 'postponed')) today.push(g);
    else if (g.date > day && g.date <= addDays(day, AHEAD_DAYS) && g.status === 'scheduled') ahead.push(g);
  }
  const multiLeague = byLeague.size > 1;
  const brand = await platformName();
  const roles = new Set(leagueIds.flatMap(id => rolesIn(viewer, id)));

  return (
    <div className="mx-auto max-w-3xl px-4 py-6 sm:py-10">
      <header className="mb-8 flex items-start justify-between gap-4">
        <div>
          <p className="flex items-center gap-3">
            <BrandLogo name={brand} height={28} />
            <span className="text-xs font-bold uppercase tracking-[0.18em] text-slate-400">Scoring</span>
          </p>
          <h1 className="mt-1 font-display text-4xl font-extrabold uppercase tracking-wide">Your games</h1>
          <p className="mt-1 text-sm text-slate-400">
            {admin ? 'Every league on the platform.'
              : roles.has('scorekeeper') || roles.has('admin') ? 'Games in the leagues you score for.'
                : roles.has('team') ? 'Your team’s games.' : 'Games you can score appear here.'}
          </p>
        </div>
        <Link href="/my" className="mt-2 shrink-0 rounded-lg border border-slate-700 px-3 py-2 text-sm font-semibold text-slate-200 hover:bg-slate-800">My Hockey</Link>
      </header>

      {!leagueIds.length ? (
        <Blank title="Nothing to score here">
          Scorekeepers, league admins and team managers see their games here. Ask your league office to add you.
        </Blank>
      ) : !live.length && !today.length && !ahead.length ? (
        <Blank title="No games this week">
          Games appear here on game day. The league office keeps the schedule.
        </Blank>
      ) : (
        <div className="space-y-8">
          {live.length > 0 && <Group title={<><Radio className="size-4 text-red-400" aria-hidden /> Live now</>} games={live} viewer={viewer} leagues={byLeague} showLeague={multiLeague} />}
          {today.length > 0 && <Group title="Today" games={today} viewer={viewer} leagues={byLeague} showLeague={multiLeague} />}
          {ahead.length > 0 && <Group title="This week" games={ahead.slice(0, 20)} viewer={viewer} leagues={byLeague} showLeague={multiLeague} showDay />}
        </div>
      )}
    </div>
  );
}

function Group({ title, games: list, viewer, leagues: byLeague, showLeague, showDay }: {
  title: React.ReactNode;
  games: ScheduleGame[];
  viewer: Awaited<ReturnType<typeof requireViewer>>;
  leagues: Map<number, League>;
  showLeague: boolean;
  showDay?: boolean;
}) {
  return (
    <section>
      <h2 className="mb-3 flex items-center gap-2 text-xs font-bold uppercase tracking-[0.16em] text-slate-400">{title}</h2>
      <ul className="space-y-3">
        {list.map(g => {
          const l = byLeague.get(g.leagueId)!;
          const can = canScoreGame(viewer, g);
          const final = g.status === 'final';
          const when = g.status === 'live'
            ? `${periodLabel(g.period, l.rules.periods.count) || 'Starting'}${g.intermission ? ' · Intermission' : ''}`
            : g.status === 'postponed' ? 'Postponed'
              : final ? 'Final'
                : `${showDay ? `${formatDay(g.date, 'short')} · ` : ''}${formatTime(g.time)}`;
          return (
            <li key={g.id} className="flex items-center gap-4 rounded-xl border border-slate-800 bg-slate-900 p-4">
              <div className="min-w-0 flex-1">
                <p className={`text-xs font-bold uppercase tracking-wider ${g.status === 'live' ? 'text-red-400' : 'text-slate-400'}`}>
                  {when}{showLeague ? ` · ${l.shortName || l.name}` : ''}{g.venueName ? ` · ${g.venueName}` : ''}
                </p>
                <div className="mt-2 space-y-1.5">
                  {[{ t: g.away, s: g.awayScore }, { t: g.home, s: g.homeScore }].map(({ t, s }) => (
                    <p key={t.id} className="flex items-center gap-2.5">
                      <TeamLogo team={t} size={26} />
                      <span className="min-w-0 flex-1 truncate font-semibold">{t.city ? `${t.city} ` : ''}{t.name}</span>
                      {g.status === 'live' || final ? <span className="font-display text-2xl font-extrabold tabular-nums">{s}</span> : null}
                    </p>
                  ))}
                </div>
              </div>
              <div className="flex shrink-0 flex-col gap-2">
                {can && !final && (
                  <Link href={`/score/${g.id}`} className="inline-flex h-12 min-w-28 items-center justify-center rounded-lg bg-red-600 px-5 text-base font-bold text-white hover:bg-red-500">
                    {g.status === 'live' ? 'Resume' : 'Score'}
                  </Link>
                )}
                {(final || g.status === 'live') && (
                  <Link href={`/score/${g.id}/sheet`} className="inline-flex h-10 items-center justify-center gap-1.5 rounded-lg border border-slate-700 px-4 text-sm font-semibold text-slate-200 hover:bg-slate-800">
                    <ClipboardList className="size-4" aria-hidden /> Game sheet
                  </Link>
                )}
                {!can && !final && g.status !== 'live' && <span className="text-xs text-slate-500">View only</span>}
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function Blank({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="rounded-xl border border-dashed border-slate-700 p-10 text-center">
      <p className="font-display text-2xl font-extrabold uppercase">{title}</p>
      <p className="mx-auto mt-2 max-w-md text-sm text-slate-400">{children}</p>
    </div>
  );
}
