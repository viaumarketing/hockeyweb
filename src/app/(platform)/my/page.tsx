// My Hockey: one page for everything a fan follows, across every league. Live games first, then
// what's next and the latest results, where each team stands, news, and what they can watch.
import { Bell, BellRing, CalendarDays, Newspaper, Plus, Radio, Settings2, Sparkles, Star, Trophy, Tv } from 'lucide-react';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { FollowToggle } from '@/components/account/FollowToggle';
import { LiveGames } from '@/components/hockey/LiveGames';
import { TeamLogo } from '@/components/hockey/TeamLogo';
import { LiveRefresh } from '@/components/live/LiveRefresh';
import { LiveDot } from '@/components/ui/Badge';
import { buttonClass, ButtonLink } from '@/components/ui/Button';
import { Card, CardBody, CardHeader } from '@/components/ui/Card';
import { SubmitButton } from '@/components/ui/SubmitButton';
import { PillLinks } from '@/components/ui/Tabs';
import { EMAIL_ALERTS, emailAlertsOn } from '@/lib/accounts/alerts';
import { followedTeamIds, teamsToPick } from '@/lib/accounts/follows';
import { greeting, loadDiscovery, loadMyHockey } from '@/lib/accounts/my-hockey';
import { userById } from '@/lib/accounts/users';
import { displayName } from '@/lib/auth/permissions';
import { requireViewer } from '@/lib/auth/viewer';
import { formatDay, formatTime } from '@/lib/dates';
import { platformName } from '@/lib/commerce/settings';
import { resendVerifyAction } from '../account/actions';
import { MyRegistrations } from '../../[league]/register/MyRegistrations';
import { OfficiatingLink } from './officiating/OfficiatingLink';
import { NewsGrid, QuietNote, Section, TeamCards, WatchCard } from './parts';
import { PhoneMore } from './PhoneMore';

export const metadata = { title: 'My Hockey', robots: { index: false } };

export default async function MyHockeyPage({ searchParams }: PageProps<'/my'>) {
  const viewer = await requireViewer('/my');
  const user = await userById(viewer.id);
  if (!user) redirect('/login');
  const sp = await searchParams;
  const data = await loadMyHockey(viewer, user.timezone);
  const first = displayName(viewer).split(/\s+/)[0];
  const hello = `${greeting(data.tz)}, ${first}`;
  const alerts = emailAlertsOn(user.alertPrefs);
  const alertsOn = EMAIL_ALERTS.filter(a => alerts[a.kind]);
  const welcome = sp.welcome === '1';

  if (!data.teams.length && !data.followedLeagues.length) {
    return <Onboarding hello={hello} welcome={welcome} verified={!!user.emailVerifiedAt} league={typeof sp.league === 'string' ? sp.league : null} userId={viewer.id} />;
  }

  const nextGame = data.upcoming[0];
  const status = data.live.length
    ? `${data.live.length} ${data.live.length === 1 ? 'game' : 'games'} live now`
    : nextGame ? `Next up: ${nextGame.away.name} at ${nextGame.home.name}, ${formatDay(nextGame.date)} · ${formatTime(nextGame.time)}` : 'No games on the schedule right now';

  return (
    <>
      <section className="relative overflow-hidden bg-brand text-white">
        <div aria-hidden className="hero-glow pointer-events-none absolute inset-0" />
        <div className="relative mx-auto max-w-7xl px-4 py-8 sm:px-6 sm:py-10">
          <div className="flex flex-wrap items-end justify-between gap-6">
            <div className="min-w-0">
              <p className="text-xs font-bold uppercase tracking-[0.2em] text-white/60">My Hockey</p>
              <h1 className="mt-1 font-display text-4xl font-extrabold uppercase tracking-tight sm:text-5xl">{hello}</h1>
              <p className="mt-2 flex items-center gap-2 text-white/80">
                {data.live.length > 0 && <LiveDot />}
                {status}
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              <Link href="/account/following" className={buttonClass('light', 'sm')}><Settings2 className="size-4" aria-hidden />Edit teams</Link>
              <Link href="/account/following#alerts" className={buttonClass('light', 'sm')}>
                {alertsOn.length ? <BellRing className="size-4" aria-hidden /> : <Bell className="size-4" aria-hidden />}
                {alertsOn.length ? 'Alerts on' : 'Turn on alerts'}
              </Link>
            </div>
          </div>
          {data.teams.length > 0 && (
            <ul className="no-scrollbar -mx-1 mt-6 flex gap-2 overflow-x-auto px-1 pb-1">
              {data.cards.map(c => (
                <li key={c.team.id} className="shrink-0">
                  <Link href={c.href} className="flex items-center gap-2 rounded-full bg-white/10 py-1 pl-1 pr-3 text-sm font-semibold ring-1 ring-inset ring-white/15 hover:bg-white/20">
                    <span className="rounded-full bg-white p-0.5"><TeamLogo team={c.team} size={24} /></span>
                    {c.team.name}
                  </Link>
                </li>
              ))}
              <li className="shrink-0">
                <Link href="/account/following" className="flex h-full items-center gap-1.5 rounded-full px-3 py-1.5 text-sm font-semibold text-white/70 ring-1 ring-inset ring-dashed ring-white/25 hover:text-white">
                  <Plus className="size-4" aria-hidden /> Add a team
                </Link>
              </li>
            </ul>
          )}
        </div>
      </section>

      <div className="mx-auto max-w-7xl px-4 py-8 sm:px-6">
        {welcome && <WelcomeNote verified={!!user.emailVerifiedAt} />}
        <div className="grid grid-cols-1 gap-8 lg:grid-cols-3">
          <div className="space-y-8 lg:col-span-2">
            {data.live.length > 0 && (
              <Section id="live" title="Live now" icon={<Radio className="text-live" />}>
                <LiveGames games={data.live} topics={data.topics} />
              </Section>
            )}
            <Section id="upcoming" title="Coming up" icon={<CalendarDays />}>
              <PhoneMore count={data.upcoming.length} label="games">
                <LiveGames games={data.upcoming} topics={data.topics}
                  empty={<QuietNote>No games on your teams’ schedules in the next three weeks.</QuietNote>} />
              </PhoneMore>
            </Section>
            <Section id="results" title="Latest results" icon={<Trophy />}>
              <PhoneMore count={data.recent.length} label="results">
                <LiveGames games={data.recent} topics={data.topics} empty={<QuietNote>No results yet this season.</QuietNote>} />
              </PhoneMore>
            </Section>
            {data.strips.map(s => (
              <Section key={s.league.id} id={`league-${s.league.id}`} title={`${s.league.shortName || s.league.name} scores`} icon={<Star />}
                action={<Link href={`/${s.league.slug}/scores`} className="text-sm font-semibold text-brand hover:underline">All scores</Link>}>
                <LiveGames games={s.games} topics={[`league:${s.league.id}`]} variant="strip" />
              </Section>
            ))}
            <Section id="news" title="News" icon={<Newspaper />}>
              {data.news.length
                ? <PhoneMore count={data.news.length} label="stories"><NewsGrid items={data.news} /></PhoneMore>
                : <QuietNote>No news from your teams and leagues yet.</QuietNote>}
            </Section>
          </div>

          <aside className="space-y-8">
            <OfficiatingLink userId={viewer.id} />
            <MyRegistrations userId={viewer.id} />
            {data.cards.length > 0 && (
              <Section id="teams" title="Your teams" icon={<Star />}
                action={<Link href="/account/following" className="text-sm font-semibold text-brand hover:underline">Edit</Link>}>
                <TeamCards cards={data.cards} multiLeague={data.leagues.length > 1} />
              </Section>
            )}
            <Section id="watch" title="Watch" icon={<Tv />}>
              <Card><CardBody><WatchCard watch={data.watch} passes={data.passes} /></CardBody></Card>
            </Section>
            <Section id="alerts" title="Alerts" icon={<Bell />}>
              <Card>
                <CardBody className="space-y-3 text-sm">
                  {alertsOn.length ? (
                    <>
                      <p className="text-slate-600">Emails to <strong className="break-all text-slate-800">{user.email}</strong>:</p>
                      <ul className="space-y-1">{alertsOn.map(a => <li key={a.kind} className="flex items-center gap-2 text-slate-800"><BellRing className="size-4 text-brand" aria-hidden />{a.label}</li>)}</ul>
                    </>
                  ) : (
                    <p className="text-slate-600">Get an email on game day, with final scores, or when a game is postponed.</p>
                  )}
                  {!user.emailVerifiedAt && <p className="text-xs font-medium text-amber-700">Confirm your email address to get them.</p>}
                  <ButtonLink href="/account/following#alerts" variant={alertsOn.length ? 'secondary' : 'primary'} size="sm">
                    {alertsOn.length ? 'Change alerts' : 'Choose alerts'}
                  </ButtonLink>
                </CardBody>
              </Card>
            </Section>
          </aside>
        </div>
      </div>
      <LiveRefresh topics={data.topics.length ? data.topics : ['live']} events={[]} fallbackSec={90} />
    </>
  );
}

async function WelcomeNote({ verified }: { verified: boolean }) {
  return (
    <div className="mb-8 flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-brand-line bg-brand-soft px-5 py-4">
      <div className="flex items-start gap-3">
        <Sparkles className="mt-0.5 size-5 shrink-0 text-brand" aria-hidden />
        <div className="text-sm text-slate-700">
          <p className="font-semibold text-slate-900">Welcome to {await platformName()}!</p>
          <p>This is your page: your teams’ games, scores and news, from every league, in one place.{verified ? '' : ' Confirm your email address to get alerts.'}</p>
        </div>
      </div>
      {!verified && (
        <form action={resendVerifyAction}>
          <SubmitButton variant="secondary" size="sm" pendingText="Sending…">Send the link again</SubmitButton>
        </form>
      )}
    </div>
  );
}

/** Nothing followed yet: pick teams right here, with what's live as a taste. */
async function Onboarding({ hello, welcome, verified, league, userId }: { hello: string; welcome: boolean; verified: boolean; league: string | null; userId: number }) {
  const { leagues, live } = await loadDiscovery();
  const pick = leagues.find(l => l.slug === league) ?? leagues[0] ?? null;
  const [teams, mine] = await Promise.all([pick ? teamsToPick(pick.id) : Promise.resolve([]), followedTeamIds(userId)]);
  return (
    <>
      <section className="relative overflow-hidden bg-brand text-white">
        <div aria-hidden className="hero-glow pointer-events-none absolute inset-0" />
        <div className="relative mx-auto max-w-7xl px-4 py-10 sm:px-6">
          <p className="text-xs font-bold uppercase tracking-[0.2em] text-white/60">My Hockey</p>
          <h1 className="mt-1 font-display text-4xl font-extrabold uppercase tracking-tight sm:text-5xl">{hello}</h1>
          <p className="mt-2 max-w-2xl text-white/80">Follow your teams and this page fills up with their live games, schedules, standings and news, from every league on {await platformName()}.</p>
          <ol className="mt-6 grid gap-3 text-sm sm:grid-cols-3">
            {['Follow your teams', 'Turn on game-day and final-score emails', 'Watch live with a package'].map((s, i) => (
              <li key={s} className="flex items-center gap-3 rounded-xl bg-white/10 px-4 py-3 ring-1 ring-inset ring-white/15">
                <span className="flex size-7 shrink-0 items-center justify-center rounded-full bg-accent font-display font-bold">{i + 1}</span>{s}
              </li>
            ))}
          </ol>
        </div>
      </section>
      <div className="mx-auto max-w-7xl space-y-8 px-4 py-8 sm:px-6">
        {welcome && <WelcomeNote verified={verified} />}
        <OfficiatingLink userId={userId} />
        <MyRegistrations userId={userId} />
        <Card>
          <CardHeader title="Pick your teams" subtitle="Tap Follow on every team you cheer for. You can change them any time." />
          <CardBody className="space-y-5">
            {leagues.length === 0 ? (
              <p className="text-sm text-slate-500">No leagues are open to the public yet. Check back soon.</p>
            ) : (
              <>
                <PillLinks items={leagues.map(l => ({ href: `/my?league=${encodeURIComponent(l.slug)}`, label: l.shortName || l.name, active: l.id === pick?.id }))} />
                {pick && (
                  <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-slate-50 px-4 py-3">
                    <p className="text-sm text-slate-600"><span className="font-semibold text-slate-900">{pick.name}</span> · {teams.length} teams</p>
                    <FollowToggle kind="league" id={pick.id} following={false} label={pick.name} size="sm" />
                  </div>
                )}
                <ul className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
                  {teams.map(t => (
                    <li key={t.id} className="flex items-center gap-3 rounded-xl border border-slate-200 bg-white px-3 py-2.5">
                      <TeamLogo team={t} size={36} />
                      <span className="min-w-0 flex-1 truncate text-sm font-semibold text-slate-900">{t.city} {t.name}</span>
                      <FollowToggle id={t.id} following={mine.includes(t.id)} label={`${t.city} ${t.name}`} size="sm" />
                    </li>
                  ))}
                </ul>
              </>
            )}
          </CardBody>
        </Card>
        {live.length > 0 && (
          <Section id="live-now" title={<span className="flex items-center gap-2">Live now on {await platformName()} <LiveDot /></span>}>
            <LiveGames games={live} topics={['live']} />
          </Section>
        )}
      </div>
    </>
  );
}
