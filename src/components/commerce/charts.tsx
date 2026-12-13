'use client';
// Small charts for the console and the league reports: columns over time (stacked by source),
// ranked bars, one whole split into parts, and a sparkline. Plain SVG and CSS, drawn at the
// size of their box, with a tooltip on hover and keyboard focus, and the numbers in a table.
// Colours are the validated categorical slots (see the dataviz notes): identity never rides on
// colour alone, since every chart with two or more series has a legend and a table.
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { cx } from '@/lib/cx';
import { formatMoney } from '@/lib/money';

/** Categorical slots, in fixed order (never cycled; a ninth series folds into "Other"). */
export const SERIES = ['#257de0', '#f47230', '#00b894', '#f2a600', '#ee7fac', '#008a17', '#6a4ce2', '#ec4647'];
const GRID = '#e2e8f0';
const TEXT_2 = '#64748b';

export type Unit = 'money' | 'hours' | 'count';

export function formatValue(v: number, unit: Unit, currency = 'cad', compact = false): string {
  if (unit === 'money') {
    if (compact && Math.abs(v) >= 1_000_000) {
      const cur = currency.toUpperCase();
      return new Intl.NumberFormat(cur === 'CAD' ? 'en-CA' : 'en-US', { style: 'currency', currency: cur, notation: 'compact', maximumFractionDigits: 1 }).format(v / 100);
    }
    return formatMoney(compact ? Math.round(v / 100) * 100 : v, currency, { compact });
  }
  if (unit === 'hours') {
    const h = v / 3600;
    return h >= 10 ? `${Math.round(h).toLocaleString('en-CA')} h` : `${h.toFixed(1)} h`;
  }
  return Math.round(v).toLocaleString('en-CA');
}

/** The box's width, once it is laid out (the server draws at `fallback`). */
function useWidth<T extends HTMLElement>(fallback: number) {
  const ref = useRef<T>(null);
  const [w, setW] = useState(fallback);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setW(Math.max(200, Math.floor(e.contentRect.width))));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, w] as const;
}

/** Clean axis ticks: 0, step, 2·step... covering max. */
function ticks(max: number, count = 4): number[] {
  if (max <= 0) return [0, 1];
  const raw = max / count;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map(m => m * mag).find(s => s >= raw) ?? raw;
  const out: number[] = [];
  for (let v = 0; v <= max + step * 0.001; v += step) out.push(v);
  if (out[out.length - 1] < max) out.push(out[out.length - 1] + step);
  return out;
}

/** A column whose top corners are rounded (4px) and whose base is square. */
function columnPath(x: number, y: number, w: number, h: number, r = 4): string {
  const rr = Math.min(r, w / 2, h);
  return `M${x},${y + h}V${y + rr}Q${x},${y} ${x + rr},${y}H${x + w - rr}Q${x + w},${y} ${x + w},${y + rr}V${y + h}Z`;
}

function Tooltip({ at, children }: { at: { x: number; y: number } | null; children: ReactNode }) {
  if (!at) return null;
  return (
    <div
      role="presentation"
      className="pointer-events-none absolute z-10 min-w-36 -translate-x-1/2 -translate-y-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs shadow-lift"
      style={{ left: at.x, top: at.y - 8 }}
    >
      {children}
    </div>
  );
}

function Legend({ series }: { series: { name: string; color: string }[] }) {
  return (
    <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-600">
      {series.map(s => (
        <li key={s.name} className="flex items-center gap-1.5">
          <span aria-hidden className="inline-block size-2.5 rounded-sm" style={{ background: s.color }} />
          {s.name}
        </li>
      ))}
    </ul>
  );
}

export interface Column {
  key: string;
  /** the axis label: "Dec" */
  label: string;
  /** the tooltip's title: "December 2026" */
  title: string;
  /** one value per series (stacked bottom to top) */
  values: number[];
}

/** Columns over time, one or several series stacked; the latest total is labelled. */
export function ColumnChart({ columns, series, unit, currency, height = 220, caption }: {
  columns: Column[];
  series: { name: string; color?: string }[];
  unit: Unit;
  currency?: string;
  height?: number;
  /** what the chart shows, for screen readers and the table */
  caption: string;
}) {
  const [box, width] = useWidth<HTMLDivElement>(640);
  const [hover, setHover] = useState<number | null>(null);
  const tableId = useId();
  const colored = series.map((s, i) => ({ name: s.name, color: s.color ?? SERIES[i] ?? SERIES[SERIES.length - 1] }));
  const totals = columns.map(c => c.values.reduce((a, v) => a + Math.max(0, v), 0));
  const tk = ticks(Math.max(0, ...totals));
  const top = tk[tk.length - 1] || 1;
  const fmt = (v: number, compact = false) => formatValue(v, unit, currency, compact);
  const padL = Math.max(36, ...tk.map(t => fmt(t, true).length * 6.4 + 10));
  const padR = 8;
  const padT = 22;
  const padB = 24;
  const plotW = width - padL - padR;
  const plotH = height - padT - padB;
  const band = plotW / Math.max(1, columns.length);
  const barW = Math.max(4, Math.min(24, band * 0.62));
  const y = (v: number) => padT + plotH - (v / top) * plotH;
  const every = band < 26 ? Math.ceil(26 / band) : 1;
  const last = columns.length - 1;

  return (
    <figure className="m-0">
      {colored.length > 1 && <div className="mb-3"><Legend series={colored} /></div>}
      <div ref={box} className="relative" onPointerLeave={() => setHover(null)}>
        <svg width={width} height={height} role="img" aria-label={caption} aria-describedby={tableId} className="block max-w-full overflow-visible">
          {tk.map(t => (
            <g key={t}>
              <line x1={padL} x2={width - padR} y1={y(t)} y2={y(t)} stroke={GRID} strokeWidth={1} shapeRendering="crispEdges" />
              <text x={padL - 8} y={y(t)} dy="0.32em" textAnchor="end" fontSize={11} fill={TEXT_2} className="tabular-nums">{fmt(t, true)}</text>
            </g>
          ))}
          {columns.map((c, i) => {
            const cx0 = padL + band * i + (band - barW) / 2;
            let acc = 0;
            const segs = c.values.map((v, si) => {
              const val = Math.max(0, v);
              const y1 = y(acc + val);
              const y0 = y(acc);
              acc += val;
              return { si, y1, h: y0 - y1, val };
            }).filter(s => s.val > 0);
            const topIdx = segs.length - 1;
            return (
              <g
                key={c.key}
                tabIndex={0}
                role="button"
                aria-label={`${c.title}: ${fmt(totals[i])}`}
                onPointerEnter={() => setHover(i)}
                onFocus={() => setHover(i)}
                onBlur={() => setHover(null)}
                style={{ opacity: hover == null || hover === i ? 1 : 0.45, transition: 'opacity 120ms', outline: 'none' }}
              >
                <rect x={padL + band * i} y={padT} width={band} height={plotH} fill="transparent" />
                {segs.map((s, k) => {
                  // a 2px surface gap between stacked parts
                  const gap = k < topIdx ? 2 : 0;
                  const h = Math.max(0, s.h - gap);
                  return k === topIdx
                    ? <path key={s.si} d={columnPath(cx0, s.y1, barW, h)} fill={colored[s.si].color} />
                    : <rect key={s.si} x={cx0} y={s.y1 + gap} width={barW} height={h} fill={colored[s.si].color} />;
                })}
                {hover === i && <rect x={padL + band * i + 1} y={padT - 2} width={band - 2} height={plotH + 4} fill="none" stroke="#94a3b8" strokeWidth={1} rx={4} />}
                {(i % every === 0 || i === last) && (
                  <text x={padL + band * i + band / 2} y={height - 6} textAnchor="middle" fontSize={11} fill={TEXT_2}>{c.label}</text>
                )}
              </g>
            );
          })}
          {columns.length > 0 && totals[last] > 0 && (
            <text x={padL + band * last + band / 2} y={y(totals[last]) - 6} textAnchor="middle" fontSize={11} fontWeight={600} fill="#0f172a" className="tabular-nums">
              {fmt(totals[last], true)}
            </text>
          )}
        </svg>
        <Tooltip at={hover == null ? null : { x: padL + band * hover + band / 2, y: y(totals[hover]) }}>
          {hover != null && (
            <>
              <p className="font-semibold text-slate-900">{columns[hover].title}</p>
              <ul className="mt-1 space-y-0.5">
                {colored.length > 1 && colored.map((s, si) => (
                  <li key={s.name} className="flex items-center justify-between gap-4">
                    <span className="flex items-center gap-1.5 text-slate-500"><span aria-hidden className="inline-block h-0.5 w-3 rounded" style={{ background: s.color }} />{s.name}</span>
                    <span className="font-semibold tabular-nums text-slate-900">{fmt(columns[hover].values[si] ?? 0)}</span>
                  </li>
                ))}
                <li className="flex items-center justify-between gap-4">
                  <span className="text-slate-500">{colored.length > 1 ? 'Total' : colored[0]?.name}</span>
                  <span className="font-semibold tabular-nums text-slate-900">{fmt(totals[hover])}</span>
                </li>
              </ul>
            </>
          )}
        </Tooltip>
      </div>
      <details className="mt-3 text-sm">
        <summary className="cursor-pointer text-xs font-medium text-slate-500 hover:text-slate-800">Show the numbers</summary>
        <div className="mt-2 overflow-x-auto">
          <table id={tableId} className="data-table">
            <caption className="sr-only">{caption}</caption>
            <thead>
              <tr><th>Period</th>{colored.map(s => <th key={s.name} className="num">{s.name}</th>)}{colored.length > 1 && <th className="num">Total</th>}</tr>
            </thead>
            <tbody>
              {columns.map((c, i) => (
                <tr key={c.key}>
                  <td>{c.title}</td>
                  {colored.map((s, si) => <td key={s.name} className="num">{fmt(c.values[si] ?? 0)}</td>)}
                  {colored.length > 1 && <td className="num font-medium">{fmt(totals[i])}</td>}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </figure>
  );
}

export interface BarRow {
  key: string;
  label: string;
  value: number;
  /** a second fact for the tooltip: "14 sales" */
  note?: string;
  href?: string;
}

/** Ranked horizontal bars, one series, the value at each bar's tip. */
export function BarList({ rows, unit, currency, caption, color = SERIES[0], empty = 'Nothing to show yet.' }: {
  rows: BarRow[];
  unit: Unit;
  currency?: string;
  caption: string;
  color?: string;
  empty?: string;
}) {
  const [hover, setHover] = useState<number | null>(null);
  const max = Math.max(0, ...rows.map(r => r.value));
  if (!rows.length) return <p className="py-6 text-center text-sm text-slate-500">{empty}</p>;
  return (
    <table className="w-full border-collapse text-sm">
      <caption className="sr-only">{caption}</caption>
      <tbody>
        {rows.map((r, i) => {
          const pct = max > 0 ? Math.max(0, r.value) / max : 0;
          const label = r.href ? <a href={r.href} className="hover:underline">{r.label}</a> : r.label;
          return (
            <tr
              key={r.key}
              tabIndex={0}
              onPointerEnter={() => setHover(i)}
              onPointerLeave={() => setHover(null)}
              onFocus={() => setHover(i)}
              onBlur={() => setHover(null)}
              className={cx('group outline-none', hover != null && hover !== i && 'opacity-60')}
              title={r.note ? `${r.label}: ${formatValue(r.value, unit, currency)} · ${r.note}` : undefined}
            >
              <th scope="row" className="w-[38%] max-w-0 truncate py-1.5 pr-3 text-left font-medium text-slate-700">{label}</th>
              <td className="py-1.5">
                <div className="flex items-center gap-2">
                  <div className="h-2.5 min-w-0 flex-1">
                    <div
                      className="h-full rounded-r-[4px] transition-[filter] group-hover:brightness-110 group-focus:ring-2 group-focus:ring-slate-300"
                      style={{ width: `${Math.max(pct * 100, r.value > 0 ? 1.5 : 0)}%`, background: color }}
                    />
                  </div>
                  <span className="w-20 shrink-0 text-right font-semibold tabular-nums text-slate-900">{formatValue(r.value, unit, currency)}</span>
                </div>
                {hover === i && r.note && <p className="mt-0.5 text-xs text-slate-500">{r.note}</p>}
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

export interface Part { key: string; name: string; value: number; note?: string }

/** One whole split into parts (a tall segmented bar): each part's share inside it, a legend, a table. */
export function SplitBar({ parts, unit, currency, caption }: { parts: Part[]; unit: Unit; currency?: string; caption: string }) {
  const [hover, setHover] = useState<number | null>(null);
  const total = parts.reduce((a, p) => a + Math.max(0, p.value), 0);
  const colored = parts.map((p, i) => ({ ...p, color: SERIES[i] ?? SERIES[SERIES.length - 1] }));
  if (total <= 0) return <p className="py-4 text-sm text-slate-500">Nothing to split yet.</p>;
  const h = hover == null ? null : colored[hover];
  return (
    <figure className="m-0">
      <div className="relative">
        <div className="flex h-7 w-full gap-0.5 overflow-hidden" role="img" aria-label={`${caption}: ${colored.map(p => `${p.name} ${Math.round((p.value / total) * 100)}%`).join(', ')}`}>
          {colored.filter(p => p.value > 0).map(p => {
            const share = p.value / total;
            const i = colored.indexOf(p);
            return (
              <div
                key={p.key}
                tabIndex={0}
                onPointerEnter={() => setHover(i)}
                onPointerLeave={() => setHover(null)}
                onFocus={() => setHover(i)}
                onBlur={() => setHover(null)}
                className={cx('flex h-full min-w-0 items-center rounded-[4px] px-2 text-xs font-semibold text-white outline-none transition-opacity focus:ring-2 focus:ring-slate-400', hover != null && hover !== i && 'opacity-50')}
                style={{ width: `${share * 100}%`, background: p.color }}
              >
                {share >= 0.12 && <span className="truncate tabular-nums [text-shadow:0_1px_1px_rgb(0_0_0/0.25)]">{Math.round(share * 100)}%</span>}
              </div>
            );
          })}
        </div>
        {h && (
          <div className="pointer-events-none absolute left-0 top-9 z-10 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs shadow-lift">
            <p className="font-semibold tabular-nums text-slate-900">{formatValue(h.value, unit, currency)} · {Math.round((h.value / total) * 100)}%</p>
            <p className="text-slate-500">{h.name}{h.note ? ` · ${h.note}` : ''}</p>
          </div>
        )}
      </div>
      <div className="mt-3"><Legend series={colored.map(p => ({ name: p.name, color: p.color }))} /></div>
    </figure>
  );
}

/** A tiny trend line: the earlier points in a quiet grey, the latest in the accent. */
export function Sparkline({ values, width = 120, height = 32, label }: { values: number[]; width?: number; height?: number; label: string }) {
  if (values.length < 2) return null;
  const max = Math.max(...values, 1);
  const min = Math.min(...values, 0);
  const x = (i: number) => 2 + (i / (values.length - 1)) * (width - 6);
  const y = (v: number) => height - 3 - ((v - min) / (max - min || 1)) * (height - 6);
  const d = values.map((v, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join('');
  const n = values.length - 1;
  return (
    <svg width={width} height={height} role="img" aria-label={label} className="overflow-visible">
      <path d={d} fill="none" stroke="#cbd5e1" strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
      <path d={`M${x(n - 1)},${y(values[n - 1])}L${x(n)},${y(values[n])}`} fill="none" stroke="#e11d48" strokeWidth={2} strokeLinecap="round" />
      <circle cx={x(n)} cy={y(values[n])} r={4} fill="#e11d48" stroke="#fff" strokeWidth={2} />
    </svg>
  );
}
