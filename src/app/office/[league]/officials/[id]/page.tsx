import Link from 'next/link';
import { notFound } from 'next/navigation';
import { AlertTriangle, CalendarX2, Mail, Trash2, UserCheck, Wallet, X } from 'lucide-react';
import { ActionForm } from '@/components/office/ActionForm';
import { AwayFields } from '@/components/office/AwayFields';
import { OfficialFields } from '@/components/office/OfficialFields';
import { Badge } from '@/components/ui/Badge';
import { ButtonLink } from '@/components/ui/Button';
import { Card, CardBody, CardHeader } from '@/components/ui/Card';
import { PageHeader } from '@/components/ui/PageHeader';
import { SubmitButton } from '@/components/ui/SubmitButton';
import { formatDay, formatStamp, formatTime, relativeTime, todayIn } from '@/lib/dates';
import { leagueTeams } from '@/lib/hockey/queries';
import { officeScorekeeper, toId } from '@/lib/office/context';
import { allClashes, roleName } from '@/lib/office/crews';
import {
  accountOf, leagueBlackouts, leagueOfficial, markedBy, money, officialGames, officialPaySummary, officiatingOf, pendingOfficialInvite,
} from '@/lib/office/officials';
import { awayLookup, awayPeriod, sortAway } from '@/lib/people/official-availability';
import { rangeQuery } from '@/lib/people/official-pay';
import {
  addOfficialAway, cancelSignInInvite, deleteOfficial, inviteToSignIn, removeAway, unlinkAccount, updateOfficial,
} from '../actions';

export async function generateMetadata({ params }: PageProps<'/office/[league]/officials/[id]'>) {
  return { title: `Official ${(await params).id}` };
}

export default async function OfficialPage({ params }: PageProps<'/office/[league]/officials/[id]'>) {
  const { league: slug, id } = await params;
  const o = await officeScorekeeper(slug);
  const off = await leagueOfficial(o.league.id, toId(id));
  if (!off) notFound();
  const today = todayIn(o.league.timezone);
  const [rows, tm, away, account, invite, pay] = await Promise.all([
    officialGames(o.league.id, off.id),
    leagueTeams(o.league.id),
    leagueBlackouts(o.league.id, { officialId: off.id, from: today }),
    o.isAdmin ? accountOf(off.userId) : null,
    o.isAdmin && !off.userId ? pendingOfficialInvite(o.league.id, off.id) : null,
    o.isAdmin ? officialPaySummary(o.league, off.id, `${today.slice(0, 4)}-01-01`) : null,
  ]);
  const name = `${off.firstName} ${off.lastName}`;
  const b = o.base;
  const live = rows.filter(r => !r.game.autoCancelled && r.game.status !== 'cancelled');
  const upcoming = live.filter(r => (r.game.status === 'scheduled' || r.game.status === 'postponed') && r.game.date >= today);
  // played: final or live, or its day has passed without a score (it pays like a played game)
  const worked = live.filter(r => r.game.status === 'final' || r.game.status === 'live' || (r.game.status === 'scheduled' && r.game.date < today)).reverse();
  const games = new Map(live.map(r => [r.game.id, { ...r.game, time: r.game.time ? r.game.time.slice(0, 5) : null }]));
  const clashes = allClashes(live.map(r => ({ gameId: r.game.id, officialId: off.id })), games);
  const clashOf = new Map<number, string>();
  for (const c of clashes) {
    clashOf.set(c.a.id, `Also works ${formatTime(c.b.time)} that day`);
    clashOf.set(c.b.id, `Also works ${formatTime(c.a.time)} that day`);
  }
  const isAway = awayLookup(away);
  const { now, next } = sortAway(away, today);
  const periods = [...now, ...next];
  const vs = (g: { homeTeamId: number; awayTeamId: number }) => `${tm.get(g.awayTeamId)?.abbr ?? '?'} at ${tm.get(g.homeTeamId)?.abbr ?? '?'}`;
  const officiating = officiatingOf(o.league);
  const paidAny = rows.some(r => r.paidAt);
  const oldestUnpaid = pay?.unpaid.lines[0]?.row.date;

  const gameList = (list: typeof live, empty: string) => (list.length ? (
    <ul className="divide-y divide-slate-100">
      {list.map(r => {
        const out = r.game.status !== 'final' ? isAway(off.id, r.game.date) : null;
        return (
          <li key={r.game.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-5 py-2.5 text-sm">
            <span className="w-28 shrink-0 font-medium">{formatDay(r.game.date, 'short')}</span>
            <span className="w-20 shrink-0 text-slate-500">{formatTime(r.game.time)}</span>
            <Link href={`${b}/games/${r.game.id}`} className="min-w-0 flex-1 font-semibold hover:underline">{vs(r.game)}</Link>
            <span className="text-xs text-slate-500">{roleName(r.role)}</span>
            {r.game.status === 'postponed' && <Badge tone="amber">Postponed</Badge>}
            {r.game.status === 'final' && <span className="tabular-nums text-slate-600">{r.game.awayScore}–{r.game.homeScore}</span>}
            {o.isAdmin && r.paidAt && <Badge tone="green">Paid</Badge>}
            {out && (
              <span className="flex w-full items-center gap-1 text-xs font-medium text-amber-800 sm:w-auto"><CalendarX2 className="size-3.5" aria-hidden /> Away that day{out.note ? `: ${out.note}` : ''}</span>
            )}
            {clashOf.has(r.game.id) && r.game.status !== 'final' && (
              <span className="flex w-full items-center gap-1 text-xs font-medium text-amber-700 sm:w-auto"><AlertTriangle className="size-3.5" aria-hidden /> {clashOf.get(r.game.id)}</span>
            )}
          </li>
        );
      })}
    </ul>
  ) : <CardBody><p className="text-sm text-slate-500">{empty}</p></CardBody>);

  const awayCard = (
    <Card>
      <div id="away" className="scroll-mt-24" />
      <CardHeader title="Days away" subtitle={periods.length ? `${periods.length} coming up` : 'Days they can’t work'} />
      {periods.length > 0 && (
        <ul className="divide-y divide-slate-100 border-b border-slate-100">
          {periods.map(p => (
            <li key={p.id} className="flex items-start gap-3 px-5 py-2.5 text-sm">
              <CalendarX2 className="mt-0.5 size-4 shrink-0 text-amber-600" aria-hidden />
              <div className="min-w-0 flex-1">
                <p className="font-medium text-slate-900">{awayPeriod(p, today)}{now.includes(p) && <Badge tone="amber" className="ml-2">Away now</Badge>}</p>
                {p.note && <p className="text-slate-600">{p.note}</p>}
                <p className="text-xs text-slate-500">{markedBy(p)}</p>
              </div>
              <form action={removeAway.bind(null, slug, p.id, 'official')}>
                <SubmitButton variant="ghost" size="xs" icon={<X className="size-3.5" aria-hidden />} aria-label={`Take off ${awayPeriod(p, today)}`}>Take off</SubmitButton>
              </form>
            </li>
          ))}
        </ul>
      )}
      <CardBody>
        <ActionForm action={addOfficialAway.bind(null, slug, off.id)} className="space-y-4">
          <AwayFields today={today} />
          <SubmitButton variant="secondary" size="sm" icon={<CalendarX2 className="size-4" aria-hidden />}>Mark days away</SubmitButton>
        </ActionForm>
      </CardBody>
    </Card>
  );

  return (
    <>
      <PageHeader
        eyebrow={`${roleName(off.role)}${off.number ? ` · #${off.number}` : ''}${off.level ? ` · ${off.level}` : ''}`}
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
            {awayCard}
            {pay && (
              <Card>
                <CardHeader title="Pay" />
                <CardBody className="space-y-3 text-sm">
                  <dl className="grid grid-cols-2 gap-3">
                    <div>
                      <dt className="text-xs font-medium text-slate-500">Waiting to be paid</dt>
                      <dd className="font-display text-2xl font-extrabold tabular-nums text-slate-900">{money(pay.unpaid.total, officiating)}</dd>
                      <dd className="text-xs text-slate-500">{pay.unpaid.games} game{pay.unpaid.games === 1 ? '' : 's'}</dd>
                    </div>
                    <div>
                      <dt className="text-xs font-medium text-slate-500">Paid in {today.slice(0, 4)}</dt>
                      <dd className="font-display text-2xl font-extrabold tabular-nums text-slate-900">{money(pay.paid.total, officiating)}</dd>
                      <dd className="text-xs text-slate-500">{pay.paid.games} game{pay.paid.games === 1 ? '' : 's'}</dd>
                    </div>
                  </dl>
                  <ButtonLink
                    href={`${b}/officials/pay/${off.id}?${oldestUnpaid ? rangeQuery({ key: 'custom', from: oldestUnpaid, to: today }) : 'range=month'}`}
                    variant="secondary" size="sm" icon={<Wallet className="size-4" aria-hidden />}
                  >
                    {pay.unpaid.games ? 'See the games to pay' : 'See their games and pay'}
                  </ButtonLink>
                </CardBody>
              </Card>
            )}
            <Card>
              <div id="account" className="scroll-mt-24" />
              <CardHeader title="Account" subtitle="Their own page for games, days away and pay" />
              <CardBody className="space-y-3 text-sm text-slate-700">
                {account ? (
                  <>
                    <p className="flex items-start gap-2">
                      <UserCheck className="mt-0.5 size-4 shrink-0 text-emerald-600" aria-hidden />
                      <span>Signs in as <span className="font-medium text-slate-900 break-all">{account.email}</span>{account.lastLoginAt ? `, last seen ${relativeTime(account.lastLoginAt)}` : ''}. {off.firstName} sees their games and pay, and marks the days they can’t work.</span>
                    </p>
                    <form action={unlinkAccount.bind(null, slug, off.id)}>
                      <SubmitButton variant="ghost" size="sm" className="text-red-700 hover:bg-red-50" confirm={`Unlink ${name}’s account? They won’t see the league’s games and pay any more.`}>Unlink the account</SubmitButton>
                    </form>
                  </>
                ) : invite ? (
                  <>
                    <p>Invitation sent to <span className="font-medium text-slate-900 break-all">{invite.email}</span> {relativeTime(invite.createdAt)}{invite.invitedByName ? ` by ${invite.invitedByName}` : ''}. It works until {formatStamp(invite.expiresAt, o.league.timezone)}.</p>
                    <div className="flex flex-wrap gap-2">
                      <form action={inviteToSignIn.bind(null, slug, off.id)}>
                        <SubmitButton variant="secondary" size="sm" icon={<Mail className="size-4" aria-hidden />} pendingText="Sending…">Send it again</SubmitButton>
                      </form>
                      <form action={cancelSignInInvite.bind(null, slug, off.id)}>
                        <SubmitButton variant="ghost" size="sm">Cancel the invitation</SubmitButton>
                      </form>
                    </div>
                  </>
                ) : off.email ? (
                  <>
                    <p>With their own account, {off.firstName} sees their coming games and crews, marks the days they can’t work and follows their pay.</p>
                    <form action={inviteToSignIn.bind(null, slug, off.id)}>
                      <SubmitButton size="sm" icon={<Mail className="size-4" aria-hidden />} pendingText="Sending…">Invite to sign in</SubmitButton>
                    </form>
                    <p className="text-xs text-slate-500">The invitation goes to {off.email}.</p>
                  </>
                ) : (
                  <p>Add {off.firstName}’s email address in the details below to invite them to sign in.</p>
                )}
              </CardBody>
            </Card>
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
                {worked.some(r => r.game.status === 'final') || paidAny ? (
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
          <div className="space-y-6">
            {awayCard}
            <Card className="self-start">
              <CardHeader title="Details" />
              <CardBody className="space-y-1 text-sm text-slate-700">
                <p>{roleName(off.role)}{off.number ? `, #${off.number}` : ''}</p>
                {off.level && <p>{off.level}</p>}
                <p className="text-xs text-slate-500">Contact details are kept by the league office.</p>
              </CardBody>
            </Card>
          </div>
        )}
      </div>
    </>
  );
}
