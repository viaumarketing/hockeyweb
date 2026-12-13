'use client';
// Players' shots on goal and time on ice: typed in after the game (or kept shot by shot when this
// device asks for the shooter), or pasted from a timekeeping sheet. They show on the box score and
// in the players' stats.
import { ClipboardPaste, Crosshair } from 'lucide-react';
import { useEffect, useState } from 'react';
import { cx } from '@/lib/cx';
import { parseToi, parseToiPaste } from '@/lib/scoring/checks';
import { shotsFor } from '@/lib/scoring/format';
import { mmss } from '@/lib/scoring/time';
import { useConsoleApi } from './context';
import { Btn, inputCls, PlayerGrid, Sheet, TeamChip } from './parts';

const cell = cx(inputCls, 'h-11 px-2 text-center tabular-nums');

function StatInput({ value, onSave, kind, label, disabled }: { value: number | null; onSave: (v: number | null) => void; kind: 'shots' | 'toi'; label: string; disabled: boolean }) {
  const shown = value == null ? '' : kind === 'toi' ? mmss(value) : String(value);
  const [text, setText] = useState(shown);
  const [bad, setBad] = useState(false);
  useEffect(() => setText(shown), [shown]);
  const commit = () => {
    const t = text.trim();
    const v = !t ? null : kind === 'toi' ? parseToi(t) : /^\d{1,2}$/.test(t) ? Number(t) : null;
    if (t && v == null) return setBad(true);
    setBad(false);
    if (v !== value) onSave(v);
  };
  return (
    <input aria-label={label} className={cx(cell, kind === 'toi' ? 'w-24' : 'w-16', bad && 'ring-2 ring-red-400')} value={text} disabled={disabled}
      inputMode={kind === 'toi' ? 'text' : 'numeric'} placeholder={kind === 'toi' ? 'mm:ss' : '–'} autoComplete="off"
      onChange={e => setText(e.target.value)} onBlur={commit} onKeyDown={e => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }} />
  );
}

function TeamStats({ teamId }: { teamId: number }) {
  const api = useConsoleApi();
  const { sheet } = api;
  const t = api.team(teamId);
  const players = api.dressed(teamId);
  const [paste, setPaste] = useState<string | null>(null);
  const stat = (pid: number) => sheet.pstats.find(r => r.playerId === pid);
  const credited = sheet.pstats.filter(r => r.teamId === teamId).reduce((n, r) => n + (r.shots ?? 0), 0);
  const total = shotsFor(sheet, teamId);
  const ro = api.readOnly || sheet.game.status === 'final';
  const save = (playerId: number, patch: { shots?: number | null; toiSeconds?: number | null }) => api.run({ type: 'player.stats', playerId, ...patch }, 'Player stats', { quiet: true });
  const fill = () => {
    const { rows, skipped } = parseToiPaste(paste ?? '', players.map(p => ({ playerId: p.playerId, number: p.number || null })));
    let n = 0;
    for (const r of rows) if (save(r.playerId, { toiSeconds: r.seconds })) n++;
    api.store.toast(`Time on ice filled in for ${n} ${n === 1 ? 'player' : 'players'}${skipped.length ? `; ${skipped.length} ${skipped.length === 1 ? 'line' : 'lines'} not understood: ${skipped.slice(0, 3).join(' · ')}` : ''}.`, skipped.length ? 'error' : 'success');
    if (!skipped.length) setPaste(null);
  };
  return (
    <section className="rounded-2xl bg-white/[0.04] p-4 ring-1 ring-inset ring-white/10">
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <TeamChip team={t} />
        <h3 className="font-display text-xl font-bold uppercase">{t.city} {t.name}</h3>
        <span className={cx('ml-auto text-sm', credited > total ? 'text-amber-200' : 'text-slate-400')}>{credited} of {total} shots credited to players</span>
      </div>
      {players.length ? (
        <table className="w-full text-sm">
          <thead>
            <tr className="text-left text-slate-400">
              <th className="w-12 py-1 font-semibold">#</th><th className="py-1 font-semibold">Player</th>
              <th className="w-16 py-1 text-center font-semibold">SOG</th><th className="w-24 py-1 text-center font-semibold">TOI</th>
            </tr>
          </thead>
          <tbody>
            {players.map(p => {
              const r = stat(p.playerId);
              return (
                <tr key={p.playerId} className="border-t border-white/5">
                  <td className="score py-1 text-lg">{p.number || '–'}</td>
                  <td className="truncate py-1">{p.name}{p.position === 'G' ? <span className="text-slate-400"> · G</span> : null}</td>
                  <td className="py-1 text-center"><StatInput kind="shots" label={`Shots for ${p.name}`} value={r?.shots ?? null} disabled={ro} onSave={v => save(p.playerId, { shots: v })} /></td>
                  <td className="py-1 text-center"><StatInput kind="toi" label={`Time on ice for ${p.name}`} value={r?.toiSeconds ?? null} disabled={ro} onSave={v => save(p.playerId, { toiSeconds: v })} /></td>
                </tr>
              );
            })}
          </tbody>
        </table>
      ) : <p className="rounded-xl bg-white/5 px-4 py-6 text-center text-slate-400">No players dressed for this team yet.</p>}
      {!ro && players.length > 0 && (
        paste == null ? (
          <Btn className="mt-3 h-11" onClick={() => setPaste('')}><ClipboardPaste className="size-4" /> Paste time on ice</Btn>
        ) : (
          <div className="mt-3 space-y-2">
            <label className="block text-sm text-slate-300" htmlFor={`toi-${teamId}`}>One player per line: the number, then the time (12 18:32).</label>
            <textarea id={`toi-${teamId}`} className={cx(inputCls, 'h-32 py-2 font-mono text-sm')} value={paste} onChange={e => setPaste(e.target.value)} />
            <div className="flex gap-2">
              <Btn t="primary" className="h-11" onClick={fill} disabled={!paste.trim()}>Fill in the times</Btn>
              <Btn className="h-11" onClick={() => setPaste(null)}>Cancel</Btn>
            </div>
          </div>
        )
      )}
    </section>
  );
}

/** The Players tab: shots and time on ice for each player, and whether this device asks for the shooter. */
export function PlayerStats({ shooters, onShooters }: { shooters: boolean; onShooters: (v: boolean) => void }) {
  const api = useConsoleApi();
  const g = api.sheet.game;
  return (
    <div className="space-y-4">
      <label className="flex items-start gap-3 rounded-2xl bg-white/[0.04] p-4 ring-1 ring-inset ring-white/10">
        <input type="checkbox" className="mt-1 size-5 accent-sky-400" checked={shooters} onChange={e => onShooters(e.target.checked)} />
        <span>
          <span className="flex items-center gap-2 font-semibold"><Crosshair className="size-4" /> Ask for the shooter on each shot</span>
          <span className="block text-sm text-slate-400">On this device: tapping +1 asks who shot, and a goal counts as the scorer’s shot. Leave it off to count team shots only and type players’ shots here after the game.</span>
        </span>
      </label>
      <div className="grid gap-4 xl:grid-cols-2">
        <TeamStats teamId={g.awayTeamId} />
        <TeamStats teamId={g.homeTeamId} />
      </div>
    </div>
  );
}

/** Who took the shot (+1), or whose shot to take back (−1). */
export function ShooterPicker({ teamId, delta, onClose }: { teamId: number; delta: 1 | -1; onClose: () => void }) {
  const api = useConsoleApi();
  const t = api.team(teamId);
  const g = api.sheet.game;
  const period = Math.max(1, g.period || 1);
  const skaters = api.dressed(teamId, { skatersOnly: true });
  const players = delta > 0 ? skaters : skaters.filter(p => (api.sheet.pstats.find(r => r.playerId === p.playerId)?.shots ?? 0) > 0);
  const shot = (playerId: number | null) => {
    const who = playerId ? ` ${api.names.short(playerId)}` : '';
    if (api.run({ type: 'shots.adjust', teamId, period, delta, playerId }, `${t.abbr} shot ${delta > 0 ? '+1' : '−1'}${who}`, { quiet: true })) onClose();
  };
  return (
    <Sheet accent={api.color(teamId)} onClose={onClose}
      title={<span className="flex items-center gap-3"><TeamChip team={t} /> {delta > 0 ? 'Who shot?' : 'Whose shot was it?'}</span>}
      footer={(
        <>
          <Btn className="mr-auto h-12" onClick={() => shot(null)}>{delta > 0 ? 'Not sure: count a team shot' : 'Take back a team shot'}</Btn>
          <Btn className="h-12" onClick={onClose}>Cancel</Btn>
        </>
      )}>
      {players.length || delta > 0 ? <PlayerGrid players={players} onPick={pid => shot(pid)} keys /> : <p className="rounded-xl bg-white/5 px-4 py-6 text-center text-slate-400">No player has a shot yet.</p>}
      <p className="mt-3 text-sm text-slate-400">Tap the player, or type their number.</p>
    </Sheet>
  );
}
