// Following & alerts: the teams and leagues a person follows (they shape My Hockey and alerts),
// finding more, which alert emails they get, alerts on their phone or computer, and (for people who
// run a league or a team) the league office's emails and alerts.
import { AlertTriangle, BellRing, Briefcase, Search, Smartphone, Star } from 'lucide-react';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { FollowToggle } from '@/components/account/FollowToggle';
import { TeamLogo } from '@/components/hockey/TeamLogo';
import { Card, CardBody, CardHeader } from '@/components/ui/Card';
import { Empty } from '@/components/ui/Empty';
import { SubmitButton } from '@/components/ui/SubmitButton';
import { PillLinks } from '@/components/ui/Tabs';
import { wantsReport, wantsStaffEmail, wantsStaffPush } from '@/lib/accounts/alert-settings';
import { EMAIL_ALERTS, emailAlertsOn } from '@/lib/accounts/alerts';
import { followedLeagueIds, followedTeams, teamsToPick } from '@/lib/accounts/follows';
import { PUSH_ALERTS, pushAlertsOn } from '@/lib/accounts/game-push';
import { devicesOf, vapidPublicKey } from '@/lib/accounts/push';
import { userById } from '@/lib/accounts/users';
import { requireViewer } from '@/lib/auth/viewer';
import { cx } from '@/lib/cx';
import { relativeTime } from '@/lib/dates';
import { listLeagues } from '@/lib/leagues';
import { resendVerifyAction } from '../actions';
import { removeDeviceFormAction, savePushAlertsAction, saveStaffAlertsAction } from './actions';
import { AlertsForm } from './AlertsForm';
import { DeviceAlerts } from './DeviceAlerts';
import { PrefsForm } from './PrefsForm';

export const metadata = { title: 'Following & alerts', robots: { index: false } };

export default async function FollowingPage({ searchParams }: PageProps<'/account/following'>) {
  const viewer = await requireViewer('/account/following');
  const user = await userById(viewer.id);
  if (!user) redirect('/login');
  const sp = await searchParams;
  const [mine, leagueIds, leagues, devices, publicKey] = await Promise.all([
    followedTeams(user.id), followedLeagueIds(user.id), listLeagues(), devicesOf(user.id), vapidPublicKey(),
  ]);
  const wanted = typeof sp.league === 'string' ? sp.league : mine[0]?.leagueSlug;
  const pick = leagues.find(l => l.slug === wanted) ?? leagues[0] ?? null;
  const pickTeams = pick ? await teamsToPick(pick.id) : [];
  const highlight = Number(sp.team) || null;
  const followingIds = new Set(mine.map(t => t.id));
  const on = emailAlertsOn(user.alertPrefs);
  const pushOn = pushAlertsOn(user.alertPrefs);
  const manager = viewer.memberships.some(m => m.role === 'team');
  const staff = manager || viewer.memberships.some(m => m.role === 'admin');
  const byLeague = new Map<string, typeof mine>();
  for (const t of mine) byLeague.set(t.leagueName, [...(byLeague.get(t.leagueName) || []), t]);
  const followedLeagues = leagues.filter(l => leagueIds.includes(l.id));

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <Card>
        <CardHeader title="Teams you follow" subtitle={mine.length ? 'Their games, standings and news fill My Hockey, and they decide your alerts.' : undefined}
          action={mine.length ? <Link href="/my" className="text-sm font-semibold text-brand hover:underline">My Hockey</Link> : undefined} />
        {mine.length ? (
          <div className="divide-y divide-slate-100">
            {[...byLeague].map(([league, list]) => (
              <div key={league} className="px-5 py-3">
                <p className="eyebrow mb-2">{league}</p>
                <ul className="space-y-2">
                  {list.map(t => (
                    <li key={t.id} className="flex items-center gap-3">
                      <TeamLogo team={t} size={36} />
                      <Link href={`/${t.leagueSlug}/teams/${t.slug}`} className="min-w-0 flex-1 break-words font-semibold text-slate-900 hover:underline">{t.city} {t.name}</Link>
                      <FollowToggle id={t.id} following label={`${t.city} ${t.name}`} size="sm" />
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        ) : (
          <CardBody>
            <Empty icon={<Star />} title="You don’t follow any teams yet">
              Pick your teams below: their games and scores come first on My Hockey, and you can get an email on game day and when they finish.
            </Empty>
          </CardBody>
        )}
      </Card>

      <Card>
        <div id="alerts" className="scroll-mt-24" />
        <CardHeader title="Alert emails" subtitle={`About the teams you follow, to ${user.email}. Turn any of them off from the email itself.`}
          action={<BellRing className="size-5 text-slate-400" aria-hidden />} />
        <CardBody className="space-y-4">
          {!user.emailVerifiedAt && (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
              <p className="flex items-start gap-2"><AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />Confirm your email address first: alerts only go to confirmed addresses.</p>
              <form action={resendVerifyAction}>
                <input type="hidden" name="back" value="/account/following" />
                <SubmitButton variant="secondary" size="sm" pendingText="Sending…">Send the link again</SubmitButton>
              </form>
            </div>
          )}
          <AlertsForm options={EMAIL_ALERTS.map(a => ({ kind: a.kind, label: a.label, hint: a.hint, on: on[a.kind] }))} />
        </CardBody>
      </Card>

      <Card>
        <div id="devices" className="scroll-mt-24" />
        <CardHeader title="Alerts on your phone or computer" subtitle="Goals, final scores and more about the teams you follow, even when the site isn’t open."
          action={<Smartphone className="size-5 text-slate-400" aria-hidden />} />
        <CardBody className="space-y-5">
          <DeviceAlerts publicKey={publicKey} endpoints={devices.map(d => d.endpoint)} />
          {devices.length > 0 && (
            <div>
              <p className="eyebrow mb-2">Devices with alerts on</p>
              <ul className="divide-y divide-slate-100 rounded-xl border border-slate-200">
                {devices.map(d => (
                  <li key={d.id} className="flex items-center gap-3 px-4 py-2.5 text-sm">
                    <span className="min-w-0 flex-1">
                      <span className="font-semibold text-slate-900">{d.device || 'A browser'}</span>
                      <span className="block text-xs text-slate-500">Turned on {relativeTime(d.createdAt)}{d.lastOkAt ? ` · last alert ${relativeTime(d.lastOkAt)}` : ''}</span>
                    </span>
                    <form action={removeDeviceFormAction}>
                      <input type="hidden" name="id" value={d.id} />
                      <SubmitButton variant="ghost" size="sm" pendingText="Removing…">Remove</SubmitButton>
                    </form>
                  </li>
                ))}
              </ul>
            </div>
          )}
          <PrefsForm action={savePushAlertsAction} legend="Alert me about my teams" button="Save phone alerts"
            options={PUSH_ALERTS.map(a => ({ name: a.pref, label: a.label, hint: a.hint, on: pushOn[a.pref] }))} />
        </CardBody>
      </Card>

      {staff && (
        <Card>
          <CardHeader title="League office alerts" subtitle="For the leagues and teams you help run." action={<Briefcase className="size-5 text-slate-400" aria-hidden />} />
          <CardBody>
            <PrefsForm action={saveStaffAlertsAction} legend="League office alerts" button="Save office alerts" options={[
              { name: 'staffEmail', label: 'Office emails', hint: 'Trades, waivers, suspensions and penalties to review.', on: wantsStaffEmail(user.alertPrefs) },
              { name: 'staffPush', label: 'Office alerts on my devices', hint: 'The same, on the devices where alerts are on.', on: wantsStaffPush(user.alertPrefs) },
              {
                name: 'dailyReport', label: 'Daily report', on: wantsReport(user.alertPrefs, !manager),
                hint: manager ? 'A morning email with the last day’s trades, waivers and suspensions, and what’s waiting for you.' : 'A morning email with the last day’s trades, waivers and suspensions, when your league sends it to its admins.',
              },
            ]} />
          </CardBody>
        </Card>
      )}

      <Card>
        <CardHeader title="Find teams" subtitle="Follow teams in any league on the platform." action={<Search className="size-5 text-slate-400" aria-hidden />} />
        <CardBody className="space-y-5">
          {leagues.length === 0 ? (
            <p className="text-sm text-slate-500">No leagues are open to the public yet.</p>
          ) : (
            <>
              <PillLinks items={leagues.map(l => ({ href: `/account/following?league=${encodeURIComponent(l.slug)}`, label: l.shortName || l.name, active: l.id === pick?.id }))} />
              {pick && (
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-slate-50 px-4 py-3">
                  <div className="min-w-0">
                    <p className="font-semibold text-slate-900">{pick.name}</p>
                    <p className="text-xs text-slate-500">Follow the league for all of its scores and news on My Hockey.</p>
                  </div>
                  <FollowToggle kind="league" id={pick.id} following={leagueIds.includes(pick.id)} label={pick.name} size="sm" />
                </div>
              )}
              {pickTeams.length ? (
                <ul className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  {pickTeams.map(t => (
                    <li key={t.id} className={cx('flex items-center gap-3 rounded-xl border px-3 py-2.5', t.id === highlight ? 'border-accent ring-2 ring-accent/30' : 'border-slate-200')}>
                      <TeamLogo team={t} size={32} />
                      <span className="min-w-0 flex-1 break-words text-sm font-semibold text-slate-900">{t.city} {t.name}</span>
                      <FollowToggle id={t.id} following={followingIds.has(t.id)} label={`${t.city} ${t.name}`} size="sm" />
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-sm text-slate-500">This league has no teams listed yet.</p>
              )}
            </>
          )}
        </CardBody>
      </Card>

      {followedLeagues.length > 0 && (
        <Card>
          <CardHeader title="Leagues you follow" />
          <ul className="divide-y divide-slate-100">
            {followedLeagues.map(l => (
              <li key={l.id} className="flex items-center gap-3 px-5 py-3">
                <Link href={`/${l.slug}`} className="min-w-0 flex-1 break-words font-semibold text-slate-900 hover:underline">{l.name}</Link>
                <FollowToggle kind="league" id={l.id} following label={l.name} size="sm" />
              </li>
            ))}
          </ul>
        </Card>
      )}
    </div>
  );
}
