'use client';
// Build a widget for another website: pick it and its options, see it live, copy the code to paste.
import { useId, useState } from 'react';
import { CopyButton } from '@/components/people/CopyButton';
import { Checkbox, Field, Input, Select } from '@/components/ui/Field';
import { cx } from '@/lib/cx';
import { embedPath, iframeSnippet, LEADER_CATS, WIDGETS, type LeaderCat, type Widget } from '@/lib/site/embed';

export function WidgetBuilder({ origin, league, leagueName, teams, divisions }: {
  /** where the widgets are served: the platform's address */
  origin: string;
  league: string;
  leagueName: string;
  teams: { slug: string; name: string }[];
  divisions: { id: number; name: string }[];
}) {
  const id = useId();
  const [widget, setWidget] = useState<Widget>('scoreboard');
  const [team, setTeam] = useState('');
  const [header, setHeader] = useState<boolean | null>(null);
  const [view, setView] = useState('');
  const [division, setDivision] = useState('');
  const [compact, setCompact] = useState(false);
  const [show, setShow] = useState('');
  const [limit, setLimit] = useState('');
  const [cats, setCats] = useState<LeaderCat[]>(['points', 'goals', 'gaa']);
  const w = WIDGETS.find(x => x.key === widget)!;
  const headerOn = header ?? (widget === 'scoreboard' || widget === 'standings');
  const options: Record<string, string | number | boolean | null> = {
    team: team || null,
    // only when it differs from the widget's own default
    header: header == null ? null : header === (widget === 'scoreboard' || widget === 'standings') ? null : header ? '1' : '0',
    ...(widget === 'standings' ? { view: division ? null : view || null, division: division || null, compact } : {}),
    ...(widget === 'schedule' ? { show: show || null, limit: limit || null } : {}),
    ...(widget === 'leaders' ? { cats: cats.join(',') === 'points,goals,gaa' ? null : cats.join(','), limit: limit || null } : {}),
    ...(widget === 'news' ? { limit: limit || null } : {}),
  };
  const src = `${origin}${embedPath(league, widget, options)}`;
  const height = widget === 'standings' && compact ? 420 : w.height;
  const code = iframeSnippet(src, `${leagueName} ${w.label.toLowerCase()}`, height);
  const limits: Record<string, [number, number]> = { schedule: [8, 30], leaders: [5, 10], news: [4, 12] };

  return (
    <div className="grid gap-6 lg:grid-cols-[22rem_minmax(0,1fr)]">
      <div className="space-y-5">
        <fieldset>
          <legend className="mb-2 text-sm font-medium text-slate-800">Widget</legend>
          <div className="grid grid-cols-2 gap-2">
            {WIDGETS.map(x => (
              <button
                key={x.key}
                type="button"
                aria-pressed={x.key === widget}
                onClick={() => { setWidget(x.key); setHeader(null); setLimit(''); }}
                className={cx('rounded-lg border px-3 py-2 text-left text-sm', x.key === widget ? 'border-brand bg-brand-soft font-semibold text-slate-900' : 'border-slate-200 text-slate-700 hover:border-slate-300')}
              >
                {x.label}
              </button>
            ))}
          </div>
          <p className="mt-2 text-sm text-slate-500">{w.about}</p>
        </fieldset>

        <Field label="Team" htmlFor={`${id}-team`} hint={widget === 'standings' ? 'Picked out in the table.' : 'Only this team’s games, players or stories.'}>
          <Select id={`${id}-team`} value={team} onChange={e => setTeam(e.target.value)}>
            <option value="">The whole league</option>
            {teams.map(t => <option key={t.slug} value={t.slug}>{t.name}</option>)}
          </Select>
        </Field>

        {widget === 'standings' && (
          <>
            {divisions.length > 1 && (
              <Field label="Teams shown" htmlFor={`${id}-div`}>
                <Select id={`${id}-div`} value={division || view} onChange={e => { const v = e.target.value; if (v === 'league' || v === '') { setView(v); setDivision(''); } else { setDivision(v); setView(''); } }}>
                  <option value="">Every division</option>
                  <option value="league">One table for the league</option>
                  {divisions.map(d => <option key={d.id} value={String(d.id)}>{d.name} only</option>)}
                </Select>
              </Field>
            )}
            <Checkbox label="Compact" hint="Games played and points only, for a narrow column." checked={compact} onChange={e => setCompact(e.target.checked)} />
          </>
        )}

        {widget === 'schedule' && (
          <Field label="Games" htmlFor={`${id}-show`}>
            <Select id={`${id}-show`} value={show} onChange={e => setShow(e.target.value)}>
              <option value="">Latest results and next games</option>
              <option value="upcoming">Next games only</option>
              <option value="results">Latest results only</option>
            </Select>
          </Field>
        )}

        {widget === 'leaders' && (
          <fieldset>
            <legend className="mb-2 text-sm font-medium text-slate-800">Categories</legend>
            <div className="grid grid-cols-2 gap-2">
              {(Object.keys(LEADER_CATS) as LeaderCat[]).map(c => (
                <Checkbox
                  key={c}
                  label={LEADER_CATS[c]}
                  checked={cats.includes(c)}
                  onChange={e => setCats(prev => {
                    const next = e.target.checked ? [...prev, c] : prev.filter(x => x !== c);
                    return next.length ? (Object.keys(LEADER_CATS) as LeaderCat[]).filter(x => next.includes(x)) : prev;
                  })}
                />
              ))}
            </div>
          </fieldset>
        )}

        {limits[widget] && (
          <Field label={widget === 'leaders' ? 'Players in each category' : widget === 'news' ? 'Stories' : 'Games'} htmlFor={`${id}-limit`} hint={`${limits[widget][0]} unless you choose, ${limits[widget][1]} at most.`}>
            <Input id={`${id}-limit`} type="number" min={1} max={limits[widget][1]} value={limit} placeholder={String(limits[widget][0])} onChange={e => setLimit(e.target.value.replace(/\D/g, '').slice(0, 2))} />
          </Field>
        )}

        <Checkbox label="Show the league’s name above" checked={headerOn} onChange={e => setHeader(e.target.checked)} />
      </div>

      <div className="min-w-0 space-y-4">
        <div>
          <div className="mb-1.5 flex items-center justify-between gap-2">
            <span className="text-sm font-medium text-slate-800">Code to paste in your page</span>
            <CopyButton text={code} label="Copy code" />
          </div>
          <pre className="overflow-x-auto whitespace-pre-wrap break-all rounded-lg bg-slate-900 p-3 text-xs leading-relaxed text-slate-100"><code>{code}</code></pre>
          <p className="mt-1.5 flex flex-wrap items-center gap-x-3 text-xs text-slate-500">
            <span className="min-w-0 truncate">Address: {src}</span>
            <CopyButton text={src} label="Copy address" />
          </p>
        </div>
        <div>
          <p className="mb-1.5 text-sm font-medium text-slate-800">Preview</p>
          <div className="overflow-hidden rounded-lg border border-slate-200 bg-slate-50 p-3">
            <iframe key={src} src={src} title={`Preview: ${w.label}`} width="100%" height={height} className="mx-auto block max-w-md rounded-md border-0 bg-white shadow-sm" loading="lazy" />
          </div>
        </div>
      </div>
    </div>
  );
}
