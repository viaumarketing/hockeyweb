import Link from 'next/link';
import { notFound } from 'next/navigation';
import { AlertTriangle, Trash2 } from 'lucide-react';
import { ActionForm } from '@/components/office/ActionForm';
import { OfficialFields } from '@/components/office/OfficialFields';
import { Badge } from '@/components/ui/Badge';
import { Card, CardBody, CardHeader } from '@/components/ui/Card';
import { PageHeader } from '@/components/ui/PageHeader';
import { SubmitButton } from '@/components/ui/SubmitButton';
import { formatDay, formatTime, todayIn } from '@/lib/dates';
import { leagueTeams } from '@/lib/hockey/queries';
import { officeScorekeeper, toId } from '@/lib/office/context';
import { allClashes, ROLE_LABEL, type OfficialRole } from '@/lib/office/crews';
import { leagueOfficial, officialGames } from '@/lib/office/officials';
import { deleteOfficial, updateOfficial } from '../actions';

export async function generateMetadata({ params }: PageProps<'/office/[league]/officials/[id]'>) {
  return { title: `Official ${(await params).id}` };
}

export default async function OfficialPage({ params }: PageProps<'/office/[league]/officials/[id]'>) {
  const { league: slug, id } = await params;
  const o = await officeScorekeeper(slug);
  const off = await leagueOfficial(o.league.id, toId(id));
  if (!off) notFound();
  const [rows, tm] = await Promise.all([officialGames(o.league.id, off.id), leagueTeams(o.league.id)]);
  const today = todayIn(o.league.timezone);
  const name = `${off.firstName} ${off.lastName}`;
  const b = o.base;
  const live = rows.filter(r => !r.game.autoCancelled && r.game.status !== 'cancelled');
  const upcoming = live.filter(r => (r.game.status === 'scheduled' || r.game.status === 'postponed') && r.game.date >= today);
  const worked = live.filter(r => r.game.status === 'final' || r.game.status === 'live').reverse();
  const games = new Map(live.map(r => [r.game.id, { ...r.game, time: r.game.time ? r.game.time.slice(0, 5) : null }]));
  const clashes = allClashes(live.map(r => ({ gameId: r.game.id, officialId: off.id })), games);
  const clashOf = new Map<number, string>();
  for (const c of clashes) {
    clashOf.set(c.a.id, `Also works ${formatTime(c.b.time)} that day`);
    clashOf.set(c.b.id, `Also works ${formatTime(c.a.time)} that day`);
  }
  const vs = (g: { homeTeamId: number; awayTeamId: number }) => `${tm.get(g.awayTeamId)?.abbr ?? '?'} at ${tm.get(g.homeTeamId)?.abbr ?? '?'}`;

  const gameList = (list: typeof live, empty: string) => (list.length ? (
    <ul className="divide-y divide-slate-100">
      {list.map(r => (
        <li key={r.game.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-5 py-2.5 text-sm">
          <span className="w-28 shrink-0 font-medium">{formatDay(r.game.date, 'short')}</span>
          <span className="w-20 shrink-0 text-slate-500">{formatTime(r.game.time)}</span>
          <Link href={`${b}/games/${r.game.id}`} className="min-w-0 flex-1 font-semibold hover:underline">{vs(r.game)}</Link>
          <span className="text-xs text-slate-500">{ROLE_LABEL[r.role as OfficialRole] ?? r.role}</span>
          {r.game.status === 'postponed' && <Badge tone="amber">Postponed</Badge>}
          {r.game.status === 'final' && <span className="tabular-nums text-slate-600">{r.game.awayScore}–{r.game.homeScore}</span>}
          {clashOf.has(r.game.id) && r.game.status !== 'final' && (
            <span className="flex w-full items-center gap-1 text-xs font-medium text-amber-700 sm:w-auto"><AlertTriangle className="size-3.5" aria-hidden /> {clashOf.get(r.game.id)}</span>
          )}
        </li>
      ))}
    </ul>
  ) : <CardBody><p className="text-sm text-slate-500">{empty}</p></CardBody>);

  return (
    <>
      <PageHeader
        eyebrow={`${ROLE_LABEL[off.role as OfficialRole] ?? off.role}${off.number ? ` · #${off.number}` : ''}${off.level ? ` · ${off.level}` : ''}`}
        title={name}
        crumbs={[{ href: `${b}/officials`, label: 'Officials' }, { label: name }]}
        actions={!off.active ? <Badge>Inactive</Badge> : undefined}
      />
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_22rem]">
        <div className="min-w-0 space-y-6">
          <Card>
            <CardHeader title="Coming up" subtitle={`${upcoming.length} game${upcoming.length === 1 ? '' : 's'}`} />
            {gameList(upcoming, 'No games assigned.')}
          </Card>
          <Card>
            <CardHeader title="Worked" subtitle={`${worked.length} game${worked.length === 1 ? '' : 's'}`} />
            {gameList(worked, 'No games worked yet.')}
          </Card>
        </div>
        {o.isAdmin ? (
          <div className="space-y-6">
            <Card className="self-start">
              <CardHeader title="Details" />
              <CardBody>
                <ActionForm action={updateOfficial.bind(null, slug, off.id)}>
                  <OfficialFields v={off} />
                  <SubmitButton>Save</SubmitButton>
                </ActionForm>
              </CardBody>
            </Card>
            <Card>
              <CardBody>
                {worked.some(r => r.game.status === 'final') ? (
                  <p className="text-sm text-slate-500">{name} has worked games, which keep their name: make them inactive instead of removing them.</p>
                ) : (
                  <form action={deleteOfficial.bind(null, slug, off.id)}>
                    <SubmitButton variant="ghost" size="sm" className="text-red-700 hover:bg-red-50" icon={<Trash2 className="size-4" aria-hidden />} confirm={`Remove ${name}? Their ${upcoming.length} upcoming assignment${upcoming.length === 1 ? '' : 's'} go too.`}>
                      Remove {off.firstName}
                    </SubmitButton>
                  </form>
                )}
              </CardBody>
            </Card>
          </div>
        ) : (
          <Card className="self-start">
            <CardHeader title="Details" />
            <CardBody className="space-y-1 text-sm text-slate-700">
              <p>{ROLE_LABEL[off.role as OfficialRole] ?? off.role}{off.number ? `, #${off.number}` : ''}</p>
              {off.level && <p>{off.level}</p>}
              <p className="text-xs text-slate-500">Contact details are kept by the league office.</p>
            </CardBody>
          </Card>
        )}
      </div>
    </>
  );
}
