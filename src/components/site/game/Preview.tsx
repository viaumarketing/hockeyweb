// Before puck drop: the two teams side by side (records, scoring, special teams), the players to
// watch and the goalies. And for every game: the season series between the two teams.
import Link from 'next/link';
import { TeamLogo } from '@/components/hockey/TeamLogo';
import { Avatar } from '@/components/ui/Avatar';
import { Card, CardHeader } from '@/components/ui/Card';
import { cx } from '@/lib/cx';
import { fixed, pct } from '@/lib/hockey/format';
import { type PlayerStatSettings, statShown } from '@/lib/hockey/stat-catalog';
import { leagueTeams, type GameRow, type TeamLite } from '@/lib/hockey/queries';
import { num, type Translator } from '@/lib/i18n';
import { streakText } from '@/lib/i18n/hockey';
import type { Matchup } from '@/lib/site/game';
import { dayText, finalText, ordinalText, timeText } from '@/lib/site/i18n';
import { siteText } from '@/lib/site/language';
import { TicketsCard } from '../team/TeamCards';

type Href = (id: number) => string;
type Side = Matchup['home'];

const rec = (s: Side) => (s.place ? `${s.place.row.w}-${s.place.row.l}-${s.place.row.otl + s.place.row.sol}${s.place.row.t ? `-${s.place.row.t}` : ''}` : '-');
/** "23.5%" / "23,5 %". */
const pctText = (t: Translator, v: number | null | undefined) => (v == null ? '-' : t.locale === 'fr' ? `${num('fr', (v * 100).toFixed(1))}\u00a0%` : `${(v * 100).toFixed(1)}%`);

export async function TaleOfTheTape({ away, home, m, t: given }: { away: TeamLite; home: TeamLite; m: Matchup; t?: Translator }) {
  const t = await siteText(given);
  const dec = (v: number | null | undefined) => num(t.locale, fixed(v, 2));
  const rows: { label: string; a: string; h: string; better?: 'a' | 'h' | null }[] = [];
  const cmp = (a: number | null | undefined, h: number | null | undefined, low = false): 'a' | 'h' | null => {
    if (a == null || h == null || a === h) return null;
    return (low ? a < h : a > h) ? 'a' : 'h';
  };
  rows.push({ label: t('Record'), a: rec(m.away), h: rec(m.home) });
  rows.push({ label: t('Points'), a: String(m.away.place?.row.pts ?? '-'), h: String(m.home.place?.row.pts ?? '-'), better: cmp(m.away.place?.row.pts, m.home.place?.row.pts) });
  if (m.away.place?.divRank || m.home.place?.divRank) {
    const place = (s: Side) => {
      if (!s.place?.divRank) return '-';
      const rank = ordinalText(t, s.place.divRank);
      return s.place.divName ? t('{rank} {group}|standing', { rank, group: s.place.divName }) : rank;
    };
    rows.push({ label: t('Standing'), a: place(m.away), h: place(m.home) });
  }
  const as = m.away.stats;
  const hs = m.home.stats;
  if (as?.gp || hs?.gp) {
    rows.push({ label: t('Goals for / game'), a: dec(as?.gfpg), h: dec(hs?.gfpg), better: cmp(as?.gfpg, hs?.gfpg) });
    rows.push({ label: t('Goals against / game'), a: dec(as?.gapg), h: dec(hs?.gapg), better: cmp(as?.gapg, hs?.gapg, true) });
    rows.push({ label: t('Power play'), a: pctText(t, as?.ppPct), h: pctText(t, hs?.ppPct), better: cmp(as?.ppPct, hs?.ppPct) });
    rows.push({ label: t('Penalty kill'), a: pctText(t, as?.pkPct), h: pctText(t, hs?.pkPct), better: cmp(as?.pkPct, hs?.pkPct) });
  }
  rows.push({ label: t('Last 10'), a: m.away.place?.row.l10 || '-', h: m.home.place?.row.l10 || '-' });
  rows.push({ label: t('Streak'), a: streakText(t, m.away.place?.row.streak) || '-', h: streakText(t, m.home.place?.row.streak) || '-' });
  return (
    <Card>
      <CardHeader title={t('Tale of the tape')} />
      <table className="w-full text-sm">
        <thead>
          <tr className="border-b border-slate-100">
            <th scope="col" className="w-1/3 px-5 py-2.5 text-left"><span className="flex items-center gap-2 font-semibold text-slate-900"><TeamLogo team={away} size={22} />{away.abbr}</span></th>
            <th scope="col" className="w-1/3 py-2.5"><span className="sr-only">{t('Stat')}</span></th>
            <th scope="col" className="w-1/3 px-5 py-2.5 text-right"><span className="flex items-center justify-end gap-2 font-semibold text-slate-900">{home.abbr}<TeamLogo team={home} size={22} /></span></th>
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100">
          {rows.map(r => (
            <tr key={r.label}>
              <td className={cx('px-5 py-2.5 tabular-nums', r.better === 'a' ? 'font-bold text-slate-900' : 'text-slate-700')}>{r.a}</td>
              <th scope="row" className="py-2.5 text-center text-xs font-medium text-slate-500">{r.label}</th>
              <td className={cx('px-5 py-2.5 text-right tabular-nums', r.better === 'h' ? 'font-bold text-slate-900' : 'text-slate-700')}>{r.h}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </Card>
  );
}

function Watch({ side, team, playerHref, stats, t }: { side: Side; team: TeamLite; playerHref: Href; stats: PlayerStatSettings; t: Translator }) {
  const gaa = statShown(stats, 'goalie', 'gaa');
  const sv = statShown(stats, 'goalie', 'svPct');
  return (
    <div className="min-w-0">
      <h3 className="mb-2 flex items-center gap-2 text-sm font-semibold text-slate-900"><TeamLogo team={team} size={20} />{team.city} {team.name}</h3>
      {side.top.length === 0 && side.goalies.length === 0 && <p className="text-sm text-slate-500">{t('No stats yet this season.')}</p>}
      <ul className="space-y-2">
        {side.top.map(r => (
          <li key={r.playerId} className="flex items-center gap-3">
            <Avatar name={r.player.name} photoKey={r.player.photoKey} size={32} />
            <div className="min-w-0 flex-1">
              <Link href={playerHref(r.playerId)} className="block truncate text-sm font-medium text-slate-900 hover:underline">{r.player.name}</Link>
              <p className="text-xs text-slate-500">{r.position ? t(`${r.position}|position`) : r.position} · {t('{n} GP', { n: r.gp })}</p>
            </div>
            <span className="text-right text-sm tabular-nums text-slate-700"><span className="font-bold text-slate-900">{r.pts}</span> {t('PTS')}<span className="block text-xs text-slate-500">{t('{g} G · {a} A', { g: r.g, a: r.a })}</span></span>
          </li>
        ))}
        {side.goalies.map(r => (
          <li key={`g${r.playerId}`} className="flex items-center gap-3">
            <Avatar name={r.player.name} photoKey={r.player.photoKey} size={32} />
            <div className="min-w-0 flex-1">
              <Link href={playerHref(r.playerId)} className="block truncate text-sm font-medium text-slate-900 hover:underline">{r.player.name}</Link>
              <p className="text-xs text-slate-500">{t('G|position')} · {r.w}-{r.l}-{r.otl + r.sol}</p>
            </div>
            <span className="text-right text-sm tabular-nums text-slate-700">
              {gaa ? <><span className="font-bold text-slate-900">{num(t.locale, fixed(r.gaa, 2))}</span> {t('GAA')}</> : <><span className="font-bold text-slate-900">{r.w}</span> {t('W')}</>}
              {sv && <span className="block text-xs text-slate-500">{num(t.locale, pct(r.svPct))} {t('SV%')}</span>}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

export async function PlayersToWatch({ away, home, m, playerHref, stats, t: given }: { away: TeamLite; home: TeamLite; m: Matchup; playerHref: Href; stats: PlayerStatSettings; t?: Translator }) {
  const t = await siteText(given);
  return (
    <Card>
      <CardHeader title={t('Players to watch')} />
      <div className="grid gap-6 p-5 sm:grid-cols-2">
        <Watch side={m.away} team={away} playerHref={playerHref} stats={stats} t={t} />
        <Watch side={m.home} team={home} playerHref={playerHref} stats={stats} t={t} />
      </div>
    </Card>
  );
}

export async function SeasonSeries({ g, series, gameHref, t: given }: { g: GameRow; series: Matchup['series']; gameHref: Href; t?: Translator }) {
  // a playoff game's series is the playoff games; any other game's, the season's other games
  const list = series.games.filter(x => (x.gameType === 'playoff') === (g.gameType === 'playoff'));
  if (!list.length || (list.length === 1 && list[0].id === g.id)) return null;
  const wins = (tid: number) => list.filter(x => x.status === 'final' && x.homeScore !== x.awayScore && (x.homeScore > x.awayScore ? x.homeTeamId : x.awayTeamId) === tid).length;
  const a = wins(g.awayTeamId);
  const h = wins(g.homeTeamId);
  const home = list.find(x => x.homeTeamId === g.homeTeamId)?.home ?? list[0].home;
  const away = list.find(x => x.awayTeamId === g.awayTeamId)?.away ?? list[0].away;
  const t = await siteText(given);
  const summary = a === h ? (a ? t('Series tied {a}-{h}', { a, h }) : t('First meeting this season')) : t('{team} leads {w}-{l}', { team: (a > h ? away : home).abbr, w: Math.max(a, h), l: Math.min(a, h) });
  return (
    <Card>
      <CardHeader title={g.gameType === 'playoff' ? t('Playoff series') : t('Season series')} subtitle={summary} />
      <ul className="divide-y divide-slate-100">
        {list.map(x => {
          const played = x.status === 'final' || x.status === 'live';
          return (
            <li key={x.id}>
              <Link href={gameHref(x.id)} aria-current={x.id === g.id ? 'page' : undefined} className={cx('flex items-center gap-3 px-5 py-2.5 text-sm hover:bg-slate-50', x.id === g.id && 'bg-brand-soft')}>
                <span className="w-20 shrink-0 text-slate-500">{dayText(t, x.date, 'day')}</span>
                <span className="flex min-w-0 flex-1 items-center gap-1.5">
                  <TeamLogo team={x.away} size={16} />
                  <span className={cx(played && x.awayScore > x.homeScore && 'font-semibold text-slate-900')}>{x.away.abbr}{played ? ` ${x.awayScore}` : ''}</span>
                  <span className="text-slate-400">@</span>
                  <TeamLogo team={x.home} size={16} />
                  <span className={cx(played && x.homeScore > x.awayScore && 'font-semibold text-slate-900')}>{x.home.abbr}{played ? ` ${x.homeScore}` : ''}</span>
                </span>
                <span className="shrink-0 text-xs text-slate-500">
                  {x.status === 'final' ? finalText(t, x.finalType === 'OT' || x.finalType === 'SO' ? x.finalType : null) : x.status === 'live' ? t('Live') : x.status === 'scheduled' ? timeText(t, x.time) : t(`${x.status}|status`)}
                </span>
              </Link>
            </li>
          );
        })}
      </ul>
    </Card>
  );
}

/** Tickets for a game still to come: the home team's prices and its "Buy tickets" button. */
export async function GameTickets({ leagueId, teamId }: { leagueId: number; teamId: number }) {
  const [team, t] = await Promise.all([leagueTeams(leagueId).then(m => m.get(teamId)), siteText()]);
  return team ? <TicketsCard team={team} title={t('Tickets · {team}', { team: team.name })} /> : null;
}
