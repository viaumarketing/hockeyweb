// Players of the week and month in the league office: the stats pick a forward, a defenceman, a
// rookie and a goalie for each week and month that is over; the office checks them, swaps in another
// player if it likes, and approves them for the site.
import type { Metadata } from 'next';
import Link from 'next/link';
import { CalendarDays, Check, EyeOff, RefreshCw, Star } from 'lucide-react';
import { TeamLogo } from '@/components/hockey/TeamLogo';
import { SectionTabs } from '@/components/people/SectionTabs';
import { FilterForm } from '@/components/site/Filters';
import { SeasonSelect } from '@/components/site/SeasonSelect';
import { Avatar } from '@/components/ui/Avatar';
import { Badge } from '@/components/ui/Badge';
import { Card, CardHeader } from '@/components/ui/Card';
import { Empty } from '@/components/ui/Empty';
import { Checkbox, Select } from '@/components/ui/Field';
import { PageHeader } from '@/components/ui/PageHeader';
import { SubmitButton } from '@/components/ui/SubmitButton';
import { PillLinks } from '@/components/ui/Tabs';
import { cx } from '@/lib/cx';
import { formatDay, todayIn } from '@/lib/dates';
import { leaguePlayers, leagueTeams } from '@/lib/hockey/queries';
import { listSeasons, pickSeason } from '@/lib/leagues';
import { adminOffice } from '@/lib/people/context';
import { PERIOD_TITLE, SLOT_HOW, SLOT_LABEL, SLOTS, slotTitle, starSummary, type StarPeriod } from '@/lib/people/star-rules';
import { officePeriods, periodBoard, starsOn } from '@/lib/people/stars';
import { one } from '@/lib/site/params';
import { awardTabs } from '../tabs';
import { approveStars, chooseStar, pickFromStats, saveStarSettings, unapproveStars } from './actions';
import { Download } from 'lucide-react';
import { buttonClass } from '@/components/ui/Button';
import { starsPictureUrl } from '@/lib/social/pictures';

export const metadata: Metadata = { title: 'Players of the week' };

export default async function StarsOfficePage({ params, searchParams }: PageProps<'/office/[league]/awards/stars'>) {
  const o = await adminOffice((await params).league);
  const { league } = o;
  const sp = await searchParams;
  const period: StarPeriod = one(sp.period) === 'month' ? 'month' : 'week';
  const [seasons, season, people, teams] = await Promise.all([listSeasons(league.id), pickSeason(league.id, one(sp.season)), leaguePlayers(league.id), leagueTeams(league.id)]);
  const base = `${o.base}/awards/stars`;
  const link = (q: { period?: StarPeriod; start?: string }) => {
    const u = new URLSearchParams();
    if ((q.period ?? period) === 'month') u.set('period', 'month');
    if (season && !season.isCurrent) u.set('season', String(season.id));
    if (q.start) u.set('start', q.start);
    const s = u.toString();
    return s ? `${base}?${s}` : base;
  };
  const header = (
    <PageHeader
      title="Awards & records"
      subtitle="Each week and month, the stats pick a forward, a defenceman, a rookie and a goalie. Check the picks, swap in another player if you like, and approve them: only approved players show on the site."
      actions={season && seasons.length > 1 ? (
        <FilterForm action={base} keep={{ period: period === 'month' ? 'month' : null }}>
          <SeasonSelect seasons={seasons} value={season.id} />
        </FilterForm>
      ) : undefined}
    />
  );
  const switcher = (
    <PillLinks className="mb-4" items={(['week', 'month'] as StarPeriod[]).map(p => ({ href: link({ period: p }), label: PERIOD_TITLE[p], active: p === period }))} />
  );
  const settings = (
    <Card className="mt-6">
      <CardHeader title="Weekly and monthly picks" subtitle="Turned off, the stats stop picking them and the site hides them. Picks already made are kept." />
      <form action={saveStarSettings.bind(null, league.slug)} className="flex flex-wrap items-end gap-x-6 gap-y-3 px-4 pb-4 sm:px-5">
        <input type="hidden" name="period" value={period} />
        <Checkbox name="week" label="Players of the week" hint="Monday to Sunday" defaultChecked={starsOn(league, 'week')} />
        <Checkbox name="month" label="Players of the month" hint="Each calendar month" defaultChecked={starsOn(league, 'month')} />
        <SubmitButton size="sm" variant="secondary">Save</SubmitButton>
      </form>
    </Card>
  );

  if (!season) {
    return (
      <>
        {header}
        <SectionTabs tabs={awardTabs(o.base)} active="stars" />
        <Card><Empty className="py-12" icon={<Star />} title="No season yet">Players are picked from a season’s games: create one first.</Empty></Card>
      </>
    );
  }

  const today = todayIn(league.timezone);
  const list = await officePeriods(league, season.id, period, today);
  const want = one(sp.start);
  const chosen = list.find(p => p.range.start === want) ?? list.find(p => !p.approved && p.rows.some(r => r.playerId)) ?? list[0] ?? null;
  const board = chosen ? await periodBoard(league, season.id, chosen.range) : null;
  const team = (id: number | null) => (id ? teams.get(id) ?? null : null);
  const when = period === 'week' ? 'week' : 'month';
  const slug = league.slug;
  const off = !starsOn(league, period);

  return (
    <>
      {header}
      <SectionTabs tabs={awardTabs(o.base)} active="stars" />
      {switcher}
      {off && (
        <p className="mb-4 rounded-lg bg-amber-50 px-4 py-3 text-sm text-amber-900 ring-1 ring-inset ring-amber-200">
          {PERIOD_TITLE[period]} are turned off: the stats don’t pick them and the site doesn’t show them. Turn them on below.
        </p>
      )}
      {!chosen ? (
        <Card>
          <Empty className="py-12" icon={<CalendarDays />} title={`No ${when} to pick for yet`}>
            Once a {when} with final games is over, the stats pick its players here for you to approve.
          </Empty>
        </Card>
      ) : (
        <Card>
          <CardHeader
            title={`${PERIOD_TITLE[period]}, ${chosen.name}`}
            subtitle={chosen.approved ? `Approved ${formatDay(chosen.approved.toISOString().slice(0, 10), 'day')}: on the site.`
              : chosen.rows.some(r => r.playerId) ? 'Picked by the stats. Waiting for your approval: not on the site yet.' : `Not picked yet.`}
            action={
              <div className="flex flex-wrap gap-2">
                {!chosen.approved && chosen.rows.some(r => r.playerId) && (
                  <form action={approveStars.bind(null, slug, period, chosen.range.start)}>
                    <SubmitButton size="sm" icon={<Check className="size-4" />}>Approve</SubmitButton>
                  </form>
                )}
                {chosen.approved && (
                  <>
                    {/* the picture to post (src/app/api/og/stars): square for Instagram, wide for links */}
                    <a href={starsPictureUrl(slug, period, chosen.range.start, { version: chosen.approved.getTime(), download: true })} className={buttonClass('secondary', 'sm')}>
                      <Download className="size-4" aria-hidden /> Download square picture
                    </a>
                    <a href={starsPictureUrl(slug, period, chosen.range.start, { wide: true, version: chosen.approved.getTime(), download: true })} className={buttonClass('secondary', 'sm')}>
                      <Download className="size-4" aria-hidden /> Download wide picture
                    </a>
                  </>
                )}
                {chosen.approved && (
                  <form action={unapproveStars.bind(null, slug, period, chosen.range.start)}>
                    <SubmitButton size="sm" variant="secondary" icon={<EyeOff className="size-4" />} confirm="Take these players off the site?">Take off the site</SubmitButton>
                  </form>
                )}
                {!chosen.approved && (
                  <form action={pickFromStats.bind(null, slug, period, chosen.range.start, season.id)}>
                    <SubmitButton size="sm" variant="secondary" icon={<RefreshCw className="size-4" />}
                      confirm={chosen.rows.some(r => !r.auto) ? 'Pick again from the stats? The players you chose yourself are dropped.' : undefined}>
                      {chosen.rows.length ? 'Pick again from the stats' : 'Pick from the stats'}
                    </SubmitButton>
                  </form>
                )}
              </div>
            }
          />
          <div className="grid gap-px overflow-hidden border-t border-slate-100 bg-slate-100 sm:grid-cols-2">
            {SLOTS.map(slot => {
              const row = chosen.rows.find(r => r.slot === slot);
              const who = row?.playerId ? people.get(row.playerId) : null;
              const t = team(row?.teamId ?? null);
              const options = (board?.board[slot] ?? []).slice(0, 25);
              return (
                <div key={slot} className="bg-white p-4 sm:p-5">
                  <div className="flex items-center gap-2">
                    <h3 className="font-semibold text-slate-900">{slotTitle(slot, period)}</h3>
                    {row && !row.auto && <Badge tone={row.playerId ? 'purple' : 'neutral'}>{row.playerId ? 'Your choice' : 'Left out'}</Badge>}
                  </div>
                  {who && row?.line ? (
                    <div className="mt-3 flex items-start gap-3">
                      <Avatar name={who.name} photoKey={who.photoKey} size={44} />
                      <div className="min-w-0">
                        <p className="font-semibold text-slate-900">{who.name} <span className="font-normal text-slate-500">{who.position}</span></p>
                        {t && <p className="flex items-center gap-1.5 text-sm text-slate-600"><TeamLogo team={t} size={16} />{t.city} {t.name}</p>}
                        <p className="mt-1 text-sm text-slate-600">{starSummary(row.line)}</p>
                      </div>
                    </div>
                  ) : (
                    <p className="mt-3 text-sm text-slate-500">{row ? 'You left this pick out.' : options.length ? 'No pick.' : `Nobody qualifies this ${when}.`}</p>
                  )}
                  <details className="mt-3">
                    <summary className="cursor-pointer text-sm font-medium text-brand hover:underline">{who ? 'Change…' : 'Choose…'}</summary>
                    <p className="mt-2 text-xs text-slate-500">{SLOT_HOW[slot]}</p>
                    <form action={chooseStar.bind(null, slug, period, chosen.range.start, slot, season.id)} className="mt-2 flex flex-wrap items-center gap-2">
                      <Select name="playerId" aria-label={slotTitle(slot, period)} required defaultValue="" className="!h-9 min-w-0 flex-1 basis-64">
                        <option value="" disabled>Pick the player…</option>
                        {options.map(c => {
                          const ct = team(c.teamId);
                          return <option key={c.playerId} value={c.playerId}>{c.name}{ct ? ` (${ct.abbr || ct.name})` : ''}: {starSummary(c.line)}</option>;
                        })}
                        <option value="none">Leave this pick out</option>
                      </Select>
                      <SubmitButton size="sm" variant="secondary">Use</SubmitButton>
                    </form>
                  </details>
                </div>
              );
            })}
          </div>
        </Card>
      )}

      {list.length > 1 && (
        <Card className="mt-6">
          <CardHeader title={period === 'week' ? 'Every week' : 'Every month'} subtitle={season.name} />
          <div className="overflow-x-auto">
            <table className="w-full min-w-[44rem] text-sm">
              <thead>
                <tr className="border-y border-slate-100 bg-slate-50 text-left text-xs font-semibold text-slate-500">
                  <th scope="col" className="px-4 py-2 sm:px-5">{period === 'week' ? 'Week' : 'Month'}</th>
                  {SLOTS.map(s => <th key={s} scope="col" className="px-3 py-2">{SLOT_LABEL[s]}</th>)}
                  <th scope="col" className="px-4 py-2 text-right sm:px-5">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {list.map(p => {
                  const isChosen = p.range.start === chosen?.range.start;
                  const picked = p.rows.some(r => r.playerId);
                  return (
                    <tr key={p.range.start} className={cx(isChosen && 'bg-brand-soft/50')}>
                      <td className="px-4 py-2.5 sm:px-5">
                        <Link href={link({ start: p.range.start })} aria-current={isChosen ? 'true' : undefined} className="font-medium text-slate-900 hover:text-brand hover:underline">{p.name}</Link>
                      </td>
                      {SLOTS.map(s => {
                        const r = p.rows.find(x => x.slot === s);
                        const who = r?.playerId ? people.get(r.playerId) : null;
                        return <td key={s} className="px-3 py-2.5 text-slate-700">{who ? who.short : <span className="text-slate-400">–</span>}</td>;
                      })}
                      <td className="px-4 py-2.5 text-right sm:px-5">
                        {p.approved ? <Badge tone="green">On the site</Badge> : picked ? <Badge tone="amber">To approve</Badge> : <Badge>Not picked</Badge>}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </Card>
      )}
      {settings}
    </>
  );
}
