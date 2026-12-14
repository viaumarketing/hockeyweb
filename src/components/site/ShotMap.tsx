'use client';
// A shot chart: where shots came from, on the half of the ice the team attacks (the net at the top,
// the shooter's left on the left). Goals are filled dots, other shots on goal rings; shots that missed
// the net (×) and blocked shots (squares) are lighter. One period filter for every side, a legend, a
// summary under each map (what a screen reader reads for it), and a table view with the counts by area
// of the ice. Everything is worked out on the server (src/lib/site/shot-map.ts): this only draws it.
import { useState } from 'react';
import { cx } from '@/lib/cx';
import { useT } from '@/lib/i18n/client';
import { pctIn } from '@/lib/site/i18n';
import type { AreaRow, MapSpot, ShotMapData, ShotSide, SpotKind } from '@/lib/site/shot-map';

// goals and shots on goal: the strong colour; misses and blocks: a lighter grey-blue (both pass 3:1
// on white; shapes tell them apart too)
const STRONG = '#257de0';
const LIGHT = '#8391a6';
const LABEL: Record<SpotKind, string> = { goal: 'Goal', shot: 'Shot on goal', miss: 'Missed the net', block: 'Blocked' };
const ORDER: Record<SpotKind, number> = { miss: 0, block: 1, shot: 2, goal: 3 };

const pctText = (p: number | null) => (p == null ? '–' : `${(p * 100).toFixed(1)}%`);

/** The rink's lines, kept quiet so the shots stand out. In feet: 85 wide, 100 from the end boards to the red line. */
function Rink() {
  const red = '#efb3b0';
  const blue = '#a8c3e8';
  return (
    <g aria-hidden>
      <path d="M0,100 L0,28 A28,28 0 0 1 28,0 L57,0 A28,28 0 0 1 85,28 L85,100 Z" fill="#fff" />
      <rect x={0} y={74.5} width={85} height={1} fill={blue} />
      <rect x={0} y={99.3} width={85} height={0.7} fill={red} />
      <path d="M27.5,100 A15,15 0 0 1 57.5,100" fill="none" stroke={blue} strokeWidth={0.35} />
      <line x1={5.75} y1={11} x2={79.25} y2={11} stroke={red} strokeWidth={0.35} />
      <path d="M36.5,11 A6,6 0 0 0 48.5,11 Z" fill="#e6effb" stroke={red} strokeWidth={0.3} />
      <rect x={39.5} y={7.7} width={6} height={3.3} rx={0.6} fill="#f1f5f9" stroke="#94a3b8" strokeWidth={0.3} />
      {[20.5, 64.5].map(cx => (
        <g key={cx}>
          <circle cx={cx} cy={31} r={15} fill="none" stroke={red} strokeWidth={0.35} />
          <circle cx={cx} cy={31} r={0.9} fill={red} />
          <circle cx={cx} cy={80} r={0.9} fill={red} />
        </g>
      ))}
      <path d="M0,100 L0,28 A28,28 0 0 1 28,0 L57,0 A28,28 0 0 1 85,28 L85,100 Z" fill="none" stroke="#cbd5e1" strokeWidth={0.6} />
    </g>
  );
}

/** A mark's shape. Sizes are in feet (the drawing scales); outlines stay 2px. */
function Glyph({ kind, x, y }: { kind: SpotKind; x: number; y: number }) {
  const ns = { vectorEffect: 'non-scaling-stroke' as const };
  if (kind === 'goal') return <circle cx={x} cy={y} r={1.8} fill={STRONG} stroke="#fff" strokeWidth={1.5} {...ns} />;
  if (kind === 'shot') return <circle cx={x} cy={y} r={1.5} fill="#fff" stroke={STRONG} strokeWidth={2} {...ns} />;
  if (kind === 'miss') {
    const k = 1.15;
    return <path d={`M${x - k},${y - k}L${x + k},${y + k}M${x + k},${y - k}L${x - k},${y + k}`} stroke={LIGHT} strokeWidth={2} strokeLinecap="round" fill="none" {...ns} />;
  }
  return <rect x={x - 1.1} y={y - 1.1} width={2.2} height={2.2} fill={LIGHT} stroke="#fff" strokeWidth={1} {...ns} />;
}

/** The legend's own small drawing of each mark. */
function LegendGlyph({ kind }: { kind: SpotKind }) {
  return (
    <svg viewBox="0 0 6 6" className="size-4 shrink-0" aria-hidden>
      <Glyph kind={kind} x={3} y={3} />
    </svg>
  );
}

function Legend({ counts }: { counts?: Record<SpotKind, number> }) {
  const t = useT();
  return (
    <ul className="flex flex-wrap gap-x-4 gap-y-1.5 text-xs text-slate-600" aria-label={t('Legend')}>
      {(['goal', 'shot', 'miss', 'block'] as SpotKind[]).map(k => (
        <li key={k} className="flex items-center gap-1.5">
          <LegendGlyph kind={k} />
          {t(LABEL[k])}{counts ? <span className="tabular-nums text-slate-400">({counts[k]})</span> : null}
        </li>
      ))}
    </ul>
  );
}

function RinkMap({ side, spots, summary, id }: { side: ShotSide; spots: MapSpot[]; summary: string; id: string }) {
  const t = useT();
  const [hover, setHover] = useState<MapSpot | null>(null);
  const drawn = [...spots].sort((a, b) => ORDER[a.kind] - ORDER[b.kind]);
  return (
    <figure className="min-w-0">
      <div className="relative mx-auto w-full max-w-[22rem]">
        <svg viewBox="-1 -1 87 102" className="block h-auto w-full touch-manipulation select-none" role="img" aria-labelledby={`${id}-sum`}>
          <Rink />
          {drawn.map(s => <Glyph key={s.id} kind={s.kind} x={s.cx} y={s.cy} />)}
          {/* bigger, invisible targets for the pointer, over the marks */}
          {drawn.map(s => (
            <circle
              key={`t${s.id}`} cx={s.cx} cy={s.cy} r={2.8} fill="transparent" pointerEvents="all"
              onMouseEnter={() => setHover(s)} onMouseLeave={() => setHover(h => (h?.id === s.id ? null : h))}
              onClick={() => setHover(h => (h?.id === s.id ? null : s))}
            />
          ))}
        </svg>
        {hover && (
          <div
            aria-hidden
            className="pointer-events-none absolute z-10 w-max max-w-48 rounded-md bg-slate-900 px-2.5 py-1.5 text-xs leading-snug text-white shadow-lg"
            style={{
              left: `${((hover.cx + 1) / 87) * 100}%`,
              top: `${((hover.cy + 1) / 102) * 100}%`,
              transform: hover.cy < 20 ? 'translate(-50%, 14px)' : 'translate(-50%, calc(-100% - 12px))',
            }}
          >
            <p className="font-semibold">{t(LABEL[hover.kind])}{hover.when ? <span className="font-normal text-slate-300"> · {hover.when}</span> : null}</p>
            <p className="text-slate-300">{[hover.who, t(AREA_NAME[hover.area])].filter(Boolean).join(' · ')}</p>
          </div>
        )}
      </div>
      <figcaption id={`${id}-sum`} className="mx-auto mt-2 max-w-[22rem] text-xs leading-relaxed text-slate-600">
        <span className="sr-only">{t('{team}, shot map.', { team: side.title })} </span>{summary}
      </figcaption>
    </figure>
  );
}

const AREA_NAME: Record<MapSpot['area'], string> = { slot: 'Slot', left: 'Left circle', right: 'Right circle', point: 'Point', other: 'Other' };

function AreaTable({ rows, caption }: { rows: AreaRow[]; caption: string }) {
  const t = useT();
  const pct = (p: number | null) => pctIn(t, pctText(p));
  const total = rows.reduce((a, r) => ({
    attempts: a.attempts + r.attempts, onGoal: a.onGoal + r.onGoal, goals: a.goals + r.goals, missed: a.missed + r.missed, blocked: a.blocked + r.blocked,
  }), { attempts: 0, onGoal: 0, goals: 0, missed: 0, blocked: 0 });
  return (
    <div className="overflow-x-auto">
      <table className="data-table">
        <caption className="sr-only">{caption}</caption>
        <thead>
          <tr>
            <th scope="col" className="!pl-4">{t('Area')}</th>
            <th scope="col" className="num"><abbr title={t('Shot attempts')} className="no-underline">{t('Att|shot attempts')}</abbr></th>
            <th scope="col" className="num"><abbr title={t('Shots on goal, goals included')} className="no-underline">{t('SOG')}</abbr></th>
            <th scope="col" className="num"><abbr title={t('Goals')} className="no-underline">{t('G|goals')}</abbr></th>
            <th scope="col" className="num"><abbr title={t('Missed the net')} className="no-underline">{t('Miss|missed shots')}</abbr></th>
            <th scope="col" className="num"><abbr title={t('Blocked')} className="no-underline">{t('Blk|blocked shots')}</abbr></th>
            <th scope="col" className="num !pr-4"><abbr title={t('Shooting percentage: goals over shots on goal')} className="no-underline">{t('SH%')}</abbr></th>
          </tr>
        </thead>
        <tbody>
          {rows.map(r => (
            <tr key={r.area}>
              <th scope="row" className="!pl-4 text-left font-medium text-slate-800">{t(r.label)}</th>
              <td className="num">{r.attempts}</td>
              <td className="num">{r.onGoal}</td>
              <td className="num font-semibold text-slate-900">{r.goals}</td>
              <td className="num">{r.missed}</td>
              <td className="num">{r.blocked}</td>
              <td className="num !pr-4">{pct(r.pct)}</td>
            </tr>
          ))}
          <tr className="[&>*]:bg-slate-50 [&>*]:font-semibold [&>*]:text-slate-900">
            <th scope="row" className="!pl-4 text-left">{t('Total')}</th>
            <td className="num">{total.attempts}</td>
            <td className="num">{total.onGoal}</td>
            <td className="num">{total.goals}</td>
            <td className="num">{total.missed}</td>
            <td className="num">{total.blocked}</td>
            <td className="num !pr-4">{pct(total.onGoal ? total.goals / total.onGoal : null)}</td>
          </tr>
        </tbody>
      </table>
    </div>
  );
}

/**
 * The map (or maps: one a team on a game page), with its filter, legend and table view. `areas`:
 * show the counts by area under the map all the time (a player's page), instead of behind the
 * table-view switch.
 */
export function ShotMap({ data, id, areas = false }: { data: ShotMapData; id: string; areas?: boolean }) {
  const t = useT();
  const [filter, setFilter] = useState('all');
  const [table, setTable] = useState(false);
  const key = data.filters.some(f => f.key === filter) ? filter : 'all';
  const shown = (s: ShotSide) => (key === 'all' ? s.spots : s.spots.filter(x => String(x.period) === key));
  const filterLabel = data.filters.find(f => f.key === key)?.label;
  const counts = (() => {
    const c: Record<SpotKind, number> = { goal: 0, shot: 0, miss: 0, block: 0 };
    for (const s of data.sides) for (const x of shown(s)) c[x.kind]++;
    return c;
  })();
  const pill = (on: boolean) => cx(
    'rounded-full px-3 py-1 text-sm font-medium ring-1 ring-inset transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand',
    on ? 'bg-brand text-brand-contrast ring-brand' : 'bg-white text-slate-600 ring-slate-200 hover:bg-slate-50 hover:text-slate-900',
  );
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        {data.filters.length > 0 ? (
          <div role="group" aria-label={t('Period')} className="flex flex-wrap gap-1.5">
            {data.filters.map(f => (
              <button key={f.key} type="button" aria-pressed={f.key === key} onClick={() => setFilter(f.key)} className={pill(f.key === key)}>{f.label}</button>
            ))}
          </div>
        ) : <span />}
        {!areas && (
          <button type="button" aria-pressed={table} onClick={() => setTable(on => !on)} className="text-sm font-semibold text-brand hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand">
            {table ? t('Show the map') : t('Show as a table')}
          </button>
        )}
      </div>
      {!table && <Legend counts={counts} />}
      <div className={cx('grid gap-6', data.sides.length > 1 && 'sm:grid-cols-2')}>
        {data.sides.map(s => {
          const v = s.views[key] ?? s.views.all;
          return (
            <div key={s.key} className="min-w-0">
              {data.sides.length > 1 && <h3 className="mb-2 text-center text-sm font-bold uppercase tracking-wide text-slate-800">{s.title}</h3>}
              {table ? (
                <>
                  <AreaTable rows={v.areas} caption={filterLabel && key !== 'all'
                    ? t('{team}: shots by area of the ice, {period}', { team: s.title, period: filterLabel })
                    : t('{team}: shots by area of the ice', { team: s.title })} />
                  <p className="mt-2 text-xs leading-relaxed text-slate-600">{v.summary}</p>
                </>
              ) : (
                <RinkMap side={s} spots={shown(s)} summary={v.summary} id={`${id}-${s.key}`} />
              )}
            </div>
          );
        })}
      </div>
      {areas && data.sides.map(s => (
        <div key={`a${s.key}`}>
          <h3 className="mb-2 text-sm font-bold text-slate-800">{t('Shooting percentage by area')}</h3>
          <AreaTable rows={(s.views[key] ?? s.views.all).areas} caption={t('{team}: shots and shooting percentage by area of the ice', { team: s.title })} />
        </div>
      ))}
    </div>
  );
}
