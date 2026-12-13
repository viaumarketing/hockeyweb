import Link from 'next/link';
import { forbidden, notFound } from 'next/navigation';
import { and, desc, eq } from 'drizzle-orm';
import { ExternalLink, Trash2 } from 'lucide-react';
import { db } from '@/db';
import { players, rosterMoves } from '@/db/schema';
import { TeamLogo } from '@/components/hockey/TeamLogo';
import { PlayerForm } from '@/components/office/PlayerForm';
import { Avatar } from '@/components/ui/Avatar';
import { Badge } from '@/components/ui/Badge';
import { Card, CardBody, CardHeader } from '@/components/ui/Card';
import { PageHeader } from '@/components/ui/PageHeader';
import { SubmitButton } from '@/components/ui/SubmitButton';
import { formatDay } from '@/lib/dates';
import { ROSTER_STATUS_LABEL } from '@/lib/hockey/format';
import { leagueTeams, playerSeasons } from '@/lib/hockey/queries';
import { office, toId } from '@/lib/office/context';
import { playerHasGames, playerOnTeams } from '@/lib/office/rosters';
import { deletePlayer, updatePlayer } from '../actions';

export const metadata = { title: 'Player' };

const MOVE: Record<string, string> = { added: 'Added', ap: 'Called up (AP)', released: 'Released', moved: 'Moved' };

export default async function PlayerPage({ params }: PageProps<'/office/[league]/players/[id]'>) {
  const { league: slug, id } = await params;
  const o = await office(slug);
  const playerId = toId(id);
  if (!playerId) notFound();
  const [p] = await db.select().from(players).where(and(eq(players.id, playerId), eq(players.leagueId, o.league.id))).limit(1);
  if (!p) notFound();
  if (!o.isAdmin && !(await playerOnTeams(o.league.id, p.id, o.teamIds))) forbidden();
  const [history, tm, moves, played] = await Promise.all([
    playerSeasons(p.id),
    leagueTeams(o.league.id),
    db.select().from(rosterMoves).where(and(eq(rosterMoves.playerId, p.id), eq(rosterMoves.leagueId, o.league.id))).orderBy(desc(rosterMoves.date), desc(rosterMoves.id)).limit(20),
    o.isAdmin ? playerHasGames(p.id) : Promise.resolve(true),
  ]);

  return (
    <>
      <PageHeader
        crumbs={[{ href: `${o.base}/players`, label: 'Players' }, { label: `${p.firstName} ${p.lastName}` }]}
        title={<span className="flex items-center gap-3"><Avatar name={`${p.firstName} ${p.lastName}`} photoKey={p.photoKey} size={48} />{p.firstName} {p.lastName}</span>}
        actions={<a href={`/${o.league.slug}/players/${p.id}`} target="_blank" rel="noreferrer" className="link inline-flex items-center gap-1 text-sm">Public page <ExternalLink className="size-3.5" /></a>}
      />
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <Card>
          <CardHeader title="Details" />
          <CardBody><PlayerForm action={updatePlayer.bind(null, slug, p.id)} player={p} submitLabel="Save player" /></CardBody>
        </Card>
        <div className="space-y-6">
          <Card>
            <CardHeader title="Rosters" />
            {history.length ? (
              <ul className="divide-y divide-slate-100">
                {history.map(h => {
                  const t = tm.get(h.teamId);
                  return (
                    <li key={h.rosterId} className="flex items-center gap-3 px-5 py-2.5 text-sm">
                      {t && <TeamLogo team={t} size={24} />}
                      <span className="min-w-0 flex-1">
                        <Link href={`${o.base}/teams/${h.teamId}/roster?season=${h.seasonId}`} className="block truncate font-medium hover:underline">{t ? `${t.city} ${t.name}` : 'Team'}</Link>
                        <span className="block text-xs text-slate-500">{h.seasonName}{h.number ? ` · #${h.number}` : ''}{h.letter ? ` · ${h.letter}` : ''}</span>
                      </span>
                      {h.status !== 'active' && <Badge tone={h.status === 'ap' ? 'purple' : 'neutral'}>{ROSTER_STATUS_LABEL[h.status] ?? h.status}</Badge>}
                    </li>
                  );
                })}
              </ul>
            ) : <CardBody><p className="text-sm text-slate-500">Not on any roster yet.</p></CardBody>}
          </Card>
          {moves.length > 0 && (
            <Card>
              <CardHeader title="Moves" />
              <ul className="divide-y divide-slate-100">
                {moves.map(m => (
                  <li key={m.id} className="px-5 py-2.5 text-sm">
                    <span className="font-medium">{MOVE[m.kind] ?? m.kind}</span>
                    {' · '}{tm.get(m.teamId)?.abbr}{m.otherTeamId ? ` from ${tm.get(m.otherTeamId)?.abbr}` : ''}
                    <span className="block text-xs text-slate-500">{formatDay(m.date, 'medium')}</span>
                  </li>
                ))}
              </ul>
            </Card>
          )}
          {o.isAdmin && !played && (
            <form action={deletePlayer.bind(null, slug, p.id)}>
              <SubmitButton variant="ghost" size="sm" icon={<Trash2 className="size-4" />} confirm={`Delete ${p.firstName} ${p.lastName}? They have never played a game.`}>Delete this player</SubmitButton>
            </form>
          )}
        </div>
      </div>
    </>
  );
}
