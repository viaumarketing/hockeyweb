import Link from 'next/link';
import { asc, eq } from 'drizzle-orm';
import { CalendarDays, CalendarPlus, Download, ListChecks } from 'lucide-react';
import { db } from '@/db';
import { venues } from '@/db/schema';
import { ClearUnplayedCard } from '@/components/office/GameOfficeCards';
import { GameList } from '@/components/office/GameList';
import { AutoSubmitSelect, SeasonSelect } from '@/components/office/client';
import { ButtonLink } from '@/components/ui/Button';
import { Card, CardHeader } from '@/components/ui/Card';
import { Empty } from '@/components/ui/Empty';
import { PageHeader } from '@/components/ui/PageHeader';
import { PillLinks } from '@/components/ui/Tabs';
import { canScoreGame } from '@/lib/auth/permissions';
import { MONTHS_LONG, todayIn } from '@/lib/dates';
import { scheduleFor, seasonTeamList, type ScheduleGame } from '@/lib/hockey/queries';
import { listSeasons } from '@/lib/leagues';
import { office, officeSeason, qs, toId } from '@/lib/office/context';
import { isTeamInGame, matchesStatus, readStatusFilter, STATUS_FILTERS, type StatusFilter } from '@/lib/office/games';

export const metadata = { title: 'Games' };

const TYPES = { regular: 'Regular season', playoff: 'Playoffs', exhibition: 'Exhibition' } as const;
type TypeKey = keyof typeof TYPES;

const monthName = (ym: string) => `${MONTHS_LONG[Number(ym.slice(5, 7)) - 1]} ${ym.slice(0, 4)}`;

export default async function GamesPage({ params, searchParams }: PageProps<'/office/[league]/games'>) {
  const slug = (await params).league;
  const sp = await searchParams;
  const o = await office(slug);
  const [season, seasons] = await Promise.all([officeSeason(o, sp.season), listSeasons(o.league.id)]);
  const b = o.base;

  if (!season) {
    return (
      <>
        <PageHeader title="Games" />
        <Empty
          icon={<CalendarDays />}
          title="No season yet"
          action={o.isAdmin ? <ButtonLink href={`${b}/seasons`}>Create a season</ButtonLink> : undefined}
        >
          Games belong to a season. {o.isAdmin ? 'Create one first.' : 'The league office hasn’t created one yet.'}
        </Empty>
      </>
    );
  }

  // team managers see their own teams' games; everyone else sees the league's
  const mineOnly = !o.isAdmin && !o.isScorekeeper && !o.isEditor;
  const seasonTeams = await seasonTeamList(o.league.id, season.id);
  const teamChoices = mineOnly ? seasonTeams.filter(t => o.teamIds.includes(t.id)) : seasonTeams;
  const wantTeam = toId(sp.team);
  const teamId = wantTeam && (!mineOnly || o.teamIds.includes(wantTeam)) ? wantTeam : null;
  const type = (qs(sp.type) in TYPES ? qs(sp.type) : null) as TypeKey | null;
  const status: StatusFilter | null = qs(sp.view) === 'late' ? 'late' : readStatusFilter(qs(sp.status));
  const month = /^\d{4}-\d{2}$/.test(qs(sp.month)) ? qs(sp.month) : null;

  const [list, venueRows] = await Promise.all([
    scheduleFor(o.league, season.id, { teamId: teamId ?? undefined, gameType: type ?? undefined, withUnneeded: status === 'cancelled' }),
    db.select({ id: venues.id, name: venues.name }).from(venues).where(eq(venues.leagueId, o.league.id)).orderBy(asc(venues.name)),
  ]);
  const today = todayIn(o.league.timezone);
  const now = Date.now();
  const visible = mineOnly ? list.filter(g => isTeamInGame(g, o.teamIds)) : list;
  const counts = Object.fromEntries((Object.keys(STATUS_FILTERS) as StatusFilter[]).map(k => [k, visible.filter(g => matchesStatus(g, k, today, now)).length]));
  const byStatus = visible.filter(g => matchesStatus(g, status, today, now));
  const months = [...new Set(byStatus.map(g => g.date.slice(0, 7)))].sort();
  const shown = month ? byStatus.filter(g => g.date.startsWith(month)) : byStatus;
  const groups = new Map<string, ScheduleGame[]>();
  for (const g of shown) groups.set(g.date.slice(0, 7), [...(groups.get(g.date.slice(0, 7)) || []), g]);
  const venueName = new Map(venueRows.map(v => [v.id, v.name]));
  const regulation = o.league.rules.periods.count;

  const link = (over: Record<string, string | null>) => {
    const p = new URLSearchParams();
    const cur: Record<string, string | null> = {
      season: season.isCurrent ? null : String(season.id), team: teamId ? String(teamId) : null, type, status, month,
    };
    for (const [k, v] of Object.entries({ ...cur, ...over })) if (v) p.set(k, v);
    const s = p.toString();
    return s ? `${b}/games?${s}` : `${b}/games`;
  };
  const csv = new URLSearchParams({ season: String(season.id) });
  if (teamId) csv.set('team', String(teamId));
  if (type) csv.set('type', type);
  const statusPills = (o.isAdmin || o.isScorekeeper ? Object.keys(STATUS_FILTERS) : Object.keys(STATUS_FILTERS).filter(k => k !== 'unsigned')) as StatusFilter[];
  const todayMonth = today.slice(0, 7);

  return (
    <>
      <PageHeader
        title="Games"
        subtitle={`${season.name} · ${visible.length} game${visible.length === 1 ? '' : 's'}${mineOnly ? ' of your team' : ''}`}
        actions={
          <>
            <ButtonLink href={`${b}/games/schedule.csv?${csv}`} variant="secondary" size="sm" icon={<Download className="size-4" aria-hidden />} prefetch={false}>CSV</ButtonLink>
            {o.isAdmin && <ButtonLink href={`${b}/schedule?season=${season.id}`} variant="secondary" size="sm" icon={<CalendarDays className="size-4" aria-hidden />}>Schedule builder</ButtonLink>}
            {o.isAdmin && <ButtonLink href={`${b}/games/new?season=${season.id}`} size="sm" icon={<CalendarPlus className="size-4" aria-hidden />}>Add game</ButtonLink>}
          </>
        }
      />

      <div className="mb-5 space-y-3">
        <div className="flex flex-wrap items-center gap-3">
          <SeasonSelect seasons={seasons} value={season.id} />
          {teamChoices.length > 1 && (
            <form action={`${b}/games`} className="flex items-center gap-2">
              {!season.isCurrent && <input type="hidden" name="season" value={season.id} />}
              {type && <input type="hidden" name="type" value={type} />}
              {status && <input type="hidden" name="status" value={status} />}
              {month && <input type="hidden" name="month" value={month} />}
              <label htmlFor="team-filter" className="text-sm font-medium text-slate-600">Team</label>
              <AutoSubmitSelect id="team-filter" name="team" defaultValue={teamId ?? ''} className="h-9 w-auto min-w-40">
                <option value="">{mineOnly ? 'All my teams' : 'All teams'}</option>
                {teamChoices.map(t => <option key={t.id} value={t.id}>{t.city} {t.name}</option>)}
              </AutoSubmitSelect>
              <noscript><button type="submit" className="text-sm font-semibold text-brand">Show</button></noscript>
            </form>
          )}
        </div>
        <PillLinks
          items={[
            { href: link({ type: null, month: null }), label: 'All types', active: !type },
            ...(Object.keys(TYPES) as TypeKey[]).map(k => ({ href: link({ type: k, month: null }), label: TYPES[k], active: type === k })),
          ]}
        />
        <PillLinks
          items={[
            { href: link({ status: null, month: null }), label: 'Any status', active: !status },
            ...statusPills.filter(k => counts[k] > 0 || status === k).map(k => ({
              href: link({ status: k, month: null }), label: `${STATUS_FILTERS[k]} · ${counts[k]}`, active: status === k,
            })),
          ]}
        />
        {months.length > 1 && (
          <nav aria-label="Months" className="no-scrollbar -mx-1 flex gap-1 overflow-x-auto px-1">
            <Link href={link({ month: null })} aria-current={!month ? 'page' : undefined} className={monthClass(!month)}>All months</Link>
            {months.map(m => (
              <Link key={m} href={link({ month: m })} aria-current={month === m ? 'page' : undefined} className={monthClass(month === m)}>
                {MONTHS_LONG[Number(m.slice(5, 7)) - 1].slice(0, 3)}{m.slice(0, 4) !== todayMonth.slice(0, 4) ? ` ${m.slice(2, 4)}` : ''}
              </Link>
            ))}
          </nav>
        )}
      </div>

      {shown.length ? (
        <div className="space-y-5">
          {[...groups.entries()].map(([m, gs]) => (
            <Card key={m}>
              <CardHeader title={monthName(m)} subtitle={`${gs.length} game${gs.length === 1 ? '' : 's'}`} className={m === todayMonth ? 'bg-brand-soft/40' : undefined} />
              <GameList
                games={gs}
                base={b}
                canScore={g => canScoreGame(o.viewer, g)}
                venueName={g => g.venueName || (g.venueId ? venueName.get(g.venueId) ?? null : null)}
                regulation={regulation}
              />
            </Card>
          ))}
        </div>
      ) : (
        <Empty
          icon={<ListChecks />}
          title={visible.length ? 'No games match' : 'No games in this season yet'}
          action={visible.length
            ? <ButtonLink href={link({ status: null, type: null, month: null, team: null })} variant="secondary">Show every game</ButtonLink>
            : o.isAdmin ? <ButtonLink href={`${b}/schedule?season=${season.id}`}>Build the schedule</ButtonLink> : undefined}
        >
          {visible.length
            ? 'Try another status, type or month.'
            : o.isAdmin ? 'Generate a season of games with the schedule builder, import a spreadsheet, or add games one at a time.' : 'The league office hasn’t added games yet.'}
        </Empty>
      )}
      {o.isAdmin && <ClearUnplayedCard o={o} seasonId={season.id} />}
    </>
  );
}

function monthClass(active: boolean) {
  return `shrink-0 rounded-md px-2.5 py-1 text-sm font-medium ${active ? 'bg-slate-900 text-white' : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'}`;
}
