// The league office's extra cards on a game's page: the result without a scoresheet (a final score,
// making it official), the game's discipline (its suspensions, a suspension for any of its
// penalties, its incident reports) and its recap. Server components: each loads its own rows.
import Link from 'next/link';
import { and, asc, desc, eq } from 'drizzle-orm';
import { BadgeCheck, FilePlus2, Gavel, Newspaper, RefreshCw, Send, Trash2, Undo2 } from 'lucide-react';
import { db } from '@/db';
import { divisions, gameEvents, incidentReports, players, seasonTeams } from '@/db/schema';
import { Badge } from '@/components/ui/Badge';
import { ButtonLink } from '@/components/ui/Button';
import { Card, CardBody, CardHeader } from '@/components/ui/Card';
import { Input, Label, Select } from '@/components/ui/Field';
import { SubmitButton } from '@/components/ui/SubmitButton';
import { formatStamp, todayIn } from '@/lib/dates';
import type { Office } from '@/lib/office/context';
import { unplayedGames, type GameRow } from '@/lib/office/games';
import { suspensionsForGame } from '@/lib/people/discipline';
import { recapInfo } from '@/lib/scoring/recap';
import { clearUnplayedGames, enterScore, makeOfficial, publishRecap, rewriteRecap } from '@/app/office/[league]/games/actions';

type Team = { id: number; abbr: string | null; name: string; city: string } | undefined;
const label = (t: Team) => (t ? t.abbr || t.name : '?');

/** A final score typed in the office, and making a final result official. League admins. */
export function ResultCard({ o, g, home, away, events }: { o: Office; g: GameRow; home: Team; away: Team; events: number }) {
  const slug = o.league.slug;
  if (g.status === 'final') {
    return (
      <Card>
        <CardHeader title="Official result" />
        <CardBody className="space-y-3 text-sm">
          {g.officialAt ? (
            <>
              <p className="flex items-center gap-2 text-slate-700"><BadgeCheck className="size-4 text-green-600" aria-hidden />
                Official since {formatStamp(g.officialAt, o.league.timezone)}{g.officialBy ? ', confirmed by the office' : ', signed by the referee'}.</p>
              {g.officialBy && (
                <form action={makeOfficial.bind(null, slug, g.id, false)}>
                  <SubmitButton variant="ghost" size="sm" icon={<Undo2 className="size-4" aria-hidden />} confirm="Take back the official result? The game stays final.">Take it back</SubmitButton>
                </form>
              )}
            </>
          ) : (
            <>
              <p className="text-slate-600">The referee hasn’t signed the game sheet. When the league has the result some other way (a paper sheet, an email), confirm it here.</p>
              <form action={makeOfficial.bind(null, slug, g.id, true)}>
                <SubmitButton variant="secondary" size="sm" icon={<BadgeCheck className="size-4" aria-hidden />} confirm={`Make ${label(away)} ${g.awayScore}, ${label(home)} ${g.homeScore} official without the referee’s signature?`}>
                  Make it official
                </SubmitButton>
              </form>
            </>
          )}
        </CardBody>
      </Card>
    );
  }
  if (g.status === 'live' || g.status === 'cancelled' || g.date > todayIn(o.league.timezone)) return null;
  return (
    <Card>
      <CardHeader title="Enter the final score" subtitle={events ? 'This game has a scoresheet: finish it in the scoring console.' : 'Only the score: it counts in the standings, and no player gets stats.'} />
      {!events && (
        <CardBody>
          <form action={enterScore.bind(null, slug, g.id)} className="space-y-3">
            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label htmlFor="awayScore">{label(away)}</Label>
                <Input id="awayScore" name="awayScore" type="number" min={0} max={99} required inputMode="numeric" className="tabular-nums" />
              </div>
              <div>
                <Label htmlFor="homeScore">{label(home)}</Label>
                <Input id="homeScore" name="homeScore" type="number" min={0} max={99} required inputMode="numeric" className="tabular-nums" />
              </div>
            </div>
            <div>
              <Label htmlFor="finalType">Decided in</Label>
              <Select id="finalType" name="finalType" defaultValue="REG">
                <option value="REG">Regulation time</option>
                <option value="OT">Overtime</option>
                {o.league.rules.periods.shootout && g.gameType !== 'playoff' && <option value="SO">A shootout (count it as a goal)</option>}
              </Select>
            </div>
            <SubmitButton size="sm" className="w-full" confirm="Save this final score? The game goes final.">Save the final score</SubmitButton>
          </form>
        </CardBody>
      )}
    </Card>
  );
}

const REPORT_TONE = { open: 'amber', closed: 'neutral' } as const;

/** The game's suspensions, a suspension for any of its penalties, and its incident reports. League admins. */
export async function DisciplineCard({ o, g, teams }: { o: Office; g: GameRow; teams: Map<number, NonNullable<Team>> }) {
  const [susp, penalties, reports] = await Promise.all([
    suspensionsForGame(o.league.id, g.id),
    db.select({
      id: gameEvents.id, teamId: gameEvents.teamId, infraction: gameEvents.infraction, pim: gameEvents.pim, period: gameEvents.period,
      first: players.firstName, last: players.lastName,
    }).from(gameEvents).leftJoin(players, eq(players.id, gameEvents.playerId))
      .where(and(eq(gameEvents.gameId, g.id), eq(gameEvents.type, 'penalty'))).orderBy(asc(gameEvents.period), asc(gameEvents.elapsed), asc(gameEvents.id)),
    db.select({ id: incidentReports.id, kind: incidentReports.kind, personName: incidentReports.personName, status: incidentReports.status, createdAt: incidentReports.createdAt,
      first: players.firstName, last: players.lastName })
      .from(incidentReports).leftJoin(players, eq(players.id, incidentReports.playerId))
      .where(and(eq(incidentReports.gameId, g.id), eq(incidentReports.leagueId, o.league.id))).orderBy(desc(incidentReports.createdAt)),
  ]);
  const given = susp.filter(x => x.s.gameId === g.id);
  const served = susp.filter(x => x.s.gameId !== g.id);
  const d = `${o.base}/discipline`;
  const abbr = (id: number | null) => (id ? label(teams.get(id)) : '');
  return (
    <Card>
      <CardHeader
        title="Discipline"
        action={<ButtonLink href={`${d}/reports/new?game=${g.id}`} variant="ghost" size="xs" icon={<FilePlus2 className="size-3.5" aria-hidden />}>File a report</ButtonLink>}
      />
      <CardBody className="space-y-4 text-sm">
        {given.length + served.length === 0 && penalties.length === 0 && reports.length === 0 && (
          <p className="text-slate-500">No penalty, suspension or report for this game.</p>
        )}
        {given.length > 0 && (
          <section>
            <h3 className="eyebrow mb-1">Suspensions from this game</h3>
            <ul className="space-y-1">
              {given.map(({ s }) => (
                <li key={s.id}><Link href={`${d}/suspensions/${s.id}`} className="font-medium hover:underline">{s.who}</Link> <span className="text-slate-500">· {s.infraction} · {s.lengthText}</span></li>
              ))}
            </ul>
          </section>
        )}
        {served.length > 0 && (
          <section>
            <h3 className="eyebrow mb-1">Serving a suspension in this game</h3>
            <ul className="space-y-1">
              {served.map(({ s, nth }) => (
                <li key={s.id}><Link href={`${d}/suspensions/${s.id}`} className="font-medium hover:underline">{s.who}</Link> <span className="text-slate-500">· game {nth} of the suspension</span></li>
              ))}
            </ul>
          </section>
        )}
        {penalties.length > 0 && (
          <section>
            <h3 className="eyebrow mb-1">Penalties</h3>
            <ul className="divide-y divide-slate-100">
              {penalties.map(p => {
                const has = given.find(x => x.s.eventId === p.id);
                return (
                  <li key={p.id} className="flex items-center justify-between gap-2 py-1.5">
                    <span className="min-w-0">
                      <span className="font-medium text-slate-800">{p.first ? `${p.first} ${p.last}` : 'Bench'}</span>
                      <span className="text-slate-500"> · {abbr(p.teamId)} · {p.infraction || 'Penalty'}{p.pim ? ` (${p.pim} min)` : ''}</span>
                    </span>
                    {has
                      ? <Link href={`${d}/suspensions/${has.s.id}`} className="shrink-0 text-xs font-medium text-brand hover:underline">Suspended</Link>
                      : <ButtonLink href={`${d}/suspensions/new?event=${p.id}`} variant="ghost" size="xs" icon={<Gavel className="size-3.5" aria-hidden />}>Suspend…</ButtonLink>}
                  </li>
                );
              })}
            </ul>
          </section>
        )}
        {reports.length > 0 && (
          <section>
            <h3 className="eyebrow mb-1">Incident reports</h3>
            <ul className="space-y-1">
              {reports.map(r => (
                <li key={r.id} className="flex items-center justify-between gap-2">
                  <Link href={`${d}/reports/${r.id}`} className="min-w-0 truncate font-medium hover:underline">{r.kind}{r.first ? `: ${r.first} ${r.last}` : r.personName ? `: ${r.personName}` : ''}</Link>
                  <Badge tone={REPORT_TONE[r.status as keyof typeof REPORT_TONE] ?? 'neutral'}>{r.status === 'open' ? 'To decide' : 'Decided'}</Badge>
                </li>
              ))}
            </ul>
          </section>
        )}
      </CardBody>
    </Card>
  );
}

/** The game's recap: write it again from the sheet, publish it. League admins, final games. */
export async function RecapCard({ o, g }: { o: Office; g: GameRow }) {
  if (g.status !== 'final') return null;
  const info = await recapInfo(g.id);
  const story = info?.story ?? null;
  const slug = o.league.slug;
  return (
    <Card>
      <CardHeader title="Recap" action={story ? <Link href={`${o.base}/news/${story.id}`} className="text-sm font-medium text-brand hover:underline">Edit</Link> : undefined} />
      <CardBody className="space-y-3 text-sm">
        {story ? (
          <p className="flex flex-wrap items-center gap-2">
            <Newspaper className="size-4 text-slate-400" aria-hidden />
            <span className="min-w-0 flex-1 font-medium text-slate-800">{story.title}</span>
            <Badge tone={story.status === 'published' ? 'green' : 'amber'}>{story.status === 'published' ? 'Published' : 'Draft'}</Badge>
          </p>
        ) : <p className="text-slate-600">{info ? 'The recap story was deleted.' : 'No recap yet.'}</p>}
        {info?.edited && <p className="text-xs text-slate-500">Someone edited it: writing it again replaces their changes.</p>}
        <div className="flex flex-wrap gap-2">
          <form action={rewriteRecap.bind(null, slug, g.id)}>
            <SubmitButton variant="secondary" size="sm" icon={<RefreshCw className="size-4" aria-hidden />} pendingText="Writing…"
              confirm={info?.edited ? 'Write the recap again from the game sheet? The edits made to it are replaced.' : undefined}>
              {story ? 'Write it again' : 'Write the recap'}
            </SubmitButton>
          </form>
          {story && story.status !== 'published' && (
            <form action={publishRecap.bind(null, slug, g.id)}>
              <SubmitButton size="sm" icon={<Send className="size-4" aria-hidden />}>Publish</SubmitButton>
            </form>
          )}
        </div>
      </CardBody>
    </Card>
  );
}

/** Delete a season's unplayed games, or a division's, with a confirmation. League admins, games list. */
export async function ClearUnplayedCard({ o, seasonId }: { o: Office; seasonId: number }) {
  const [ids, divs] = await Promise.all([
    unplayedGames(o.league.id, seasonId),
    db.selectDistinct({ id: divisions.id, name: divisions.name }).from(divisions)
      .innerJoin(seasonTeams, and(eq(seasonTeams.divisionId, divisions.id), eq(seasonTeams.seasonId, seasonId)))
      .where(eq(divisions.leagueId, o.league.id)).orderBy(divisions.name),
  ]);
  if (!ids.length) return null;
  return (
    <details className="mt-6 rounded-card border border-slate-200 bg-white">
      <summary className="cursor-pointer px-5 py-3 text-sm font-medium text-slate-700">Clear unplayed games…</summary>
      <form action={clearUnplayedGames.bind(null, o.league.slug)} className="space-y-3 border-t border-slate-100 px-5 py-4 text-sm">
        <input type="hidden" name="seasonId" value={seasonId} />
        <p className="text-slate-600">
          Deletes the season’s games that were never played ({ids.length} now: scheduled or postponed, with nothing on their scoresheet), to build the
          schedule again. Played games, cancelled games and playoff series games stay.
        </p>
        {divs.length > 1 && (
          <div className="max-w-xs">
            <Label htmlFor="clearDivision">Games of</Label>
            <Select id="clearDivision" name="divisionId" defaultValue="">
              <option value="">The whole season</option>
              {divs.map(d => <option key={d.id} value={d.id}>The {d.name} division’s teams</option>)}
            </Select>
          </div>
        )}
        <label className="flex items-center gap-2 text-slate-700">
          <input type="checkbox" name="confirm" className="size-4 accent-[var(--brand)]" required /> Yes, delete the unplayed games
        </label>
        <SubmitButton variant="danger" size="sm" icon={<Trash2 className="size-4" aria-hidden />} confirm="Delete the unplayed games? This can’t be undone.">Clear unplayed games</SubmitButton>
      </form>
    </details>
  );
}
