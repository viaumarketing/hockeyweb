// My officiating: for someone whose account is linked to officials (an invitation from a league
// office links it), across all their leagues: the games they're assigned to with the crew and the
// venue, the days they can't work (mark and take off), and their pay, unpaid and paid, by league.
import type { Metadata } from 'next';
import Link from 'next/link';
import type { ReactNode } from 'react';
import { ArrowLeft, CalendarDays, CalendarX, Clock, MapPin, Wallet, Whistle } from 'lucide-react';
import { ActionForm } from '@/components/office/ActionForm';
import { AwayFields } from '@/components/office/AwayFields';
import { SelectField } from '@/components/office/fields';
import { Badge } from '@/components/ui/Badge';
import { buttonClass, ButtonLink } from '@/components/ui/Button';
import { Card, CardBody, CardHeader } from '@/components/ui/Card';
import { SubmitButton } from '@/components/ui/SubmitButton';
import { displayName } from '@/lib/auth/permissions';
import { requireViewer } from '@/lib/auth/viewer';
import { formatDay, formatTime, localParts } from '@/lib/dates';
import { leagueTeams } from '@/lib/hockey/queries';
import { roleName } from '@/lib/office/crews';
import { money, myBlackouts, myOfficials, myUpcoming, officialPaySummary, type MyGame, type MyOfficial } from '@/lib/office/officials';
import { awayDays, awayLookup, awayPeriod } from '@/lib/people/official-availability';
import { gameTypeName } from '@/lib/people/official-pay';
import { PhoneMore } from '../PhoneMore';
import { QuietNote, Section } from '../parts';
import { addMyAway, removeMyAway } from './actions';

export const metadata: Metadata = { title: 'My officiating', robots: { index: false } };

const leagueLabel = (m: Pick<MyOfficial, 'league'>) => m.league.shortName || m.league.name;

function Hero({ title, status, children }: { title: string; status: string; children?: ReactNode }) {
  return (
    <section className="relative overflow-hidden bg-brand text-white">
      <div aria-hidden className="hero-glow pointer-events-none absolute inset-0" />
      <div className="relative mx-auto max-w-7xl px-4 py-8 sm:px-6 sm:py-10">
        <div className="flex flex-wrap items-end justify-between gap-6">
          <div className="min-w-0">
            <p className="text-xs font-bold uppercase tracking-[0.2em] text-white/60">My officiating</p>
            <h1 className="mt-1 font-display text-4xl font-extrabold uppercase tracking-tight sm:text-5xl">{title}</h1>
            <p className="mt-2 text-white/80">{status}</p>
          </div>
          <Link href="/my" className={buttonClass('light', 'sm')}><ArrowLeft className="size-4" aria-hidden />My Hockey</Link>
        </div>
        {children}
      </div>
    </section>
  );
}

export default async function MyOfficiatingPage() {
  const viewer = await requireViewer('/my/officiating');
  const mine = await myOfficials(viewer.id);
  const first = displayName(viewer).split(/\s+/)[0];

  if (!mine.length) {
    return (
      <>
        <Hero title={`Hi ${first}`} status="Your games, days away and pay as an official, once a league links your account." />
        <div className="mx-auto max-w-3xl px-4 py-8 sm:px-6">
          <Card>
            <CardBody className="space-y-3 text-sm text-slate-600">
              <p className="font-semibold text-slate-900">Your account isn’t linked to an official yet.</p>
              <p>When your league office invites you to sign in as an official, accept the invitation from the email. Your games, the days you can’t work and your pay then show up here.</p>
              <p>Officiating already? Ask your league office to send you the invitation, to {viewer.email}.</p>
              <ButtonLink href="/my" variant="secondary" size="sm">Back to My Hockey</ButtonLink>
            </CardBody>
          </Card>
        </div>
      </>
    );
  }

  const today = mine.map(m => m.today).sort()[0];
  const [games, away, pay] = await Promise.all([
    myUpcoming(mine, 40),
    myBlackouts(mine),
    Promise.all(mine.map(async m => ({
      m,
      sum: await officialPaySummary(m.league, m.official.id, `${m.today.slice(0, 4)}-01-01`),
      teams: await leagueTeams(m.league.id),
    }))),
  ]);
  const multi = mine.length > 1;
  const byLeague = new Map(mine.map(m => [m.league.id, m]));
  const awayOn = awayLookup(away);
  const next = games[0];
  const status = next
    ? `Next: ${next.away.name} at ${next.home.name}, ${formatDay(next.date)} · ${formatTime(next.time)}, ${roleName(next.role).toLowerCase()}`
    : 'No games assigned to you right now.';

  // the same days in several leagues are one line
  const groups = new Map<string, { startsOn: string; endsOn: string; ids: number[]; leagues: string[]; notes: Set<string>; byOffice: boolean }>();
  for (const b of away) {
    const key = `${b.startsOn}|${b.endsOn}`;
    const g = groups.get(key) ?? { startsOn: b.startsOn, endsOn: b.endsOn, ids: [], leagues: [], notes: new Set<string>(), byOffice: false };
    g.ids.push(b.id);
    const m = byLeague.get(b.leagueId);
    if (m) g.leagues.push(leagueLabel(m));
    if (b.note) g.notes.add(b.note);
    if (b.createdBy !== viewer.id) g.byOffice = true;
    groups.set(key, g);
  }

  return (
    <>
      <Hero title={`${first}’s games`} status={status}>
        <ul className="mt-6 flex flex-wrap gap-2">
          {mine.map(m => (
            <li key={m.official.id} className="rounded-full bg-white/10 px-3 py-1 text-sm font-semibold ring-1 ring-inset ring-white/15">
              {m.league.name} · {roleName(m.official.role)}{m.official.number ? ` #${m.official.number}` : ''}
            </li>
          ))}
        </ul>
      </Hero>

      <div className="mx-auto max-w-7xl px-4 py-8 sm:px-6">
        <div className="grid grid-cols-1 gap-8 lg:grid-cols-3">
          <div className="space-y-8 lg:col-span-2">
            <Section id="games" title="Coming up" icon={<CalendarDays />}>
              {games.length ? (
                <PhoneMore count={games.length} label="games">
                  <ul className="space-y-3">
                    {games.map(g => <GameItem key={`${g.leagueId}:${g.gameId}`} g={g} m={byLeague.get(g.leagueId)!} multi={multi} away={!!awayOn(g.officialId, g.date)} />)}
                  </ul>
                </PhoneMore>
              ) : (
                <QuietNote>No games assigned to you yet. When the league office puts you on a crew, the game shows up here.</QuietNote>
              )}
            </Section>

            <Section id="pay" title="Pay" icon={<Wallet />}>
              <div className="space-y-4">
                {pay.map(({ m, sum, teams }) => {
                  const fmt = (cents: number) => money(cents, m.officiating);
                  const label = (r: { awayTeamId: number; homeTeamId: number }) => `${teams.get(r.awayTeamId)?.abbr ?? '?'} at ${teams.get(r.homeTeamId)?.abbr ?? '?'}`;
                  const noFees = !Object.keys(m.officiating.fees).length;
                  const year = m.today.slice(0, 4);
                  return (
                    <Card key={m.official.id}>
                      <CardHeader title={multi ? m.league.name : 'Your pay'} subtitle="Played games, as the league office records them. Cancelled and postponed games don’t pay." />
                      <CardBody className="space-y-4">
                        <dl className="grid grid-cols-2 gap-3">
                          <div className="rounded-xl bg-amber-50 px-4 py-3">
                            <dt className="text-xs font-semibold uppercase tracking-wide text-amber-800">Waiting to be paid</dt>
                            <dd className="mt-1 text-2xl font-bold tabular-nums text-slate-900">{fmt(sum.unpaid.total)}</dd>
                            <dd className="text-xs text-slate-600">{sum.unpaid.games} game{sum.unpaid.games === 1 ? '' : 's'}</dd>
                          </div>
                          <div className="rounded-xl bg-emerald-50 px-4 py-3">
                            <dt className="text-xs font-semibold uppercase tracking-wide text-emerald-800">Paid in {year}</dt>
                            <dd className="mt-1 text-2xl font-bold tabular-nums text-slate-900">{fmt(sum.paid.total)}</dd>
                            <dd className="text-xs text-slate-600">{sum.paid.games} game{sum.paid.games === 1 ? '' : 's'}</dd>
                          </div>
                        </dl>
                        {noFees && <p className="text-sm text-slate-500">{m.league.name} hasn’t set officials’ fees yet, so games show no amount.</p>}
                        {sum.unpaid.lines.length > 0 && (
                          <PayList title="Waiting to be paid" lines={sum.unpaid.lines.slice(0, 12).map(l => ({
                            key: l.row.gameId, when: formatDay(l.row.date, 'medium'), what: `${label(l.row)} · ${roleName(l.row.role)}`, amount: fmt(l.pay.total),
                            extra: l.pay.expenses ? `${fmt(l.pay.fee)} + ${fmt(l.pay.expenses)} expenses` : null,
                          }))} more={sum.unpaid.lines.length - 12} />
                        )}
                        {sum.paid.lines.length > 0 && (
                          <PayList title="Paid lately" lines={sum.paid.lines.slice(0, 6).map(l => ({
                            key: l.row.gameId, when: formatDay(l.row.date, 'medium'), what: `${label(l.row)} · ${roleName(l.row.role)}`, amount: fmt(l.pay.total),
                            extra: l.row.paidAt ? `Paid ${formatDay(localParts(l.row.paidAt, m.league.timezone).date, 'day')}` : null,
                          }))} more={0} />
                        )}
                        {!sum.unpaid.lines.length && !sum.paid.lines.length && <p className="text-sm text-slate-500">No games played yet this year.</p>}
                        <p className="text-xs text-slate-500">A question about your pay? Ask the {m.league.name} office.</p>
                      </CardBody>
                    </Card>
                  );
                })}
              </div>
            </Section>
          </div>

          <aside className="space-y-8">
            <Section id="away" title="Days you can’t work" icon={<CalendarX />}>
              <Card>
                <CardBody className="space-y-5">
                  {groups.size ? (
                    <ul className="divide-y divide-slate-100">
                      {[...groups.values()].map(g => (
                        <li key={`${g.startsOn}|${g.endsOn}`} className="flex items-start justify-between gap-3 py-3 first:pt-0">
                          <div className="min-w-0 text-sm">
                            <p className="font-semibold text-slate-900">{awayPeriod(g, today)}</p>
                            <p className="text-xs text-slate-500">
                              {awayDays(g)} day{awayDays(g) === 1 ? '' : 's'}
                              {multi && ` · ${g.leagues.length === mine.length ? 'all your leagues' : g.leagues.join(', ')}`}
                            </p>
                            {[...g.notes].map(n => <p key={n} className="mt-0.5 text-slate-600">{n}</p>)}
                            {g.byOffice && <p className="mt-0.5 text-xs text-slate-500">Added by the league office</p>}
                          </div>
                          <form action={removeMyAway.bind(null, g.ids)}>
                            <SubmitButton size="xs" variant="ghost" pendingText="Taking off…" aria-label={`Take off ${awayPeriod(g, today)}`}>Take off</SubmitButton>
                          </form>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="text-sm text-slate-600">You haven’t marked any days. Mark the days you can’t work so the league office doesn’t put you on a crew.</p>
                  )}
                  <ActionForm action={addMyAway} className="border-t border-slate-100 pt-5">
                    <p className="text-sm font-semibold text-slate-900">Mark days you can’t work</p>
                    {multi && (
                      <SelectField name="league" label="League" defaultValue="all">
                        <option value="all">All my leagues</option>
                        {mine.map(m => <option key={m.league.id} value={m.league.id}>{m.league.name}</option>)}
                      </SelectField>
                    )}
                    <AwayFields today={today} />
                    <SubmitButton className="w-full" pendingText="Saving…">Mark these days</SubmitButton>
                  </ActionForm>
                </CardBody>
              </Card>
            </Section>
          </aside>
        </div>
      </div>
    </>
  );
}

function GameItem({ g, m, multi, away }: { g: MyGame; m: MyOfficial; multi: boolean; away: boolean }) {
  const others = g.crew.filter(c => !c.me);
  return (
    <li className="rounded-xl border border-slate-200 bg-white p-4 shadow-card">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="flex flex-wrap items-center gap-x-2 text-xs font-semibold uppercase tracking-wide text-slate-500">
            <span className="flex items-center gap-1"><Clock className="size-3.5" aria-hidden />{formatDay(g.date, 'medium')} · {formatTime(g.time)}</span>
            {multi && <span>{leagueLabel(m)}</span>}
          </p>
          <p className="mt-1 font-semibold text-slate-900">{g.away.city} {g.away.name} at {g.home.city} {g.home.name}</p>
          {g.venue && <p className="mt-0.5 flex items-center gap-1 text-sm text-slate-600"><MapPin className="size-3.5 shrink-0" aria-hidden />{g.venue}</p>}
        </div>
        <div className="text-right">
          <Badge tone="brand"><Whistle className="size-3" aria-hidden />{roleName(g.role)}</Badge>
          <p className="mt-1 text-sm font-semibold tabular-nums text-slate-900">
            {g.feeKnown ? money(g.fee + g.expenses, m.officiating) : <span className="font-normal text-slate-500">Fee not set</span>}
          </p>
          {g.feeKnown && g.expenses > 0 && <p className="text-xs text-slate-500">with {money(g.expenses, m.officiating)} expenses</p>}
        </div>
      </div>
      {(g.gameType !== 'regular' || g.status === 'postponed' || away) && (
        <div className="mt-2 flex flex-wrap gap-1.5">
          {g.gameType !== 'regular' && <Badge tone="purple">{gameTypeName(g.gameType)}</Badge>}
          {g.status === 'postponed' && <Badge tone="amber">Postponed</Badge>}
          {away && <Badge tone="red">You marked this day away: tell the league office</Badge>}
        </div>
      )}
      <p className="mt-3 text-sm text-slate-600">
        <span className="font-medium text-slate-700">Crew: </span>
        {others.length ? others.map(c => `${c.name} (${roleName(c.role).toLowerCase()})`).join(', ') : 'just you so far'}
      </p>
    </li>
  );
}

function PayList({ title, lines, more }: { title: string; lines: { key: number; when: string; what: string; amount: string; extra: string | null }[]; more: number }) {
  return (
    <div>
      <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500">{title}</h3>
      <ul className="mt-2 divide-y divide-slate-100 text-sm">
        {lines.map(l => (
          <li key={l.key} className="flex items-baseline justify-between gap-3 py-2">
            <span className="min-w-0">
              <span className="block text-slate-900">{l.what}</span>
              <span className="block text-xs text-slate-500">{l.when}{l.extra ? ` · ${l.extra}` : ''}</span>
            </span>
            <span className="shrink-0 font-semibold tabular-nums text-slate-900">{l.amount}</span>
          </li>
        ))}
      </ul>
      {more > 0 && <p className="mt-1 text-xs text-slate-500">And {more} more.</p>}
    </div>
  );
}
