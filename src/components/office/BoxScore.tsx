// A played game's box score for the office: goals and shots by period, the scoring and penalty
// summaries, goalies and the three stars. Corrections are made in the scoring console.
import { Star } from 'lucide-react';
import { TeamLogo } from '@/components/hockey/TeamLogo';
import { Badge } from '@/components/ui/Badge';
import type { GameDetail } from '@/lib/hockey/queries';
import { cx } from '@/lib/cx';

type Ref = { name: string; number: string | null } | null;
const who = (p: Ref) => (p ? `${p.number ? `#${p.number} ` : ''}${p.name}` : 'Unknown player');

function ByPeriod({ d, label, values, totals, so }: {
  d: GameDetail;
  label: string;
  values: Record<number, Record<number, number>>;
  totals: Record<number, number>;
  so?: boolean;
}) {
  const sides = [d.away, d.home];
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[18rem] text-sm">
        <caption className="sr-only">{label} by period</caption>
        <thead>
          <tr className="text-xs uppercase tracking-wide text-slate-500">
            <th scope="col" className="py-1.5 pr-3 text-left font-semibold">{label}</th>
            {d.periods.map(p => <th key={p.n} scope="col" className="w-10 px-1 py-1.5 text-center font-semibold">{p.label}</th>)}
            {so && <th scope="col" className="w-10 px-1 py-1.5 text-center font-semibold">SO</th>}
            <th scope="col" className="w-12 py-1.5 pl-1 text-center font-bold text-slate-700">T</th>
          </tr>
        </thead>
        <tbody>
          {sides.map(t => (
            <tr key={t.id} className="border-t border-slate-100">
              <th scope="row" className="py-2 pr-3 text-left font-semibold">
                <span className="flex items-center gap-2"><TeamLogo team={t} size={20} /> {t.abbr}</span>
              </th>
              {d.periods.map(p => <td key={p.n} className="px-1 py-2 text-center tabular-nums text-slate-600">{values[t.id]?.[p.n] ?? 0}</td>)}
              {so && <td className="px-1 py-2 text-center tabular-nums text-slate-600">{d.game.soWinnerTeamId === t.id ? 1 : 0}</td>}
              <td className="py-2 pl-1 text-center font-bold tabular-nums">{totals[t.id] ?? 0}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function BoxScore({ d }: { d: GameDetail }) {
  const g = d.game;
  const score = { [g.homeTeamId]: g.homeScore, [g.awayTeamId]: g.awayScore };
  const hasShots = Object.values(d.shotTotals).some(n => n > 0);
  const stars = d.stars.filter((s): s is NonNullable<typeof s> => !!s);
  return (
    <div className="space-y-6">
      <div className={cx('grid gap-6', hasShots && 'lg:grid-cols-2')}>
        <ByPeriod d={d} label="Goals" values={d.scoreByPeriod} totals={score} so={d.hasSO} />
        {hasShots && <ByPeriod d={d} label="Shots" values={d.shots} totals={d.shotTotals} />}
      </div>

      <section>
        <h3 className="eyebrow mb-2">Scoring</h3>
        {d.goals.length ? (
          <ol className="divide-y divide-slate-100 rounded-lg border border-slate-200">
            {d.goals.map(gl => (
              <li key={gl.id} className="flex flex-wrap items-baseline gap-x-3 gap-y-1 px-3 py-2 text-sm">
                <span className="w-20 shrink-0 whitespace-nowrap tabular-nums text-slate-500">{gl.periodLabel} {gl.time}</span>
                <span className="w-10 shrink-0 font-semibold">{gl.team.abbr}</span>
                <span className="order-last min-w-0 basis-full sm:order-none sm:basis-auto sm:flex-1">
                  <span className="font-semibold text-slate-900">{who(gl.scorer)}</span>
                  <span className="text-slate-500">
                    {gl.a1 ? ` (${who(gl.a1)}${gl.a2 ? `, ${who(gl.a2)}` : ''})` : ' (unassisted)'}
                  </span>
                </span>
                <span className="ml-auto flex shrink-0 items-center gap-1.5">
                  {gl.strength && gl.strength !== 'EV' && <Badge tone="blue">{gl.strength}</Badge>}
                  {gl.emptyNet && <Badge>EN</Badge>}
                  {gl.gwg && <Badge tone="green">GWG</Badge>}
                  <span className="w-12 text-right tabular-nums text-slate-500">{gl.awayScore}–{gl.homeScore}</span>
                </span>
              </li>
            ))}
          </ol>
        ) : <p className="text-sm text-slate-500">No goals.</p>}
      </section>

      <section>
        <h3 className="eyebrow mb-2">Penalties</h3>
        {d.penalties.length ? (
          <ol className="divide-y divide-slate-100 rounded-lg border border-slate-200">
            {d.penalties.map(p => (
              <li key={p.id} className="flex flex-wrap items-baseline gap-x-3 gap-y-1 px-3 py-2 text-sm">
                <span className="w-20 shrink-0 whitespace-nowrap tabular-nums text-slate-500">{p.periodLabel} {p.time}</span>
                <span className="w-10 shrink-0 font-semibold">{p.team.abbr}</span>
                <span className="order-last min-w-0 basis-full sm:order-none sm:basis-auto sm:flex-1">
                  <span className="font-medium text-slate-900">{p.player ? who(p.player) : 'Bench'}</span>
                  <span className="text-slate-500"> · {p.infraction || 'Penalty'}{p.servedBy ? `, served by ${who(p.servedBy)}` : ''}</span>
                </span>
                <span className="ml-auto flex shrink-0 items-center gap-1.5">
                  {p.review && <Badge tone="amber">Review</Badge>}
                  <span className="tabular-nums text-slate-600">{p.pim ?? 0} min</span>
                </span>
              </li>
            ))}
          </ol>
        ) : <p className="text-sm text-slate-500">No penalties.</p>}
      </section>

      {d.goalies.length > 0 && (
        <section>
          <h3 className="eyebrow mb-2">Goalies</h3>
          <div className="overflow-x-auto rounded-lg border border-slate-200">
            <table className="w-full min-w-[26rem] text-sm">
              <thead className="bg-slate-50 text-xs uppercase tracking-wide text-slate-500">
                <tr>
                  <th scope="col" className="px-3 py-2 text-left font-semibold">Goalie</th>
                  <th scope="col" className="px-2 py-2 text-right font-semibold">SA</th>
                  <th scope="col" className="px-2 py-2 text-right font-semibold">GA</th>
                  <th scope="col" className="px-2 py-2 text-right font-semibold">SV%</th>
                  <th scope="col" className="px-2 py-2 text-right font-semibold">TOI</th>
                  <th scope="col" className="px-3 py-2 text-right font-semibold">Dec</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {d.goalies.map(r => (
                  <tr key={`${r.teamId}:${r.playerId}`}>
                    <td className="px-3 py-2"><span className="font-semibold">{r.team.abbr}</span> {who(r.player)}</td>
                    <td className="px-2 py-2 text-right tabular-nums">{r.sa}</td>
                    <td className="px-2 py-2 text-right tabular-nums">{r.ga}</td>
                    <td className="px-2 py-2 text-right tabular-nums">{r.svPct == null ? '—' : r.svPct.toFixed(3).replace(/^0/, '')}</td>
                    <td className="px-2 py-2 text-right tabular-nums">{r.toiText}</td>
                    <td className="px-3 py-2 text-right font-semibold">{r.decision ?? ''}{r.so ? ' · SO' : ''}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {stars.length > 0 && (
        <section>
          <h3 className="eyebrow mb-2">Three stars</h3>
          <ol className="flex flex-wrap gap-2">
            {stars.map((s, i) => (
              <li key={s.id} className="flex items-center gap-2 rounded-full bg-amber-50 px-3 py-1 text-sm text-amber-900 ring-1 ring-inset ring-amber-200">
                <Star className="size-3.5 fill-current" aria-hidden />
                <span className="sr-only">Star {i + 1}:</span>
                <span className="font-semibold">{s.name}</span>
                {s.team && <span className="text-amber-700">{s.team.abbr}</span>}
              </li>
            ))}
          </ol>
        </section>
      )}
    </div>
  );
}
