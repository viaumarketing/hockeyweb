// "Season schedule for Spiideo" on a Spiideo camera's office page (league admins): the camera's
// games as a spreadsheet, one broadcast each, to copy into "Add multiple broadcasts" in Spiideo Play
// or to schedule the broadcasts one by one. The form only picks the days; the file comes from
// ./spiideo-schedule.csv under the camera's page.
import { Download } from 'lucide-react';
import { buttonClass } from '@/components/ui/Button';
import { Card, CardBody, CardHeader } from '@/components/ui/Card';
import { Field, Input } from '@/components/ui/Field';
import { Notice } from '@/components/ui/Notice';
import { addDays, formatDay } from '@/lib/dates';
import { GO_LIVE_MINUTES, MAX_RANGE_DAYS, SCHEDULE_COLUMNS } from '@/lib/video/spiideo';

export function SpiideoSchedule({ href, range, toSeasonEnd, upcoming, untimed, venue, connected, today }: {
  /** the file's address */
  href: string;
  /** the days it covers unless others are chosen: today to the end of the season (or six months on) */
  range: { from: string; to: string };
  /** whether that range runs to the end of the season */
  toSeasonEnd: boolean;
  /** broadcasts in that range, and how many of their games have no start time yet */
  upcoming: number;
  untimed: number;
  venue: string | null;
  connected: boolean;
  today: string;
}) {
  const where = venue ? `at ${venue}` : 'set to this camera';
  return (
    <Card>
      <CardHeader title="Season schedule for Spiideo" subtitle="This camera’s games, one broadcast each, ready for Spiideo Play." />
      <CardBody className="space-y-4 text-sm text-slate-700">
        <p>
          With Play PRO, <strong>Add multiple broadcasts</strong> on the Broadcasts tab takes a spreadsheet you download from your Spiideo account:
          copy these columns into it. Or use the file to schedule the broadcasts one by one.
        </p>
        <form method="get" action={href} className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] sm:items-end">
          <Field label="From" htmlFor="spiideo-from">
            <Input id="spiideo-from" name="from" type="date" required defaultValue={range.from} min={today} />
          </Field>
          <Field label="To" htmlFor="spiideo-to">
            <Input id="spiideo-to" name="to" type="date" required defaultValue={range.to} min={today} max={addDays(today, MAX_RANGE_DAYS)} />
          </Field>
          <button type="submit" className={buttonClass('primary', 'md')}>
            <Download className="size-4" aria-hidden /> Download schedule
          </button>
        </form>
        <p className="text-slate-600">
          {upcoming
            ? `${upcoming} ${upcoming === 1 ? 'game' : 'games'} ${where} from ${formatDay(range.from, 'medium')} to ${formatDay(range.to, 'medium')}${toSeasonEnd ? ', the rest of the season' : ''}.`
            : `No games ${where} from ${formatDay(range.from, 'medium')} to ${formatDay(range.to, 'medium')}.`}
          {' '}Cancelled and postponed games are left out; each broadcast goes live {GO_LIVE_MINUTES} minutes before the start.
          {untimed > 0 && ` ${untimed} ${untimed === 1 ? 'game has' : 'games have'} no start time yet: set it on the game first, or its time stays empty in the file.`}
        </p>
        {!connected && (
          <Notice tone="warning">The camera isn’t connected to the video service yet, so the server address and stream key columns are empty.</Notice>
        )}
        <details className="rounded-lg ring-1 ring-inset ring-slate-200">
          <summary className="cursor-pointer rounded-lg px-4 py-3 font-semibold text-slate-900 hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-brand">
            What’s in the file
          </summary>
          <div className="space-y-2 border-t border-slate-200 px-4 py-4">
            <p>One line per game, with these columns: {SCHEDULE_COLUMNS.join(', ')}.</p>
            <p>Dates are written year-month-day (2027-01-23) and times on the 24-hour clock (19:30), in the league’s time zone.</p>
            <p>The sheet’s lists of teams and venues come from your Spiideo account: where a name differs from the one here, pick it from the sheet’s list. Copy each column into the sheet’s matching one; if one has no match, your Spiideo account manager can help.</p>
          </div>
        </details>
        <p className="text-xs text-slate-500">The file holds the stream key: share it only with whoever schedules your broadcasts.</p>
      </CardBody>
    </Card>
  );
}
