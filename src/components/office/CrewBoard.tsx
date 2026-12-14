'use client';
// The crews board's live checks (inside the board's <ActionForm>): as the office picks officials,
// each game says who is away that day and who is on another game that day (in red when the games
// are less than three hours apart), before anything is saved. The picks survive the action sending
// the form back to confirm.
import { createContext, useContext, useMemo, useState, type ReactNode } from 'react';
import { AlertTriangle } from 'lucide-react';
import { cx } from '@/lib/cx';
import { formatDay, formatTime } from '@/lib/dates';
import { sameDayGames, tooClose, type CrewGame } from '@/lib/office/crews';
import { useFormValues } from './ActionForm';

export interface BoardInfo {
  /** the games on the board: "SUD at BAR" */
  games: Record<number, CrewGame & { label: string }>;
  names: Record<number, string>;
  /** by official: the days they can't work, among the board's dates */
  away: Record<number, { startsOn: string; endsOn: string; note: string | null }[]>;
}

interface Warning {
  text: string;
  tone: 'amber' | 'red';
}

interface Board {
  picks: Record<string, string>;
  set: (name: string, value: string) => void;
  warnings: Map<number, Warning[]>;
  /** by select name: the worst problem of the official picked there */
  issue: Map<string, 'away' | 'clash' | 'day'>;
}

const Ctx = createContext<Board | null>(null);

const NAME = /^crew_(\d+)_[a-z]+_\d+$/;
const crewValues = (values: Record<string, string> | undefined) =>
  values ? Object.fromEntries(Object.entries(values).filter(([k]) => NAME.test(k))) : null;

export function CrewPicks({ info, initial, children }: { info: BoardInfo; initial: Record<string, string>; children: ReactNode }) {
  const state = useFormValues();
  const [picks, setPicks] = useState<Record<string, string>>(() => ({ ...initial, ...(crewValues(state.values) ?? {}) }));
  const [seen, setSeen] = useState(state);
  if (seen !== state) {
    // the action sent the form back: show what was picked, not what is saved
    setSeen(state);
    const sent = crewValues(state.values);
    if (sent) setPicks({ ...initial, ...sent });
  }

  const { warnings, issue } = useMemo(() => {
    const games = new Map<number, CrewGame>(Object.entries(info.games).map(([id, g]) => [Number(id), g]));
    const list = Object.entries(picks).flatMap(([name, v]) => {
      const m = NAME.exec(name);
      const officialId = Number(v);
      return m && officialId > 0 ? [{ name, gameId: Number(m[1]), officialId }] : [];
    });
    const byOfficial = new Map<number, { gameId: number; officialId: number }[]>();
    for (const a of list) byOfficial.set(a.officialId, [...(byOfficial.get(a.officialId) ?? []), a]);
    const warnings = new Map<number, Warning[]>();
    const issue = new Map<string, 'away' | 'clash' | 'day'>();
    for (const a of list) {
      const g = info.games[a.gameId];
      if (!g) continue;
      const who = info.names[a.officialId] ?? 'An official';
      const out = warnings.get(a.gameId) ?? [];
      const away = (info.away[a.officialId] ?? []).find(b => b.startsOn <= g.date && g.date <= b.endsOn);
      if (away) {
        out.push({ tone: 'amber', text: `${who} is away on ${formatDay(g.date, 'short')}${away.note ? `: ${away.note}` : ''}.` });
        issue.set(a.name, 'away');
      }
      for (const other of sameDayGames(a.officialId, g, games, byOfficial.get(a.officialId) ?? [])) {
        const close = tooClose(g, other);
        const label = `${info.games[other.id]?.label ?? 'another game'}, ${formatTime(other.time)}`;
        out.push(close
          ? { tone: 'red', text: `${who} also works ${label}: less than three hours apart.` }
          : { tone: 'amber', text: `${who} is also on ${label} that day.` });
        if (close) issue.set(a.name, 'clash');
        else if (!issue.has(a.name)) issue.set(a.name, 'day');
      }
      if (out.length) warnings.set(a.gameId, out);
    }
    return { warnings, issue };
  }, [picks, info]);

  const board: Board = { picks, warnings, issue, set: (name, value) => setPicks(p => ({ ...p, [name]: value })) };
  return <Ctx.Provider value={board}>{children}</Ctx.Provider>;
}

/** One place on a crew: a select whose border shows a problem with the official picked. */
export function CrewSelect({ name, label, suggested, disabled, children }: {
  name: string; label: string; suggested?: boolean; disabled?: boolean; children: ReactNode;
}) {
  const b = useContext(Ctx);
  const problem = b?.issue.get(name);
  return (
    <label className="block">
      <span className="mb-0.5 block text-xs font-medium text-slate-500">{label}</span>
      <select
        name={name}
        value={b?.picks[name] ?? ''}
        onChange={e => b?.set(name, e.target.value)}
        disabled={disabled}
        className={cx(
          'block h-9 w-full rounded-lg border bg-white px-2 text-sm shadow-sm focus:border-brand focus:outline-none focus:ring-2 focus:ring-brand/20',
          problem === 'clash' ? 'border-red-400' : problem ? 'border-amber-400' : suggested ? 'border-amber-400 bg-amber-50' : 'border-slate-300',
          suggested && 'bg-amber-50',
        )}
      >
        {children}
      </select>
    </label>
  );
}

/** What to check on one game's crew, as picked. */
export function CrewWarnings({ gameId }: { gameId: number }) {
  const b = useContext(Ctx);
  const list = b?.warnings.get(gameId) ?? [];
  return (
    <div aria-live="polite">
      {list.length > 0 && (
        <ul className="mt-2 space-y-1">
          {list.map(w => (
            <li key={w.text} className={cx('flex items-start gap-1.5 text-xs font-medium', w.tone === 'red' ? 'text-red-700' : 'text-amber-800')}>
              <AlertTriangle className="mt-px size-3.5 shrink-0" aria-hidden /> {w.text}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
