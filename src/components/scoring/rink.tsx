'use client';
// The rink for shot locations: the half of the ice a team attacks, to tap where a shot came from
// (or to move a marker with the arrow keys and press Enter), and a small map of both ends with a
// period's spots. Drawn in feet; the spot coordinates and the words for them are in spots.ts.
import { type KeyboardEvent, type MouseEvent, type ReactNode, useId, useRef, useState } from 'react';
import { cx } from '@/lib/cx';
import { feetSpot, HALF_FT, RINK_FT, SPOT_LABEL, spotFeet, spotWords } from '@/lib/scoring/spots';
import type { ShotSpot, SpotKind } from '@/lib/scoring/types';
import { luminance } from './parts';

const ICE = '#f8fafc';
const RED = '#dc2626';
const BLUE = '#2563eb';
const W = HALF_FT.width;
const MID = W / 2;
const R = RINK_FT;

/** An id that works in url(#…) references. */
function useSafeId(): string {
  return `rk${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
}

/** A team colour that shows on the white ice. */
export function colorOnIce(primary: string, secondary: string): string {
  const ok = (c: string) => /^#[0-9a-f]{6}$/i.test(c) && luminance(c) < 0.45;
  if (ok(primary)) return primary;
  if (ok(secondary)) return secondary;
  return '#0f172a';
}

/** The lines of the half rink, net on the right (0 to 100 ft along, 0 to 85 ft across). */
function HalfLines({ clip }: { clip: string }) {
  const c = R.cornerR;
  const outline = `M0,0 H${100 - c} A${c},${c} 0 0 1 100,${c} V${W - c} A${c},${c} 0 0 1 ${100 - c},${W} H0 Z`;
  return (
    <>
      <defs><clipPath id={clip}><path d={outline} /></clipPath></defs>
      <path d={outline} fill={ICE} />
      <g clipPath={`url(#${clip})`} fill="none">
        <rect x={-0.5} y={0} width={1} height={W} fill={RED} />
        <circle cx={0} cy={MID} r={15} stroke={BLUE} strokeWidth={0.35} />
        <rect x={R.blueLine - 0.5} y={0} width={1} height={W} fill={BLUE} />
        <line x1={R.goalLine} y1={0} x2={R.goalLine} y2={W} stroke={RED} strokeWidth={0.25} />
        {[-1, 1].map(s => (
          <g key={s}>
            <circle cx={R.circleX} cy={MID + s * R.circleY} r={R.circleR} stroke={RED} strokeWidth={0.25} />
            <circle cx={R.circleX} cy={MID + s * R.circleY} r={1} fill={RED} />
            <circle cx={20} cy={MID + s * R.circleY} r={1} fill={RED} />
          </g>
        ))}
        <path d={`M${R.goalLine},${MID - R.creaseR} A${R.creaseR},${R.creaseR} 0 0 0 ${R.goalLine},${MID + R.creaseR} Z`} fill="#bfdbfe" stroke={RED} strokeWidth={0.2} />
        <rect x={R.goalLine} y={MID - R.netHalfWidth} width={R.netDepth} height={R.netHalfWidth * 2} fill="#e2e8f0" stroke="#475569" strokeWidth={0.3} />
      </g>
      <path d={outline} fill="none" stroke="#94a3b8" strokeWidth={0.6} />
    </>
  );
}

/** One spot's marker: on goal filled, a goal ringed, a miss hollow, a block a cross. */
export function SpotMark({ x, y, kind, color, size = 1, title }: { x: number; y: number; kind: SpotKind; color: string; size?: number; title?: string }) {
  const r = 1.5 * size;
  const t = title ? <title>{title}</title> : null;
  if (kind === 'block') {
    return (
      <g stroke={color} strokeWidth={0.7 * size} strokeLinecap="round">
        {t}
        <line x1={x - r} y1={y - r} x2={x + r} y2={y + r} />
        <line x1={x - r} y1={y + r} x2={x + r} y2={y - r} />
      </g>
    );
  }
  if (kind === 'miss') return <circle cx={x} cy={y} r={r} fill={ICE} stroke={color} strokeWidth={0.6 * size}>{t}</circle>;
  if (kind === 'goal') {
    return (
      <g>
        {t}
        <circle cx={x} cy={y} r={r * 1.7} fill="none" stroke={color} strokeWidth={0.55 * size} />
        <circle cx={x} cy={y} r={r * 1.05} fill={color} />
      </g>
    );
  }
  return <circle cx={x} cy={y} r={r} fill={color}>{t}</circle>;
}

/** What the markers mean (shape, not colour alone). */
export function SpotLegend({ className, kinds = ['shot', 'goal', 'miss', 'block'] }: { className?: string; kinds?: SpotKind[] }) {
  return (
    <ul className={cx('flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-300', className)} aria-label="What the marks mean">
      {kinds.map(k => (
        <li key={k} className="inline-flex items-center gap-1.5">
          <svg viewBox="-3 -3 6 6" className="size-4" aria-hidden><rect x={-3} y={-3} width={6} height={6} rx={1} fill={ICE} /><SpotMark x={0} y={0} kind={k} color="#0f172a" size={0.9} /></svg>
          {SPOT_LABEL[k]}
        </li>
      ))}
    </ul>
  );
}

/**
 * The half of the ice a team attacks, net on the right: tap where the shot came from. With the
 * keyboard: the arrow keys move the marker (Shift: further), Enter or Space places it.
 */
export function HalfRink({ value, onPick, color, kind = 'shot', spots = [], label, className }: {
  value: { x: number; y: number } | null;
  onPick: (p: { x: number; y: number }) => void;
  color: string;
  kind?: SpotKind;
  /** spots already saved for this team, shown faintly */
  spots?: ShotSpot[];
  label: string;
  className?: string;
}) {
  const ref = useRef<SVGSVGElement>(null);
  const clip = useSafeId();
  const hint = useSafeId();
  // the keyboard's marker, in feet (starts in the slot)
  const [cursor, setCursor] = useState<{ x: number; y: number } | null>(null);
  const placed = value ? spotFeet(value) : null;

  const pick = (e: MouseEvent<SVGSVGElement>) => {
    const svg = ref.current;
    const m = svg?.getScreenCTM();
    if (!svg || !m) return;
    const p = new DOMPoint(e.clientX, e.clientY).matrixTransform(m.inverse());
    if (p.x < 0 || p.x > HALF_FT.length || p.y < 0 || p.y > W) return;
    setCursor(null);
    onPick(feetSpot(p.x, p.y));
  };
  const key = (e: KeyboardEvent<SVGSVGElement>) => {
    const step = e.shiftKey ? 8 : 2;
    const at = cursor ?? placed ?? { x: 78, y: MID };
    const move: Record<string, [number, number]> = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
    if (move[e.key]) {
      e.preventDefault();
      const [dx, dy] = move[e.key];
      setCursor({ x: Math.max(0, Math.min(HALF_FT.length, at.x + dx)), y: Math.max(0, Math.min(W, at.y + dy)) });
    } else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      onPick(feetSpot(at.x, at.y));
      setCursor(null);
    }
  };
  const now = cursor ? feetSpot(cursor.x, cursor.y) : value;
  return (
    <div className={cx('relative', className)}>
      <svg ref={ref} viewBox={`-1 -1 ${HALF_FT.length + 2} ${W + 2}`} role="group" aria-label={label} aria-describedby={hint} tabIndex={0}
        onClick={pick} onKeyDown={key} onBlur={() => setCursor(null)}
        className="block w-full cursor-crosshair touch-manipulation select-none rounded-xl focus:outline-none focus-visible:ring-4 focus-visible:ring-sky-400">
        <HalfLines clip={clip} />
        {spots.map(s => {
          const f = spotFeet(s);
          return <g key={s.id} opacity={0.4}><SpotMark x={f.x} y={f.y} kind={s.kind} color={color} size={0.85} /></g>;
        })}
        {placed && <SpotMark x={placed.x} y={placed.y} kind={kind} color={color} size={1.35} />}
        {cursor && (
          <g stroke="#0ea5e9" strokeWidth={0.4} fill="none" strokeDasharray="1 0.8">
            <circle cx={cursor.x} cy={cursor.y} r={2.6} />
            <line x1={cursor.x - 4.5} y1={cursor.y} x2={cursor.x + 4.5} y2={cursor.y} />
            <line x1={cursor.x} y1={cursor.y - 4.5} x2={cursor.x} y2={cursor.y + 4.5} />
          </g>
        )}
      </svg>
      <p id={hint} className="sr-only">Tap the ice, or use the arrow keys and press Enter. The net is on the right.</p>
      <p className="mt-1 min-h-5 text-sm text-slate-300" aria-live="polite">{now ? spotWords(now) : 'Tap where the shot was taken from.'}</p>
    </div>
  );
}

/**
 * Both ends with a period's spots: the visitors shoot at the left net, the home team at the right
 * (each team's spots are drawn on the half it attacks).
 */
export function SpotMap({ spots, awayTeamId, colors, label, highlight, className, children }: {
  spots: ShotSpot[];
  awayTeamId: number;
  colors: Record<number, string>;
  label: string;
  highlight?: number | null;
  className?: string;
  children?: ReactNode;
}) {
  const clip = useSafeId();
  return (
    <figure className={className}>
      <svg viewBox={`-1 -1 ${HALF_FT.length * 2 + 2} ${W + 2}`} role="img" aria-label={label} className="block w-full">
        <g transform={`translate(${HALF_FT.length},0)`}><HalfLines clip={`${clip}r`} /></g>
        <g transform={`translate(${HALF_FT.length},0) scale(-1,1)`}><HalfLines clip={`${clip}l`} /></g>
        {spots.map(s => {
          const f = spotFeet(s);
          // the home team attacks the right net; the visitors the left one (seen from the other end)
          const x = s.teamId === awayTeamId ? HALF_FT.length - f.x : HALF_FT.length + f.x;
          const y = s.teamId === awayTeamId ? W - f.y : f.y;
          return (
            <g key={s.id} opacity={highlight == null || highlight === s.id ? 1 : 0.35}>
              <SpotMark x={x} y={y} kind={s.kind} color={colors[s.teamId] ?? '#0f172a'} size={highlight === s.id ? 1.4 : 1} title={`${SPOT_LABEL[s.kind]}: ${spotWords(s)}`} />
            </g>
          );
        })}
      </svg>
      {children}
    </figure>
  );
}
