// Embed: the league's leaders (or one team's, ?team=) in points, goals and goals-against average,
// or the categories asked for (?cats=points,goals,assists,gaa,svpct,wins); ?limit= players each
// (5 by default, 10 at most).
import type { Metadata } from 'next';
import { TeamLogo } from '@/components/hockey/TeamLogo';
import { EmbedFrame } from '@/components/site/embed/EmbedFrame';
import { fixed, pct } from '@/lib/hockey/format';
import { goalieStatsFor, leadersFor, skaterStatsFor, standingsFor, type TeamLite } from '@/lib/hockey/queries';
import { statShown } from '@/lib/hockey/stat-catalog';
import { pickLeaders } from '@/lib/hockey/stats';
import { num, translator } from '@/lib/i18n';
import { getCurrentSeason, getLeagueBySlug, leagueAbsoluteUrl } from '@/lib/leagues';
import { embedLimit, LEADER_CATS, leaderCats, showHeader, type LeaderCat } from '@/lib/site/embed';
import { embedT } from '@/lib/site/language';
import { one } from '@/lib/site/params';
import { findTeam } from '@/lib/site/teams';

export async function generateMetadata({ params, searchParams }: PageProps<'/embed/[league]/leaders'>): Promise<Metadata> {
  const league = await getLeagueBySlug((await params).league);
  return { title: (league ? embedT(league, await searchParams) : translator('en'))('Leaders') };
}

export default async function EmbedLeaders({ params, searchParams }: PageProps<'/embed/[league]/leaders'>) {
  const league = (await getLeagueBySlug((await params).league))!;
  const sp = await searchParams;
  const t = embedT(league, sp);
  const [season, site, team] = await Promise.all([getCurrentSeason(league.id), leagueAbsoluteUrl(league), findTeam(league.id, one(sp.team))]);
  const limit = embedLimit(sp.limit, 5, 10);
  const cats = leaderCats(sp.cats);
  const header = showHeader('leaders', sp.header);
  const more = { href: `${site}/stats`, label: t('All stats') };
  if (!season) {
    return <EmbedFrame league={league} site={site} lang={t.locale} header={header} title={t('Leaders')} more={more}><p className="px-3 py-8 text-center text-slate-500">{t("The season hasn't started yet.")}</p></EmbedFrame>;
  }
  let L: Awaited<ReturnType<typeof leadersFor>>;
  if (team) {
    const [sk, gs, st] = await Promise.all([skaterStatsFor(league, season.id), goalieStatsFor(league, season.id), standingsFor(league, season.id)]);
    const gp = st.rows.find(r => r.team.id === team.id)?.gp ?? 0;
    L = pickLeaders(sk.filter(r => r.teamId === team.id), gs.filter(r => r.teamId === team.id), gp, limit, false);
  } else {
    L = await leadersFor(league, season.id, limit);
  }
  type Entry = { playerId: number; player: { name: string }; team: TeamLite; value: string };
  const lists: Record<LeaderCat, Entry[]> = {
    points: L.points.map(r => ({ ...r, value: String(r.pts) })),
    goals: L.goals.map(r => ({ ...r, value: String(r.g) })),
    assists: L.assists.map(r => ({ ...r, value: String(r.a) })),
    gaa: L.gaa.map(r => ({ ...r, value: num(t.locale, fixed(r.gaa, 2)) })),
    svpct: L.svPct.map(r => ({ ...r, value: num(t.locale, pct(r.svPct)) })),
    wins: L.wins.map(r => ({ ...r, value: String(r.w) })),
  };
  // a category whose stat the league turned off isn't shown (points, goals, assists and wins always are)
  const on = league.rules.playerStats;
  const off: Partial<Record<LeaderCat, boolean>> = { gaa: !statShown(on, 'goalie', 'gaa'), svpct: !statShown(on, 'goalie', 'svPct') };
  const shown = cats.filter(c => lists[c].length && !off[c]);

  return (
    <EmbedFrame league={league} site={site} lang={t.locale} header={header} title={team ? t('{team} leaders', { team: team.name }) : `${t('Leaders')} · ${season.name}`} more={more}>
      {!shown.length ? (
        <p className="px-3 py-8 text-center text-slate-500">{t('Leaders appear here after the first games.')}</p>
      ) : shown.map(c => (
        <section key={c} aria-labelledby={`cat-${c}`}>
          <h2 id={`cat-${c}`} className="bg-slate-50 px-3 py-1.5 text-xs font-bold uppercase tracking-wider text-slate-600">{t(LEADER_CATS[c])}</h2>
          <ol className="divide-y divide-slate-100">
            {lists[c].slice(0, limit).map((r, i) => (
              <li key={r.playerId}>
                <a href={`${site}/players/${r.playerId}`} target="_blank" rel="noopener" className="flex items-center gap-2 px-3 py-1.5 hover:bg-slate-50">
                  <span className="w-4 shrink-0 text-right text-xs text-slate-400">{i + 1}</span>
                  <TeamLogo team={r.team} size={18} />
                  <span className="min-w-0 flex-1 truncate font-medium">{r.player.name}</span>
                  {!team && <span className="shrink-0 text-xs text-slate-500">{r.team.abbr}</span>}
                  <span className="w-12 shrink-0 text-right font-bold tabular-nums">{r.value}</span>
                </a>
              </li>
            ))}
          </ol>
        </section>
      ))}
    </EmbedFrame>
  );
}
