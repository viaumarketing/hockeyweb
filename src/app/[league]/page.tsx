// The league's home page (placeholder until the public site module fills it in).
import { notFound } from 'next/navigation';
import { Card, CardHeader } from '@/components/ui/Card';
import { TeamLogo } from '@/components/hockey/TeamLogo';
import { standingsFor } from '@/lib/hockey/queries';
import { getCurrentSeason, resolveSite } from '@/lib/leagues';

export default async function LeagueHome({ params }: PageProps<'/[league]'>) {
  const site = await resolveSite((await params).league);
  if (!site) notFound();
  const season = await getCurrentSeason(site.league.id);
  const st = season ? await standingsFor(site.league, season.id) : null;
  return (
    <div className="mx-auto max-w-7xl px-4 py-8 sm:px-6">
      <Card>
        <CardHeader title="Standings" subtitle={season?.name} />
        <table className="data-table">
          <thead><tr><th>#</th><th>Team</th><th className="num">GP</th><th className="num">W</th><th className="num">L</th><th className="num">OTL</th><th className="num">PTS</th><th className="num">STRK</th></tr></thead>
          <tbody>
            {st?.rows.map(r => (
              <tr key={r.team.id}>
                <td>{r.rank}</td>
                <td><span className="flex items-center gap-2"><TeamLogo team={r.team} size={24} />{r.team.city} {r.team.name}</span></td>
                <td className="num">{r.gp}</td><td className="num">{r.w}</td><td className="num">{r.l}</td><td className="num">{r.otl + r.sol}</td>
                <td className="num font-bold">{r.pts}</td><td className="num">{r.streak}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>
    </div>
  );
}
