'use client';
// What an import would do, shown under its form after "Preview": each row and what happens to
// it, and the button that does it.
import { Upload } from 'lucide-react';
import { Badge, type Tone } from '@/components/ui/Badge';
import { SubmitButton } from '@/components/ui/SubmitButton';
import { ROSTER_STATUS_LABEL } from '@/lib/hockey/format';
import type { HomeDatesImportData, ScheduleImportData } from '@/lib/office/import-data';
import type { ImportPreviewData } from '@/lib/office/rosters';
import { useFormValues } from './ActionForm';

const KIND: Record<string, { label: string; tone: Tone }> = {
  new: { label: 'New player', tone: 'green' },
  add: { label: 'Add to roster', tone: 'blue' },
  update: { label: 'Update', tone: 'purple' },
  same: { label: 'No change', tone: 'neutral' },
  skip: { label: 'Skipped', tone: 'amber' },
};

export function RosterImportPreview() {
  const s = useFormValues();
  const d = s.data as ImportPreviewData | undefined;
  if (!d?.preview) return null;
  const doing = d.counts.new + d.counts.add + d.counts.update;
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-2 text-sm">
        {Object.entries(KIND).map(([k, v]) => (d.counts[k] ? <Badge key={k} tone={v.tone}>{d.counts[k]} · {v.label}</Badge> : null))}
      </div>
      {d.ignored.length > 0 && <p className="text-xs text-slate-500">Columns not used: {d.ignored.join(', ')}.</p>}
      <div className="max-h-[28rem] overflow-auto rounded-xl border border-slate-200">
        <table className="data-table">
          <thead className="sticky top-0">
            <tr><th className="num">Row</th><th>Player</th><th>#</th><th>Pos</th><th>Status</th><th>What happens</th></tr>
          </thead>
          <tbody>
            {d.preview.map(r => (
              <tr key={r.line} className={r.kind === 'skip' ? 'bg-amber-50/40' : undefined}>
                <td className="num text-slate-400">{r.line}</td>
                <td className="font-medium">{r.name}</td>
                <td>{r.number ?? ''}</td>
                <td>{r.position ?? ''}</td>
                <td>{r.status ? ROSTER_STATUS_LABEL[r.status] : ''}</td>
                <td className="!whitespace-normal">
                  <Badge tone={KIND[r.kind]?.tone}>{KIND[r.kind]?.label ?? r.kind}</Badge>
                  {r.changes.length > 0 && <span className="ml-2 text-xs text-slate-600">{r.changes.join(' · ')}</span>}
                  {r.notes.map(n => <span key={n} className="mt-1 block text-xs text-amber-800">{n}</span>)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {doing > 0 ? (
        <SubmitButton name="intent" value="commit" icon={<Upload className="size-4" />} pendingText="Importing…">
          Import {doing} player{doing === 1 ? '' : 's'}
        </SubmitButton>
      ) : (
        <p className="text-sm text-slate-500">Nothing to import: fix the skipped rows and preview again.</p>
      )}
    </div>
  );
}

export function ScheduleImportPreview({ commitLabel = 'Create' }: { commitLabel?: string }) {
  const s = useFormValues();
  const d = s.data as ScheduleImportData | undefined;
  if (!d?.rows) return null;
  const bad = d.rows.length - d.ok;
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-2 text-sm">
        <Badge tone="green">{d.ok} ready</Badge>
        {bad > 0 && <Badge tone="amber">{bad} skipped</Badge>}
      </div>
      <div className="max-h-[28rem] overflow-auto rounded-xl border border-slate-200">
        <table className="data-table">
          <thead className="sticky top-0">
            <tr><th className="num">Row</th><th>Date</th><th>Time</th><th>Visitor</th><th>Home</th><th>Venue</th><th>Notes</th></tr>
          </thead>
          <tbody>
            {d.rows.map(r => (
              <tr key={r.line} className={!r.ok ? 'bg-amber-50/40' : undefined}>
                <td className="num text-slate-400">{r.line}</td>
                <td>{r.date ?? '–'}</td>
                <td>{r.time ?? 'TBA'}</td>
                <td>{r.away}</td>
                <td>{r.home}</td>
                <td className="max-w-48 truncate">{r.venue}</td>
                <td className="!whitespace-normal text-xs">
                  {r.type !== 'regular' && <Badge tone="purple">{r.type}</Badge>}
                  {r.number && <span className="ml-1 text-slate-500">#{r.number}</span>}
                  {r.problems.map(p => <span key={p} className="block font-medium text-red-700">{p}</span>)}
                  {r.warnings.map(w => <span key={w} className="block text-amber-800">{w}</span>)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {d.ok > 0 ? (
        <SubmitButton name="intent" value="commit" icon={<Upload className="size-4" />} pendingText="Creating…">
          {commitLabel} {d.ok} game{d.ok === 1 ? '' : 's'}
        </SubmitButton>
      ) : (
        <p className="text-sm text-slate-500">No row can be imported yet: fix the file and preview again.</p>
      )}
    </div>
  );
}

export function HomeDatesImportPreview() {
  const s = useFormValues();
  const d = s.data as HomeDatesImportData | undefined;
  if (!d?.rows) return null;
  const bad = d.rows.length - d.ok;
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-2 text-sm">
        <Badge tone="green">{d.ok} ready</Badge>
        {bad > 0 && <Badge tone="amber">{bad} skipped</Badge>}
      </div>
      <div className="max-h-[24rem] overflow-auto rounded-xl border border-slate-200">
        <table className="data-table">
          <thead className="sticky top-0">
            <tr><th className="num">Row</th><th>Team</th><th>Date</th><th>Time</th><th>Venue</th><th>Opponent</th><th>Notes</th></tr>
          </thead>
          <tbody>
            {d.rows.map(r => (
              <tr key={r.line} className={r.problems.length ? 'bg-amber-50/40' : undefined}>
                <td className="num text-slate-400">{r.line}</td>
                <td className="font-medium">{r.team || '–'}</td>
                <td>{r.date ?? '–'}</td>
                <td>{r.time ?? 'TBA'}</td>
                <td className="max-w-40 truncate">{r.venue ?? ''}</td>
                <td>{r.opponent ?? ''}</td>
                <td className="!whitespace-normal text-xs">
                  {r.notes && <span className="block text-slate-600">{r.notes}</span>}
                  {r.problems.map(p => <span key={p} className="block font-medium text-red-700">{p}</span>)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {d.ok > 0 ? (
        <SubmitButton name="intent" value="commit" icon={<Upload className="size-4" />} pendingText="Saving…">
          Save {d.ok} home date{d.ok === 1 ? '' : 's'}
        </SubmitButton>
      ) : (
        <p className="text-sm text-slate-500">No row can be imported yet: fix the file and preview again.</p>
      )}
    </div>
  );
}
