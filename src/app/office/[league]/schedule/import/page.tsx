import { CalendarDays, Download, Eye } from 'lucide-react';
import { ActionForm } from '@/components/office/ActionForm';
import { CsvFileInput, SeasonSelect } from '@/components/office/client';
import { SelectField, TextAreaField } from '@/components/office/fields';
import { ScheduleImportPreview } from '@/components/office/ImportPreview';
import { ScheduleTabs } from '@/components/office/ScheduleTabs';
import { ButtonLink } from '@/components/ui/Button';
import { Card, CardBody, CardHeader } from '@/components/ui/Card';
import { Empty } from '@/components/ui/Empty';
import { PageHeader } from '@/components/ui/PageHeader';
import { SubmitButton } from '@/components/ui/SubmitButton';
import { listSeasons } from '@/lib/leagues';
import { officeAdmin, officeSeason } from '@/lib/office/context';
import { importSchedule } from '../actions';

export const metadata = { title: 'Import a schedule' };

export default async function ScheduleImportPage({ params, searchParams }: PageProps<'/office/[league]/schedule/import'>) {
  const slug = (await params).league;
  const sp = await searchParams;
  const o = await officeAdmin(slug);
  const b = o.base;
  const [season, seasons] = await Promise.all([officeSeason(o, sp.season), listSeasons(o.league.id)]);
  const header = <PageHeader title="Schedule builder" subtitle="Bring in a schedule made somewhere else: a spreadsheet, another league system, last year’s file." />;
  if (!season) {
    return (
      <>
        {header}
        <Empty icon={<CalendarDays />} title="Create a season first" action={<ButtonLink href={`${b}/seasons`}>Seasons</ButtonLink>}>Imported games go into a season.</Empty>
      </>
    );
  }
  return (
    <>
      {header}
      <ScheduleTabs base={b} seasonId={season.isCurrent ? null : season.id} active="import" />
      <div className="mb-4"><SeasonSelect seasons={seasons} value={season.id} label="Into season" /></div>
      <Card>
        <CardHeader title="Import a spreadsheet" subtitle={`Games go into ${season.name}. You see every row and its problems before anything is created.`} />
        <CardBody>
          <ActionForm action={importSchedule.bind(null, slug, season.id)}>
            <div className="grid gap-5 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
              <TextAreaField
                name="csv"
                label="Schedule"
                rows={10}
                spellCheck={false}
                className="[&_textarea]:font-mono [&_textarea]:text-xs"
                placeholder={'Date,Time,Away,Home,Venue\n2027-01-08,7:30 PM,RAP,STE,Memorial Arena'}
              />
              <div className="space-y-4">
                <CsvFileInput target="csv" />
                <SelectField name="type" label="Games without a Type column are" defaultValue="regular">
                  <option value="regular">Regular season</option>
                  <option value="exhibition">Exhibition</option>
                  <option value="playoff">Playoffs</option>
                </SelectField>
                <div className="rounded-xl bg-slate-50 p-3 text-xs text-slate-600">
                  <p className="font-semibold text-slate-700">Columns it reads</p>
                  <p className="mt-1">
                    Date, Home and Away (or Visitor) are needed. Time, Venue, Type and Game number are read when there.
                    Teams can be written as their abbreviation, name, city or both. Rows already on the schedule are skipped.
                  </p>
                  <a href={`${b}/games/schedule.csv?season=${season.id}`} className="mt-2 inline-flex items-center gap-1 font-semibold text-brand hover:underline">
                    <Download className="size-3.5" aria-hidden /> This season’s schedule as an example
                  </a>
                </div>
              </div>
            </div>
            <SubmitButton name="intent" value="preview" variant="secondary" icon={<Eye className="size-4" aria-hidden />} pendingText="Reading…">Preview</SubmitButton>
            <ScheduleImportPreview commitLabel="Create" />
          </ActionForm>
        </CardBody>
      </Card>
    </>
  );
}
